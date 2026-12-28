"""知识库内 BM25 词项检索。语料来自当前库的向量文本块，不改 RAG/ 索引链路。"""
from __future__ import annotations

import hashlib
import json
import math
import re
import threading
from collections import Counter, defaultdict
from typing import Dict, List, Optional, Tuple

from rag.common.utils import DocumentWithVSId, logger
from rag.module.pre_retrieval.route_query import route_query_to_files

K1 = 1.5
B = 0.75
CORPUS_CAP = 16384
QUERY_PAGE = 500

_LATIN = re.compile(r"[A-Za-z0-9_]+")
_CJK = re.compile(r"[\u4e00-\u9fff]")

_cache_lock = threading.Lock()
_index_cache: Dict[str, "Bm25Index"] = {}


def tokenize(text: str) -> List[str]:
    """英文数字按词，中文用字与二字组，避免额外分词依赖。"""
    raw = str(text or "").lower()
    tokens = _LATIN.findall(raw)
    chars = _CJK.findall(raw)
    tokens.extend(chars)
    tokens.extend(chars[i] + chars[i + 1] for i in range(len(chars) - 1))
    return tokens


def _normalize_metadata(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {"raw": raw}
        if isinstance(parsed, dict):
            return parsed
    return {}


def _milvus_literal(value: str) -> str:
    return (value or "").replace("\\", "\\\\").replace('"', '\\"')


def load_kb_chunks(vectorstore, file_name: str = "") -> List[dict]:
    """读取知识库文本块原文。集合不存在时返回空列表。"""
    client = getattr(vectorstore, "pyclient", None)
    collection = getattr(vectorstore, "collection_name", None)
    if client is None or not collection or not client.has_collection(collection):
        return []

    if file_name:
        expr = f'metadata["filename"] == "{_milvus_literal(file_name)}"'
    else:
        expr = 'pk != ""'

    items: List[dict] = []
    offset = 0
    while offset < CORPUS_CAP:
        limit = min(QUERY_PAGE, CORPUS_CAP - offset)
        rows = client.query(
            collection_name=collection,
            filter=expr,
            output_fields=["pk", "text", "metadata"],
            offset=offset,
            limit=limit,
        ) or []
        if not rows:
            break
        for row in rows:
            items.append({
                "id": str(row.get("pk") or ""),
                "text": row.get("text") or "",
                "metadata": _normalize_metadata(row.get("metadata")),
            })
        if len(rows) < limit:
            break
        offset += len(rows)
    return items


def _fingerprint(chunks: List[dict]) -> str:
    digest = hashlib.md5()
    for item in chunks:
        digest.update(str(item.get("id") or "").encode("utf-8", errors="replace"))
        digest.update(b"\0")
        digest.update(str(item.get("text") or "").encode("utf-8", errors="replace"))
        digest.update(b"\0")
    return digest.hexdigest()


class Bm25Index:
    def __init__(self, chunks: List[dict], fingerprint: str):
        self.chunks = chunks
        self.fingerprint = fingerprint
        self.docs = [tokenize(item.get("text") or "") for item in chunks]
        self.doc_len = [len(tokens) for tokens in self.docs]
        self.avgdl = (sum(self.doc_len) / len(self.doc_len)) if self.doc_len else 0.0
        self.df: Dict[str, int] = defaultdict(int)
        self.tf: List[Counter] = []
        for tokens in self.docs:
            counts = Counter(tokens)
            self.tf.append(counts)
            for term in counts:
                self.df[term] += 1
        self.n_docs = len(chunks)

    def score(self, query_tokens: List[str], doc_idx: int) -> float:
        if not query_tokens or doc_idx < 0 or doc_idx >= self.n_docs:
            return 0.0
        tf = self.tf[doc_idx]
        dl = self.doc_len[doc_idx] or 1
        score = 0.0
        for term in query_tokens:
            freq = tf.get(term, 0)
            if not freq:
                continue
            df = self.df.get(term, 0)
            idf = math.log(1.0 + (self.n_docs - df + 0.5) / (df + 0.5))
            denom = freq + K1 * (1.0 - B + B * dl / (self.avgdl or 1.0))
            score += idf * (freq * (K1 + 1.0) / denom)
        return score

    def search(self, query: str, top_k: int, file_name: str = "") -> List[Tuple[dict, float]]:
        query_tokens = tokenize(query)
        if not query_tokens or not self.chunks:
            return []
        ranked: List[Tuple[int, float]] = []
        for idx, chunk in enumerate(self.chunks):
            if file_name:
                filename = str((chunk.get("metadata") or {}).get("filename") or "")
                if filename != file_name:
                    continue
            value = self.score(query_tokens, idx)
            if value > 0:
                ranked.append((idx, value))
        ranked.sort(key=lambda item: item[1], reverse=True)
        return [(self.chunks[idx], score) for idx, score in ranked[: max(1, top_k)]]


def get_bm25_index(kb_name: str, vectorstore) -> Bm25Index:
    chunks = load_kb_chunks(vectorstore)
    fingerprint = _fingerprint(chunks)
    with _cache_lock:
        cached = _index_cache.get(kb_name)
        if cached and cached.fingerprint == fingerprint:
            return cached
    index = Bm25Index(chunks, fingerprint)
    with _cache_lock:
        _index_cache[kb_name] = index
    logger.info(f"BM25 索引已构建：kb={kb_name} chunks={len(chunks)}")
    return index


def search_bm25(kb_name: str, vectorstore, query: str, top_k: int, file_name: str = "") -> List[Tuple[dict, float]]:
    index = get_bm25_index(kb_name, vectorstore)
    return index.search(query, top_k, file_name=file_name)


def evict_bm25_cache(kb_name: Optional[str] = None) -> None:
    with _cache_lock:
        if kb_name:
            _index_cache.pop(kb_name, None)
        else:
            _index_cache.clear()


class Bm25Retriever:
    """给 RetrievalChain.retrievers 用的 BM25 召回器，接口与 GraphRAG / Nebula 的 invoke 一致。"""

    def __init__(self, vectorstore, top_k: int = 5, route_query: bool = True, file_name: str = ""):
        self.vectorstore = vectorstore
        self.knowledge_base_name = getattr(vectorstore, "knowledge_base_name", "") or ""
        self.top_k = max(1, int(top_k or 5))
        self.route_query = bool(route_query)
        self.file_name = str(file_name or "")

    def invoke(self, query: str) -> List[DocumentWithVSId]:
        file_name = self.file_name
        if not file_name and self.route_query and self.knowledge_base_name:
            routed = route_query_to_files(
                question=query,
                knowledge_base_name=self.knowledge_base_name,
            )
            if routed:
                file_name = str(routed[0])
        hits = search_bm25(
            self.knowledge_base_name,
            self.vectorstore,
            query,
            self.top_k,
            file_name=file_name,
        )
        documents = []
        for chunk, score in hits:
            metadata = dict(chunk.get("metadata") or {})
            chunk_id = str(chunk.get("id") or metadata.get("id") or "")
            if chunk_id:
                metadata["id"] = chunk_id
            metadata["bm25_score"] = round(float(score), 4)
            metadata["retriever"] = "bm25"
            documents.append(DocumentWithVSId(
                page_content=chunk.get("text") or "",
                metadata=metadata,
                id=chunk_id or None,
                score=round(float(score), 4),
            ))
        return documents
