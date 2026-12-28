"""检索实验接口：只读配置与一次分路检索。

融合按请求中的 weights 与 rrf_k 计算；缺省等权、k=60。
GraphRAG / Nebula 在本接口内区分 failed / timeout / empty，不改对话链路的降级行为。
BM25 为可选词项召回：策略选 bm25，或 Hybrid 勾选 bm25。分数是 BM25，不与 Vector IP 混用。
"""
import hashlib
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import requests
from fastapi import Body, Query
from langchain_core.documents import Document
from starlette.concurrency import run_in_threadpool

from rag.chains.retrieval import RetrievalChain
from rag.common.configuration import settings
from rag.common.utils import logger
from rag.connector.base import llm
from rag.connector.graphrag_api.fastapi_graphrag import CONTEXT_PROMPT, GraphragRetriever
from rag.connector.knowledge_graph.nebula_graph import NebulaKnowledgeGraph
from rag.module.base import reranker
from rag.module.pre_retrieval.route_query import route_query_to_files

from server.bm25 import Bm25Retriever
from server.knowledge import get_kb_vectorstore, normalize_kb_name, validate_vectorstore_name
from server.retrieval_store import get_run as load_persisted_run, list_runs as list_persisted_runs, save_run as persist_run
from server.utils import BaseResponse

MIN_TOPK, MAX_TOPK = 1, 50
DEFAULT_RRF_K = 60
ROUTE_ORDER = ("vector", "bm25", "graphrag", "nebula")
AUTO_ROUTES = ("vector",)
STRATEGIES = ("auto", "vector", "bm25", "graphrag", "nebula", "hybrid")
DEFAULT_WEIGHTS = {"vector": 1.0, "bm25": 1.0, "graphrag": 1.0, "nebula": 1.0}
KB_SCOPED_ROUTES = ("vector", "bm25")
GRAPH_TIMEOUT_S = 60
PROBE_TIMEOUT_S = 5
SCHEMA_EXCERPT_LIMIT = 2000
ROUTE_LABELS = {
    "vector": "Vector",
    "bm25": "BM25",
    "graphrag": "GraphRAG",
    "nebula": "NebulaGraph",
}

_run_seq = 0
_run_lock = threading.Lock()


def _model_label(path: str) -> str:
    text = str(path or "").replace("\\", "/").rstrip("/")
    if not text:
        return ""
    return text.split("/")[-1]


def _nebula_space() -> str:
    kwargs = settings.knowledge_graph.kwargs
    if isinstance(kwargs, dict) and kwargs.get("space"):
        return str(kwargs["space"])
    return "MedicaKG"


def _json_value(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    return str(value)


def _content_id(content: str, prefix: str) -> str:
    digest = hashlib.md5(content.encode("utf-8", errors="replace")).hexdigest()[:12]
    return f"{prefix}-{digest}"


def _next_run_id() -> str:
    global _run_seq
    with _run_lock:
        _run_seq = (_run_seq + 1) % 100
        seq = _run_seq
    now = datetime.now()
    return now.strftime("r-%Y%m%d-%H%M%S-") + f"{seq:02d}"


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


def _schema_excerpt(schema: str) -> str:
    text = str(schema or "")
    if len(text) <= SCHEMA_EXCERPT_LIMIT:
        return text
    return text[:SCHEMA_EXCERPT_LIMIT] + "…"


def _route_label(route: str) -> str:
    return ROUTE_LABELS.get(route, route)


def _push_skip(skipped: List[dict], route: str, reason: str) -> None:
    if any(item.get("route") == route for item in skipped):
        return
    skipped.append({"route": route, "reason": reason})


def _config_route_enabled(route: str) -> bool:
    if route == "graphrag":
        return bool(settings.graphrag.enabled)
    if route == "nebula":
        return str(settings.knowledge_graph.type or "").lower() == "nebula"
    if route in KB_SCOPED_ROUTES:
        return str(settings.vector_store.type or "").lower() == "milvus"
    return True


def _short_probe_error(exc: BaseException, prefix: str) -> str:
    name = exc.__class__.__name__
    if _is_timeout(exc):
        return f"{prefix}：探测超时（{PROBE_TIMEOUT_S}s）"
    return f"{prefix}：{name}"


def _probe_milvus() -> Tuple[bool, Optional[str]]:
    if str(settings.vector_store.type or "").lower() != "milvus":
        return True, None
    host = str(settings.vector_store.host or "127.0.0.1")
    port = str(settings.vector_store.port or "19530")
    user = str(settings.vector_store.user or "")
    password = str(settings.vector_store.password or "")
    token = f"{user}:{password}" if user else ""
    uri = f"http://{host}:{port}"

    def _ping() -> None:
        from pymilvus import MilvusClient
        client = MilvusClient(uri=uri, token=token or None, timeout=PROBE_TIMEOUT_S)
        client.list_collections()

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(_ping).result(timeout=PROBE_TIMEOUT_S + 2)
        return True, None
    except Exception as exc:
        logger.warning(f"Milvus 探活失败: {exc.__class__.__name__}", exc_info=exc)
        return False, _short_probe_error(exc, "Milvus 不可达")


def _probe_graphrag_service() -> Tuple[bool, Optional[str]]:
    if not settings.graphrag.enabled:
        return False, "GraphRAG 未启用"
    base = str(settings.graphrag.base_url or "").rstrip("/")
    if not base:
        return False, "GraphRAG 未配置 base_url"
    try:
        resp = requests.get(base, timeout=PROBE_TIMEOUT_S)
        if resp.status_code >= 500:
            return False, f"GraphRAG 返回 HTTP {resp.status_code}"
        return True, None
    except Exception as exc:
        logger.warning(f"GraphRAG 探活失败: {exc.__class__.__name__}", exc_info=exc)
        return False, _short_probe_error(exc, "GraphRAG 不可达")


def _probe_nebula_service() -> Tuple[bool, Optional[str]]:
    if str(settings.knowledge_graph.type or "").lower() != "nebula":
        return False, "NebulaGraph 未在配置中启用"
    kg = settings.knowledge_graph

    def _ping() -> None:
        from langchain_community.graphs.nebula_graph import NebulaGraph
        kwargs = dict(kg.kwargs) if isinstance(kg.kwargs, dict) else {}
        graph = NebulaGraph(
            username=kg.username,
            password=kg.password,
            address=kg.ip,
            port=kg.port,
            **kwargs,
        )
        graph.execute("SHOW TAGS LIMIT 1")

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(_ping).result(timeout=PROBE_TIMEOUT_S + 2)
        return True, None
    except Exception as exc:
        logger.warning(f"NebulaGraph 探活失败: {exc.__class__.__name__}", exc_info=exc)
        return False, _short_probe_error(exc, "NebulaGraph 不可达")


def _probe_routes_health() -> Dict[str, Dict[str, Any]]:
    milvus_ok, milvus_err = _probe_milvus()
    graph_ok, graph_err = _probe_graphrag_service()
    nebula_ok, nebula_err = _probe_nebula_service()
    return {
        "vector": {"healthy": milvus_ok, "error": milvus_err},
        "bm25": {"healthy": milvus_ok, "error": milvus_err},
        "graphrag": {"healthy": graph_ok, "error": graph_err},
        "nebula": {"healthy": nebula_ok, "error": nebula_err},
    }


def _router_decision_reason(
        strategy: str,
        selected: List[str],
        attempted: List[str],
        skipped: List[dict],
        route_query_by_file: bool,
        weights: dict,
        rrf_k: int,
) -> str:
    if strategy == "auto":
        parts: List[str] = []
        if attempted:
            parts.append(f"Auto 并行召回：{'、'.join(_route_label(item) for item in attempted)}")
        else:
            parts.append("Auto：没有路线被执行")
        if skipped:
            skip_text = "；".join(
                f"{_route_label(item['route'])}（{item['reason']}）" for item in skipped
            )
            parts.append(f"跳过 {skip_text}")
        return "。".join(parts) + "。"

    if strategy == "hybrid":
        weight_text = " / ".join(
            f"{_route_label(route)} {float(weights.get(route, 1.0)):.1f}" for route in selected
        )
        return (
            f"手动 Hybrid：{' + '.join(_route_label(route) for route in selected)}"
            f" · 权重 {weight_text} · RRF k={rrf_k}"
        )

    labels = {
        "vector": "向量检索",
        "bm25": "BM25 词项检索",
        "graphrag": "GraphRAG 检索",
        "nebula": "NebulaGraph 检索",
    }
    text = f"手动策略：仅 {labels.get(strategy, _route_label(strategy))}"
    if strategy == "vector" and route_query_by_file:
        text += " · 按文件名路由开启"
    elif strategy == "bm25":
        text += " · 分数为 BM25，不与 Vector IP 比较"
    elif strategy == "graphrag":
        text += " · 全局图谱上下文（无分数）"
    elif strategy == "nebula":
        text += f" · 全局 space {_nebula_space()}（无分数）"
    return text


def _apply_probe_skips(
        selected: List[str],
        skipped: List[dict],
        routes: Dict[str, dict],
        kb_name: str,
) -> List[str]:
    health = _probe_routes_health()
    runnable: List[str] = []
    for route in selected:
        probe = health.get(route) or {}
        if probe.get("healthy"):
            runnable.append(route)
            continue
        reason = str(probe.get("error") or "探活失败")
        routes[route] = _empty_route(route, kb_name, "skipped")
        routes[route]["skip_reason"] = reason
        _push_skip(skipped, route, reason)
    return runnable


def _is_timeout(exc: BaseException) -> bool:
    if isinstance(exc, (TimeoutError, FuturesTimeout, requests.Timeout)):
        return True
    name = exc.__class__.__name__.lower()
    return "timeout" in name


def _empty_route(route: str, kb_name: str, status: str = "disabled") -> dict:
    if route in KB_SCOPED_ROUTES:
        binding = {"scope": "knowledge_base", "name": kb_name}
    elif route == "graphrag":
        binding = {"scope": "global", "name": settings.graphrag.default_knowledge_base}
    else:
        binding = {"scope": "global", "space": _nebula_space()}
    payload = {
        "status": status,
        "latency_ms": 0,
        "error": None,
        "skip_reason": None,
        "binding": binding,
        "candidates": [],
    }
    if route in KB_SCOPED_ROUTES:
        payload["file_filter"] = None
    if route == "nebula":
        payload["debug"] = None
    return payload


def _candidate(
        route: str,
        chunk_id: str,
        content: str,
        metadata: dict,
        rank: int,
        score: Optional[float],
) -> dict:
    item = {
        "candidate_id": f"c-{route}-{rank}",
        "chunk_id": chunk_id,
        "content": content,
        "metadata": metadata,
        "rank": rank,
        "source_route": route,
    }
    if route == "vector":
        item["score"] = score
        item["similarity_score"] = score
        item["score_type"] = "ip_similarity"
    elif route == "bm25":
        item["score"] = score
        item["score_type"] = "bm25"
    else:
        item["score"] = None
        item["score_type"] = "none"
    return item


def _hit_from_document(route: str, doc, score: Optional[float]) -> Tuple[str, str, dict, Optional[float]]:
    content = doc.page_content or ""
    metadata = _json_value(dict(doc.metadata or {}))
    if not isinstance(metadata, dict):
        metadata = {}
    raw_id = metadata.get("id")
    if raw_id:
        chunk_id = str(raw_id)
    else:
        prefix = {"vector": "v", "bm25": "b", "graphrag": "g", "nebula": "n"}[route]
        chunk_id = _content_id(content, prefix)
    numeric = None
    if route in ("vector", "bm25") and score is not None:
        numeric = float(score)
    return chunk_id, content, metadata, numeric


def _merge_hits(route: str, pairs: List[Tuple[Any, Optional[float]]], ngql: Optional[str] = None) -> List[dict]:
    if route == "vector":
        best: Dict[str, Tuple[Any, Optional[float], str, dict, Optional[float]]] = {}
        order: List[str] = []
        for doc, score in pairs:
            chunk_id, content, metadata, numeric = _hit_from_document(route, doc, score)
            if chunk_id not in best:
                order.append(chunk_id)
                best[chunk_id] = (doc, score, content, metadata, numeric)
            elif numeric is not None:
                prev = best[chunk_id][4]
                if prev is None or numeric > prev:
                    best[chunk_id] = (doc, score, content, metadata, numeric)
        ranked = sorted(order, key=lambda key: (best[key][4] is None, -(best[key][4] or 0.0)))
        merged: List[dict] = []
        for chunk_id in ranked:
            _, _, content, metadata, numeric = best[chunk_id]
            item = _candidate(route, chunk_id, content, metadata, len(merged) + 1, numeric)
            if ngql:
                item["ngql"] = ngql
            merged.append(item)
        return merged

    merged = []
    seen = set()
    for doc, score in pairs:
        chunk_id, content, metadata, numeric = _hit_from_document(route, doc, score)
        if chunk_id in seen:
            continue
        seen.add(chunk_id)
        item = _candidate(route, chunk_id, content, metadata, len(merged) + 1, numeric)
        if ngql:
            item["ngql"] = ngql
        merged.append(item)
    return merged


def _fusion_key(route: str, candidate: dict) -> str:
    metadata = candidate.get("metadata") or {}
    content = candidate.get("content") or ""
    chunk_id = str(candidate.get("chunk_id") or "")
    if route in ("vector", "bm25") and metadata.get("id"):
        return "id:" + chunk_id
    if route in ("graphrag", "nebula"):
        digest = hashlib.md5(content.encode("utf-8", errors="replace")).hexdigest()
        return f"{route}:content:{digest}"
    return f"{route}:cid:{chunk_id}"


def _route_ranks_for(chunk_id: str, routes: Dict[str, dict]) -> Dict[str, Optional[int]]:
    ranks: Dict[str, Optional[int]] = {item: None for item in ROUTE_ORDER}
    for route in ROUTE_ORDER:
        for candidate in routes[route].get("candidates") or []:
            if str(candidate.get("chunk_id") or "") == chunk_id:
                ranks[route] = int(candidate["rank"])
                break
    return ranks


def _source_route_for(route_ranks: Dict[str, Optional[int]], contributions: Optional[List[dict]], fallback: str) -> str:
    best_route: Optional[str] = None
    best_rank: Optional[int] = None
    for route in ROUTE_ORDER:
        rank = route_ranks.get(route)
        if rank is None:
            continue
        if best_rank is None or rank < best_rank:
            best_rank = rank
            best_route = route
    if best_route:
        return best_route
    if contributions:
        return str(contributions[0].get("route") or fallback)
    return fallback


def _attach_route_meta(item: dict, routes: Dict[str, dict], default_route: str) -> dict:
    ranks = _route_ranks_for(str(item.get("chunk_id") or ""), routes)
    item["route_ranks"] = ranks
    item["source_route"] = _source_route_for(ranks, item.get("contributions"), default_route)
    return item


def _run_vector(vector_store, queries: List[str], top_k: int, threshold: float, route_by_file: bool, kb_name: str) -> dict:
    route = _empty_route("vector", kb_name, "ok")
    started = time.perf_counter()
    kwargs = {}
    if route_by_file and queries:
        routed = route_query_to_files(question=queries[0], knowledge_base_name=kb_name)
        if routed:
            filename = str(routed[0]).replace("\\", "\\\\").replace('"', '\\"')
            route["file_filter"] = routed[0]
            kwargs["expr"] = f'metadata["filename"] == "{filename}"'
    try:
        pairs = []
        for query in queries:
            found = vector_store.search_docs(query, top_k, threshold, **kwargs)
            pairs.extend(found or [])
        route["candidates"] = _merge_hits("vector", pairs)
        route["status"] = "ok" if route["candidates"] else "empty"
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: 向量检索失败: {exc}", exc_info=exc)
        route["status"] = "failed"
        route["error"] = str(exc)
        route["candidates"] = []
    route["latency_ms"] = _elapsed_ms(started)
    return route


def _merge_bm25_hits(hits: List[Tuple[dict, float]]) -> List[dict]:
    best: Dict[str, Tuple[dict, float]] = {}
    order: List[str] = []
    for chunk, score in hits:
        chunk_id = str(chunk.get("id") or "") or _content_id(chunk.get("text") or "", "b")
        numeric = float(score)
        if chunk_id not in best:
            order.append(chunk_id)
            best[chunk_id] = (chunk, numeric)
        elif numeric > best[chunk_id][1]:
            best[chunk_id] = (chunk, numeric)
    ranked = sorted(order, key=lambda key: best[key][1], reverse=True)
    merged = []
    for chunk_id in ranked:
        chunk, numeric = best[chunk_id]
        metadata = chunk.get("metadata") if isinstance(chunk.get("metadata"), dict) else {}
        merged.append(_candidate(
            "bm25",
            chunk_id,
            chunk.get("text") or "",
            _json_value(metadata) if isinstance(_json_value(metadata), dict) else {},
            len(merged) + 1,
            round(numeric, 4),
        ))
    return merged


def _run_bm25(vector_store, queries: List[str], top_k: int, route_by_file: bool, kb_name: str) -> dict:
    route = _empty_route("bm25", kb_name, "ok")
    started = time.perf_counter()
    file_filter = ""
    if route_by_file and queries:
        routed = route_query_to_files(question=queries[0], knowledge_base_name=kb_name)
        if routed:
            file_filter = str(routed[0])
            route["file_filter"] = file_filter
    try:
        retriever = Bm25Retriever(
            vector_store, top_k=top_k, route_query=False, file_name=file_filter,
        )
        hits: List[Tuple[dict, float]] = []
        for query in queries:
            for doc in retriever.invoke(query) or []:
                metadata = dict(doc.metadata or {})
                hits.append((
                    {
                        "id": str(metadata.get("id") or ""),
                        "text": doc.page_content or "",
                        "metadata": metadata,
                    },
                    float(metadata.get("bm25_score") or 0.0),
                ))
        route["candidates"] = _merge_bm25_hits(hits)[: max(1, top_k)]
        route["status"] = "ok" if route["candidates"] else "empty"
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: BM25 检索失败: {exc}", exc_info=exc)
        route["status"] = "failed"
        route["error"] = str(exc)
        route["candidates"] = []
    route["latency_ms"] = _elapsed_ms(started)
    return route


def _graphrag_docs(query: str) -> List[Document]:
    retriever = GraphragRetriever()
    resp = requests.post(
        retriever.url,
        json={
            "query": query,
            "knowledge_base": retriever.knowledge_base,
            "top_k": 5,
        },
        timeout=GRAPH_TIMEOUT_S,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"GraphRAG HTTP {resp.status_code}")
    try:
        payload = resp.json()
    except ValueError as exc:
        raise RuntimeError("GraphRAG 返回非 JSON") from exc
    if not isinstance(payload, dict):
        raise RuntimeError("GraphRAG 响应结构异常")
    if not payload.get("success", False):
        raise RuntimeError("GraphRAG 返回 success=false")
    graph_result = payload.get("data")
    if graph_result is None or (isinstance(graph_result, (list, dict, str)) and not graph_result):
        return []
    content = CONTEXT_PROMPT.format(question=query, context=str(graph_result))
    return [Document(page_content=content)]


def _run_graphrag(queries: List[str], kb_name: str) -> dict:
    route = _empty_route("graphrag", kb_name, "ok")
    if not settings.graphrag.enabled:
        route["status"] = "skipped"
        route["skip_reason"] = "GraphRAG 未启用"
        return route
    started = time.perf_counter()
    try:
        pairs = []
        for query in queries:
            docs = _graphrag_docs(query)
            pairs.extend((doc, None) for doc in docs)
        route["candidates"] = _merge_hits("graphrag", pairs)
        route["status"] = "ok" if route["candidates"] else "empty"
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: GraphRAG 检索失败: {exc}", exc_info=exc)
        route["status"] = "timeout" if _is_timeout(exc) else "failed"
        route["error"] = (
            f"timeout after {GRAPH_TIMEOUT_S}s：GraphRAG 服务未在超时内响应"
            if route["status"] == "timeout" else str(exc)
        )
        route["candidates"] = []
    route["latency_ms"] = _elapsed_ms(started)
    return route


def _nebula_query(retriever: NebulaKnowledgeGraph, query: str) -> Tuple[List[Document], str]:
    generated = str(retriever.generate_ngql(query) or "")
    response = retriever.graph.query(generated)
    if not response:
        return [], generated
    content = retriever.context_prompt.format(question=query, context=str(response))
    return [Document(page_content=content)], generated


def _run_nebula(queries: List[str], kb_name: str, debug: bool) -> dict:
    route = _empty_route("nebula", kb_name, "ok")
    started = time.perf_counter()

    def _execute():
        retriever = NebulaKnowledgeGraph(llm=llm)
        schema_excerpt = _schema_excerpt(getattr(retriever, "graph_schema", "") or "")
        pairs = []
        generated_list: List[str] = []
        last_ngql = ""
        for query in queries:
            docs, generated = _nebula_query(retriever, query)
            last_ngql = generated
            generated_list.append(generated)
            pairs.extend((doc, None) for doc in docs)
        return pairs, last_ngql, generated_list, schema_excerpt

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            pairs, last_ngql, generated_list, schema_excerpt = pool.submit(_execute).result(timeout=GRAPH_TIMEOUT_S)
        route["candidates"] = _merge_hits("nebula", pairs, ngql=last_ngql if debug else None)
        route["status"] = "ok" if route["candidates"] else "empty"
        if debug:
            route["debug"] = {
                "generated_ngql": "\n\n".join(item for item in generated_list if item),
                "schema_excerpt": schema_excerpt,
            }
        else:
            route["debug"] = None
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: NebulaGraph 检索失败: {exc}", exc_info=exc)
        route["status"] = "timeout" if _is_timeout(exc) else "failed"
        route["error"] = (
            f"timeout after {GRAPH_TIMEOUT_S}s：NebulaGraph 未在超时内响应"
            if route["status"] == "timeout" else str(exc)
        )
        route["candidates"] = []
        route["debug"] = None
    route["latency_ms"] = _elapsed_ms(started)
    return route


def _select_routes(strategy: str, routes: Optional[List[str]]) -> List[str]:
    if strategy == "auto":
        return list(AUTO_ROUTES)
    if strategy == "hybrid":
        chosen = routes if routes else list(AUTO_ROUTES)
        return [item for item in ROUTE_ORDER if item in chosen]
    return [strategy]


def _validate_weights(raw: Optional[dict], selected: List[str]) -> Tuple[Optional[dict], Optional[str]]:
    weights = dict(DEFAULT_WEIGHTS)
    if not raw:
        return weights, None
    if not isinstance(raw, dict):
        return None, "weights 应为对象"
    for key, value in raw.items():
        if key not in ROUTE_ORDER:
            return None, f"weights 含未知路线：{key}"
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None, f"weights.{key} 需为数字"
        if number < 0:
            return None, f"weights.{key} 需 ≥ 0"
        weights[key] = number
    if not any(weights[item] > 0 for item in selected):
        return None, "Hybrid 权重不可全部为 0"
    return weights, None


def build_run_params(
        query: str,
        strategy: str = "auto",
        top_k: int = 10,
        score_threshold: float = 0.0,
        rerank: bool = True,
        rerank_top_n: int = 5,
        rrf_k: int = DEFAULT_RRF_K,
        multi_query: bool = True,
        route_query_by_file: bool = False,
        debug: bool = False,
        probe_routes: bool = False,
        routes: Optional[List[str]] = None,
        weights: Optional[dict] = None,
) -> Tuple[Optional[dict], Optional[str]]:
    """校验并组装 Retrieval Lab / Chat 共用的一次检索参数。"""
    text = (query or "").strip()
    if not text:
        return None, "问题不能为空"
    if strategy not in STRATEGIES:
        return None, "不支持的检索策略：" + strategy
    if not (MIN_TOPK <= int(top_k) <= MAX_TOPK):
        return None, f"topk 取值范围为 {MIN_TOPK}~{MAX_TOPK}"
    if not (0.0 <= float(score_threshold) <= 1.0):
        return None, "score_threshold 取值范围为 0~1"
    if rerank and int(rerank_top_n) < 1:
        return None, "rerank_top_n 需为 ≥1 的整数"
    if int(rrf_k) < 1:
        return None, "rrf_k 需为 ≥1 的整数"
    if routes is not None and not isinstance(routes, list):
        return None, "routes 应为字符串数组"
    if strategy == "hybrid":
        if routes is not None and not routes:
            return None, "Hybrid 至少需要启用一条检索路线"
        unknown = [item for item in (routes or []) if item not in ROUTE_ORDER]
        if unknown:
            return None, "routes 含未知路线：" + ",".join(unknown)

    selected = _select_routes(strategy, routes)
    if strategy == "hybrid" and not selected:
        return None, "Hybrid 至少需要启用一条检索路线"

    parsed_weights, weight_error = _validate_weights(
        weights, selected if strategy == "hybrid" else list(ROUTE_ORDER)
    )
    if weight_error:
        return None, weight_error

    return {
        "query": text,
        "strategy": strategy,
        "selected": selected,
        "top_k": int(top_k),
        "score_threshold": float(score_threshold),
        "rerank": bool(rerank),
        "rerank_top_n": int(rerank_top_n),
        "rrf_k": int(rrf_k),
        "multi_query": bool(multi_query),
        "route_query_by_file": bool(route_query_by_file),
        "debug": bool(debug),
        "probe_routes": bool(probe_routes),
        "weights": parsed_weights,
    }, None


def _fuse(routes: Dict[str, dict], weights: dict, rrf_k: int) -> Tuple[List[dict], List[str], bool, int]:
    """按请求权重与 rrf_k 做 RRF。权重为 0 的路线保留候选，但不参与融合。"""
    started = time.perf_counter()
    k = max(1, int(rrf_k or DEFAULT_RRF_K))
    contributing = [
        route for route in ROUTE_ORDER
        if routes[route]["status"] == "ok"
        and routes[route]["candidates"]
        and float((weights or {}).get(route, 1.0) or 0.0) > 0
    ]
    if not contributing:
        return [], [], False, _elapsed_ms(started)
    if len(contributing) == 1:
        only = contributing[0]
        fused = []
        for index, candidate in enumerate(routes[only]["candidates"], start=1):
            entry = {
                "chunk_id": candidate["chunk_id"],
                "candidate_id": candidate["candidate_id"],
                "content": candidate["content"],
                "metadata": candidate["metadata"],
                "rrf_score": None,
                "rrf_rank": index,
                "contributions": [],
                "source_route": only,
            }
            fused.append(_attach_route_meta(entry, routes, only))
        return fused, contributing, True, _elapsed_ms(started)

    bucket: Dict[str, dict] = {}
    order: List[str] = []
    for route in contributing:
        weight = float((weights or {}).get(route, 1.0) or 0.0)
        for candidate in routes[route]["candidates"]:
            key = _fusion_key(route, candidate)
            rank = int(candidate["rank"])
            score = weight / (k + rank)
            if key not in bucket:
                bucket[key] = {
                    "chunk_id": candidate["chunk_id"],
                    "candidate_id": candidate["candidate_id"],
                    "content": candidate["content"],
                    "metadata": candidate["metadata"],
                    "rrf_score": 0.0,
                    "contributions": [],
                }
                order.append(key)
            item = bucket[key]
            meta = candidate.get("metadata") or {}
            if meta.get("id"):
                item["chunk_id"] = candidate["chunk_id"]
                item["candidate_id"] = candidate["candidate_id"]
                item["metadata"] = candidate["metadata"]
            item["rrf_score"] += score
            item["contributions"].append({
                "route": route,
                "rank": rank,
                "weight": weight,
                "score": round(score, 5),
            })
    ranked = sorted(order, key=lambda key: bucket[key]["rrf_score"], reverse=True)
    fused = []
    for index, key in enumerate(ranked, start=1):
        item = bucket[key]
        item["rrf_score"] = round(item["rrf_score"], 5)
        item["rrf_rank"] = index
        fused.append(_attach_route_meta(item, routes, "vector"))
    return fused, contributing, False, _elapsed_ms(started)


def _finalize(fused: List[dict], query: str, rerank: bool, rerank_top_n: int, top_k: int, single: bool) -> Tuple[List[dict], List[dict], int]:
    started = time.perf_counter()
    if not fused:
        return [], [], _elapsed_ms(started)
    if not rerank:
        limit = max(1, min(top_k, len(fused)))
        final = []
        for index, item in enumerate(fused[:limit], start=1):
            final.append(_final_item(item, index, None, None, single))
        return [], final, _elapsed_ms(started)

    from langchain_core.documents import Document

    documents = [
        Document(page_content=item["content"], metadata=dict(item["metadata"] or {}))
        for item in fused
    ]
    ranked = reranker.rank(query, documents, top_k=rerank_top_n)
    reranked = []
    final = []
    for index, entry in enumerate(ranked, start=1):
        source = fused[int(entry["corpus_id"])]
        score = round(float(entry["score"]), 2)
        reranked.append({
            "chunk_id": source["chunk_id"],
            "rerank_score": score,
            "rerank_score_type": "cross_encoder_logit",
            "rerank_rank": index,
            "corpus_rank": int(entry["corpus_id"]) + 1,
        })
        final.append(_final_item(source, index, score, index, single))
    return reranked, final, _elapsed_ms(started)


def _final_item(item: dict, rank: int, rerank_score: Optional[float], rerank_rank: Optional[int], single: bool) -> dict:
    route_ranks = item.get("route_ranks")
    if not isinstance(route_ranks, dict):
        route_ranks = {name: None for name in ROUTE_ORDER}
    return {
        "rank": rank,
        "chunk_id": item["chunk_id"],
        "candidate_id": item["candidate_id"],
        "content": item["content"],
        "metadata": item["metadata"],
        "source_route": item.get("source_route") or _source_route_for(route_ranks, item.get("contributions"), "vector"),
        "route_ranks": route_ranks,
        "rrf_rank": None if single else item.get("rrf_rank"),
        "rrf_score": None if single else item.get("rrf_score"),
        "rerank_rank": rerank_rank,
        "rerank_score": rerank_score,
        "contributions": item.get("contributions") or [],
    }


def _expand_queries(query: str, multi_query: bool) -> Tuple[List[str], List[str], int]:
    if not multi_query:
        return [query], [], 0
    started = time.perf_counter()
    try:
        chain = RetrievalChain(vectorstore=None, reranker=None, retrievers=[], multi_query=True)
        expanded = [item.strip() for item in (chain.pre_retrieval(query) or []) if isinstance(item, str) and item.strip()]
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: 查询扩展失败，仅使用原问题: {exc}", exc_info=exc)
        return [query], [], _elapsed_ms(started)
    queries = [query]
    for item in expanded:
        if item not in queries:
            queries.append(item)
    return queries, queries[1:], _elapsed_ms(started)


def _execute_run(vector_store, kb_name: str, params: dict) -> dict:
    wall_started = time.perf_counter()
    selected: List[str] = params["selected"]
    queries, expanded, pre_ms = _expand_queries(params["query"], params["multi_query"])
    routes = {route: _empty_route(route, kb_name) for route in ROUTE_ORDER}
    skipped = []

    for route in ROUTE_ORDER:
        if route not in selected:
            _push_skip(skipped, route, "未启用")

    runnable = list(selected)
    if params.get("probe_routes"):
        runnable = _apply_probe_skips(runnable, skipped, routes, kb_name)

    jobs = {}
    with ThreadPoolExecutor(max_workers=max(1, len(runnable))) as pool:
        for route in runnable:
            if route == "vector":
                jobs[pool.submit(
                    _run_vector, vector_store, queries, params["top_k"], params["score_threshold"],
                    params["route_query_by_file"], kb_name,
                )] = route
            elif route == "bm25":
                jobs[pool.submit(
                    _run_bm25, vector_store, queries, params["top_k"],
                    params["route_query_by_file"], kb_name,
                )] = route
            elif route == "graphrag":
                jobs[pool.submit(_run_graphrag, queries, kb_name)] = route
            else:
                jobs[pool.submit(_run_nebula, queries, kb_name, params["debug"])] = route
        for future, route in jobs.items():
            try:
                routes[route] = future.result()
            except Exception as exc:
                logger.error(f"{exc.__class__.__name__}: {route} 检索失败: {exc}", exc_info=exc)
                routes[route] = _empty_route(route, kb_name, "timeout" if _is_timeout(exc) else "failed")
                routes[route]["error"] = str(exc)
        for route in runnable:
            if routes[route]["status"] == "skipped":
                _push_skip(skipped, route, routes[route]["skip_reason"] or "已跳过")

    fused, contributing, single, rrf_ms = _fuse(routes, params["weights"], params["rrf_k"])
    reranked, final, rerank_ms = _finalize(
        fused, params["query"], params["rerank"], params["rerank_top_n"], params["top_k"], single,
    )
    if not params["rerank"]:
        rerank_ms = 0

    attempted = [route for route in selected if routes[route]["status"] != "skipped"]
    decision_reason = _router_decision_reason(
        params["strategy"],
        selected,
        attempted,
        skipped,
        params["route_query_by_file"],
        params["weights"],
        params["rrf_k"],
    )

    timings = {
        "pre_retrieval": pre_ms,
        "query_expansion": 0,
        "embedding": 0,
        "vector": routes["vector"]["latency_ms"],
        "bm25": routes["bm25"]["latency_ms"],
        "graphrag": routes["graphrag"]["latency_ms"],
        "nebula": routes["nebula"]["latency_ms"],
        "rrf": rrf_ms if fused and not single else 0,
        "rerank": rerank_ms,
    }
    timings["total"] = _elapsed_ms(wall_started)

    return {
        "run_id": _next_run_id(),
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "kb": kb_name,
        "query": params["query"],
        "strategy": params["strategy"],
        "config": {
            "routes": selected,
            "weights": params["weights"],
            "rrf_k": params["rrf_k"],
            "top_k": params["top_k"],
            "score_threshold": params["score_threshold"],
            "rerank": params["rerank"],
            "rerank_top_n": params["rerank_top_n"],
            "multi_query": params["multi_query"],
            "route_query_by_file": params["route_query_by_file"],
            "debug": params["debug"],
        },
        "router_decision": {
            "mode": "auto" if params["strategy"] == "auto" else "manual",
            "selected": attempted,
            "skipped": skipped,
            "reason": decision_reason,
            "overridden": False,
        },
        "timings_ms": timings,
        "expanded_queries": expanded,
        "routes": routes,
        "fused": fused,
        "reranked": reranked,
        "final": final,
        "single_route_mode": single,
        "contributing_routes": contributing,
    }


def _route_config_entry(route_id: str, graph_kb: str, space: str, probed: bool, probe: Dict[str, Dict[str, Any]]) -> dict:
    labels = {
        "vector": ("Vector", "Embedding / Vector · Milvus 向量检索 · 按知识库隔离 · 分数为 IP 相似度"),
        "bm25": ("BM25", "BM25 词项检索 · 按知识库隔离 · 分数为 BM25，不与 Vector IP 比较"),
        "graphrag": ("GraphRAG", f"全局图谱上下文 · 默认知识库 {graph_kb} · 无分数"),
        "nebula": ("NebulaGraph", f"全局 space {space} · LLM 生成 nGQL · 无分数"),
    }
    name, description = labels[route_id]
    entry: Dict[str, Any] = {
        "id": route_id,
        "name": name,
        "scope": "knowledge_base" if route_id in KB_SCOPED_ROUTES else "global",
        "score_type": "ip_similarity" if route_id == "vector" else ("bm25" if route_id == "bm25" else "none"),
        "description": description,
        "health_source": "probe" if probed else "config",
    }
    if route_id == "vector":
        entry["score_label"] = "Vector IP"
    elif route_id == "bm25":
        entry["score_label"] = "BM25"
    if route_id == "graphrag":
        entry["binding"] = {"scope": "global", "name": graph_kb}
    if route_id == "nebula":
        entry["binding"] = {"scope": "global", "space": space}
    if probed:
        status = probe.get(route_id) or {}
        entry["healthy"] = bool(status.get("healthy"))
        if status.get("error"):
            entry["error"] = status["error"]
    else:
        entry["healthy"] = _config_route_enabled(route_id)
    return entry


def get_retrieval_config(probe: int = Query(0, description="传 1 时探测各路服务可达性（默认仅反映配置启用状态）")) -> BaseResponse:
    """返回检索实验的路线、默认参数与当前配置，不执行检索。"""
    splitter = settings.text_splitter
    graph_kb = settings.graphrag.default_knowledge_base
    space = _nebula_space()
    do_probe = int(probe or 0) == 1
    probe_result = _probe_routes_health() if do_probe else {}
    routes_cfg = [
        _route_config_entry(route_id, graph_kb, space, do_probe, probe_result)
        for route_id in ROUTE_ORDER
    ]
    nebula_meta = {"space": space, "health_source": "probe" if do_probe else "config"}
    if do_probe:
        nebula_meta["healthy"] = bool((probe_result.get("nebula") or {}).get("healthy"))
        if (probe_result.get("nebula") or {}).get("error"):
            nebula_meta["error"] = probe_result["nebula"]["error"]
    else:
        nebula_meta["healthy"] = _config_route_enabled("nebula")
    data = {
        "health_probed": do_probe,
        "health_note": (
            "已执行探活，healthy 为可达性结果。"
            if do_probe
            else "healthy 表示配置启用状态，不代表服务在线；需要时用 probe=1 探测。"
        ),
        "routes": routes_cfg,
        "defaults": {
            "strategy": "vector",
            "top_k": 10,
            "score_threshold": 0,
            "rerank": True,
            "rerank_top_n": 5,
            "rrf_k": DEFAULT_RRF_K,
            "weights": dict(DEFAULT_WEIGHTS),
            "multi_query": True,
            "route_query_by_file": False,
            "debug": True,
            "hybrid_routes": ["vector"],
        },
        "bm25": {
            "k1": 1.5,
            "b": 0.75,
            "tokenizer": "latin_cjk_bigram",
            "note": "相似度阈值只作用于 Vector IP，不裁剪 BM25 分数。",
        },
        "models": {
            "embedding": {
                "name": _model_label(settings.embeddings.model_name_or_path),
                "dimensions": settings.embeddings.dimensions,
            },
            "rerank": {"name": _model_label(settings.reranker.model_name_or_path)},
        },
        "splitter": {
            "chunk_size": splitter.chunk_size,
            "chunk_overlap": splitter.chunk_overlap,
            "smaller_chunk_size": splitter.smaller_chunk_size,
            "summary": splitter.summary,
        },
        "graphrag": {
            "enabled": bool(settings.graphrag.enabled),
            "base_url": settings.graphrag.base_url,
            "default_knowledge_base": graph_kb,
            "auto_sync": bool(settings.graphrag.auto_sync),
        },
        "nebula": nebula_meta,
        "sample_queries": [
            "Bahdanau Attention 如何计算？",
            "Attention 机制有哪些类型，Bahdanau 与 Luong 注意力有何区别？",
            "作者创作生涯的起点是什么？",
        ],
        "fusion": {
            "type": "rrf",
            "k": DEFAULT_RRF_K,
            "weights": "request",
            "note": "按请求权重与 k 计算；缺省等权、k=60。权重为 0 的路线不参与融合。",
        },
    }
    return BaseResponse(data=data)


def list_retrieval_runs(
        kb: str = Query("", description="知识库名称；空或 all 表示跨库最近记录"),
        limit: int = Query(50, description="返回条数；单库 1–100，跨库 1–200"),
) -> BaseResponse:
    """返回最近 Run 摘要（含 timings_ms 与各路状态，不含 Chunk 正文）。"""
    kb_raw = (kb or "").strip()
    cross_kb = not kb_raw or kb_raw.lower() == "all"
    cap = int(limit or 50)
    if cross_kb:
        if not (1 <= cap <= 200):
            return BaseResponse(code=400, msg="跨库查询 limit 取值范围为 1~200")
        kb_label = "all"
        kb_filter = None
    else:
        if not (1 <= cap <= 100):
            return BaseResponse(code=400, msg="单库查询 limit 取值范围为 1~100")
        kb_name = normalize_kb_name(kb_raw)
        if not validate_vectorstore_name(kb_name):
            return BaseResponse(code=400, msg="知识库名称不合法")
        kb_label = kb_name
        kb_filter = kb_name
    try:
        items = list_persisted_runs(kb_filter, cap)
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: 列举 Run 失败: {exc}", exc_info=exc)
        return BaseResponse(code=500, msg=f"读取运行历史失败：{exc}")
    applied_limit = max(1, min(cap, 200 if cross_kb else 100))
    return BaseResponse(data={"items": items, "kb": kb_label, "limit": applied_limit})


def get_retrieval_run(run_id: str) -> BaseResponse:
    """按 run_id 回放完整 Run JSON。"""
    text = str(run_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="run_id 不能为空")
    try:
        payload = load_persisted_run(text)
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: 读取 Run {text} 失败: {exc}", exc_info=exc)
        return BaseResponse(code=500, msg=f"读取运行记录失败：{exc}")
    if payload is None:
        return BaseResponse(code=404, msg=f"未找到运行记录 {text}")
    return BaseResponse(data=payload)


async def run_retrieval(
        kb: str = Body(..., description="知识库名称"),
        query: str = Body(..., description="检索问题"),
        strategy: str = Body("auto", description="auto / vector / bm25 / graphrag / nebula / hybrid"),
        top_k: int = Body(10, description="每路召回数量"),
        score_threshold: float = Body(0.0, description="向量相似度阈值"),
        rerank: bool = Body(True, description="是否重排"),
        rerank_top_n: int = Body(5, description="重排保留条数"),
        rrf_k: int = Body(DEFAULT_RRF_K, description="RRF 平滑常数 k"),
        multi_query: bool = Body(True, description="是否做查询扩展"),
        route_query_by_file: bool = Body(False, description="向量路是否按文件名路由"),
        debug: bool = Body(True, description="是否返回 Nebula nGQL 与 schema 摘要"),
        probe_routes: bool = Body(False, description="为 true 时先探活再跑；不可达路线标记 skipped"),
        routes: Optional[List[str]] = Body(None, description="Hybrid 启用的路线"),
        weights: Optional[dict] = Body(None, description="Hybrid 路线权重，缺省等权"),
        persist: bool = Body(True, description="成功后是否写入服务层 Run 存储"),
) -> BaseResponse:
    """执行一次分路检索。单路失败写入该路 status，整次请求仍返回 code=200。"""
    text = (query or "").strip()
    if not text:
        return BaseResponse(code=400, msg="问题不能为空")

    kb_name = normalize_kb_name(kb)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    params, param_error = build_run_params(
        query=text,
        strategy=strategy,
        top_k=top_k,
        score_threshold=score_threshold,
        rerank=rerank,
        rerank_top_n=rerank_top_n,
        rrf_k=rrf_k,
        multi_query=multi_query,
        route_query_by_file=route_query_by_file,
        debug=debug,
        probe_routes=probe_routes,
        routes=routes,
        weights=weights,
    )
    if param_error:
        return BaseResponse(code=400, msg=param_error)

    try:
        vector_store = get_kb_vectorstore(kb_name)
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: 加载知识库 {kb_name} 失败: {exc}", exc_info=exc)
        return BaseResponse(code=500, msg=f"加载知识库失败：{exc}")
    if vector_store is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")
    try:
        payload = await run_in_threadpool(_execute_run, vector_store, kb_name, params)
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: 检索运行失败: {exc}", exc_info=exc)
        return BaseResponse(code=500, msg=f"检索失败：{exc}")
    if persist:
        try:
            await run_in_threadpool(persist_run, payload)
        except Exception as exc:
            logger.error(f"{exc.__class__.__name__}: Run 落库失败 run_id={payload.get('run_id')}: {exc}", exc_info=exc)
    return BaseResponse(data=payload)
