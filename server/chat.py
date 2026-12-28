"""知识库流式对话接口。"""
import json
import time
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from fastapi import Body
from sse_starlette.sse import EventSourceResponse
from starlette.concurrency import run_in_threadpool

from langchain_core.documents import Document

from rag.chains.generate import GenerateChain
from rag.common.configuration import settings
from rag.common.utils import get_prompt_template, logger
from rag.connector.base import llm

from server.chat_trace_store import next_chat_trace_id, save_trace
from server.knowledge import get_kb_vectorstore, normalize_kb_name, validate_vectorstore_name
from server.retrieval import _execute_run, _model_label, build_run_params
from server.utils import BaseResponse

_DOC_CONTEXT_STORE_LIMIT = 800
_RESULT_STORE_LIMIT = 12000

MIN_TOPK, MAX_TOPK = 1, 50
_STREAM_END = object()
_SCORE_NOTE = "Vector IP 与 Rerank cross-encoder logit 量纲不可直接比较。"
_ROUTE_NOTES = (
    "Chat 复用 Retrieval Lab 分路检索（策略、权重、RRF、Rerank 与 Lab 一致）；"
    "单路失败独立降级，不因 Nebula / GraphRAG 不可达而中断对话。"
)
_CHAT_SAMPLE_QUERIES = [
    "Bahdanau Attention 如何计算？",
    "Attention 机制有哪些类型，Bahdanau 与 Luong 注意力有何区别？",
    "Attention 权重如何归一化？",
]


def _validate_history(history) -> Tuple[Optional[List[Tuple[str, str]]], Optional[str]]:
    """校验对话历史格式：仅允许 user / assistant 角色，内容为字符串。"""
    if history is None:
        return [], None
    if not isinstance(history, (list, tuple)):
        return None, "history 格式错误，应为 [[role, content], ...]"
    cleaned: List[Tuple[str, str]] = []
    for index, item in enumerate(history):
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            return None, f"history 第 {index + 1} 项格式错误，应为 [role, content]"
        role, content = item
        if role not in ("user", "assistant"):
            return None, f"history 第 {index + 1} 项角色非法：仅支持 user / assistant"
        if not isinstance(content, str):
            return None, f"history 第 {index + 1} 项内容必须为字符串"
        cleaned.append((role, content))
    return cleaned, None


def _vector_score_map(payload: dict) -> Dict[str, Optional[float]]:
    scores: Dict[str, Optional[float]] = {}
    routes = payload.get("routes") if isinstance(payload, dict) else {}
    vector = (routes or {}).get("vector") or {}
    for candidate in vector.get("candidates") or []:
        chunk_id = str(candidate.get("chunk_id") or "")
        if not chunk_id:
            continue
        raw = candidate.get("similarity_score")
        if raw is None:
            raw = candidate.get("score")
        scores[chunk_id] = None if raw is None else float(raw)
    return scores


def _documents_from_run(payload: dict) -> List[Document]:
    documents: List[Document] = []
    for item in payload.get("final") or []:
        if not isinstance(item, dict):
            continue
        metadata = dict(item.get("metadata") or {})
        chunk_id = item.get("chunk_id")
        if chunk_id and not metadata.get("id"):
            metadata["id"] = chunk_id
        if item.get("source_route") and not metadata.get("source_route"):
            metadata["source_route"] = item.get("source_route")
        documents.append(Document(page_content=str(item.get("content") or ""), metadata=metadata))
    return documents


def _serialize_chat_docs(payload: dict) -> List[dict]:
    """将 Retrieval Lab final 结果转为 SSE docs 列表。"""
    items: List[dict] = []
    vector_scores = _vector_score_map(payload)
    for item in payload.get("final") or []:
        if not isinstance(item, dict):
            continue
        metadata = dict(item.get("metadata") or {})
        chunk_id = str(item.get("chunk_id") or metadata.get("id") or "") or None
        similarity_score = vector_scores.get(str(chunk_id or ""))
        if similarity_score is not None:
            similarity_score = round(float(similarity_score), 2)
        rerank_score = item.get("rerank_score")
        if rerank_score is not None:
            rerank_score = round(float(rerank_score), 2)
        if rerank_score is not None:
            score_type = "cross_encoder_logit"
        elif similarity_score is not None:
            score_type = "ip_similarity"
        else:
            score_type = "none"
        items.append(
            {
                "filename": metadata.get("filename"),
                "context": str(item.get("content") or ""),
                "chunk_id": chunk_id,
                "similarity_score": similarity_score,
                "rerank_score": rerank_score,
                "score_type": score_type,
                "rank": item.get("rank"),
                "source_route": item.get("source_route"),
            }
        )
    return items


def _route_status_snapshot(payload: dict) -> Dict[str, dict]:
    snapshot: Dict[str, dict] = {}
    routes = payload.get("routes") if isinstance(payload, dict) else {}
    for route_id, route in (routes or {}).items():
        if not isinstance(route, dict):
            continue
        snapshot[str(route_id)] = {
            "status": route.get("status"),
            "error": route.get("error"),
            "skip_reason": route.get("skip_reason"),
            "latency_ms": route.get("latency_ms"),
            "candidate_count": len(route.get("candidates") or []),
        }
    return snapshot


def _run_retrieval(vector_store, kb_name: str, params: dict) -> Tuple[list, dict, int]:
    """执行与 Retrieval Lab 相同的分路检索，不写入 Lab Run 存储。"""
    started = time.perf_counter()
    payload = _execute_run(vector_store, kb_name, params)
    documents = _documents_from_run(payload)
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    return documents, payload, elapsed_ms


def _trim_docs_for_storage(docs: List[dict]) -> List[dict]:
    out: List[dict] = []
    for item in docs or []:
        if not isinstance(item, dict):
            continue
        ctx = str(item.get("context") or "")
        if len(ctx) > _DOC_CONTEXT_STORE_LIMIT:
            ctx = ctx[:_DOC_CONTEXT_STORE_LIMIT] + "…"
        out.append(
            {
                "filename": item.get("filename"),
                "chunk_id": item.get("chunk_id"),
                "similarity_score": item.get("similarity_score"),
                "rerank_score": item.get("rerank_score"),
                "score_type": item.get("score_type"),
                "rank": item.get("rank"),
                "source_route": item.get("source_route"),
                "context": ctx,
            }
        )
    return out


def _build_debug_payload(
        *,
        query: str,
        kb_name: str,
        topk: int,
        score_threshold: float,
        retrieval_ms: int,
        generate_ms: int,
        expanded_queries: List[str],
        doc_count: int,
        augmented_user_content: str,
        message_count: int,
        stream: bool,
        usage: Optional[dict] = None,
        retrieval_config: Optional[dict] = None,
        route_status: Optional[dict] = None,
        strategy: str = "auto",
) -> dict:
    total_ms = retrieval_ms + generate_ms
    return {
        "query": query,
        "knowledge_base": kb_name,
        "topk": topk,
        "score_threshold": score_threshold,
        "strategy": strategy,
        "timings_ms": {
            "retrieval": retrieval_ms,
            "generate": generate_ms,
            "total": total_ms,
        },
        "retrieval": {
            "expanded_queries": expanded_queries,
            "route_notes": _ROUTE_NOTES,
            "doc_count": doc_count,
            "config": retrieval_config or {},
            "routes": route_status or {},
        },
        "prompt": {
            "rag_template_id": "rag",
            "augmented_user_content": augmented_user_content,
            "message_count": message_count,
        },
        "generate": {
            "stream": bool(stream),
            "usage": usage,
        },
    }


def get_chat_config() -> BaseResponse:
    """只读对话 / RAG Prompt 配置（脱敏，不含密钥）。"""
    data = {
        "templates": {
            "rag": get_prompt_template("rag"),
            "chat": get_prompt_template("chat"),
            "chat_note": "当前对话链未使用 chat 模板，仅供对照；生成使用 rag_template。",
        },
        "assembly": {
            "history": "history 为 [user, assistant, ...] 消息列表",
            "last_user": (
                "最后一轮 user 的 content 为 PromptTemplate(rag).format(context=<检索文档拼接>, query=<用户问题>)"
            ),
        },
        "models": {
            "llm": {"name": _model_label(settings.llm.model_name)},
            "embedding": {
                "name": _model_label(settings.embeddings.model_name_or_path),
                "dimensions": settings.embeddings.dimensions,
            },
            "rerank": {"name": _model_label(settings.reranker.model_name_or_path)},
        },
        "limits": {
            "max_history_turns": None,
        },
        "sample_queries": list(_CHAT_SAMPLE_QUERIES),
    }
    return BaseResponse(data=data)


def _next_chunk(generator):
    """从同步生成器中取下一段文本；结束返回哨兵。"""
    return next(generator, _STREAM_END)


async def knowledge_base_chat(
        query: str = Body(..., description="用户输入", examples=["你好"]),
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["rag"]),
        history: List[Tuple[str, str]] = Body(
            default=[],
            description="历史对话",
            examples=[[("user", "我们来玩成语接龙，我先来，生龙活虎"),
                       ("assistant", "虎头虎脑")]],
        ),
        score_threshold: float = Body(0.0, description="相似度阈值"),
        topk: int = Body(10, description="检索召回的相似度文档数量"),
        top_k: Optional[int] = Body(None, description="与 Retrieval Lab 一致的 top_k；优先于 topk"),
        stream: bool = Body(True, description="流式输出"),
        return_docs: bool = Body(False, description="返回检索结果"),
        return_debug: bool = Body(False, description="在流式末帧返回 debug 快照"),
        persist_trace: bool = Body(True, description="是否将本次对话写入 Chat Trace 存储"),
        strategy: str = Body("auto", description="与 Retrieval Lab 相同的检索策略"),
        rerank: bool = Body(True, description="是否重排"),
        rerank_top_n: int = Body(5, description="重排保留条数"),
        rrf_k: int = Body(60, description="RRF 平滑常数 k"),
        multi_query: bool = Body(True, description="是否做查询扩展"),
        route_query_by_file: bool = Body(False, description="向量路是否按文件名路由"),
        probe_routes: bool = Body(False, description="为 true 时先探活再跑"),
        routes: Optional[List[str]] = Body(None, description="Hybrid 启用的路线"),
        weights: Optional[dict] = Body(None, description="Hybrid 路线权重"),
):
    """与知识库对话，以 SSE 流式返回累计文本：data: {"result": "...", "docs": [...]}。"""
    query = (query or "").strip()
    if not query:
        return BaseResponse(code=400, msg="问题不能为空")

    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    resolved_top_k = int(top_k) if top_k is not None else int(topk)
    retrieval_params, param_error = build_run_params(
        query=query,
        strategy=strategy or "auto",
        top_k=resolved_top_k,
        score_threshold=score_threshold,
        rerank=rerank,
        rerank_top_n=rerank_top_n,
        rrf_k=rrf_k,
        multi_query=multi_query,
        route_query_by_file=route_query_by_file,
        debug=bool(return_debug),
        probe_routes=probe_routes,
        routes=routes,
        weights=weights,
    )
    if param_error:
        return BaseResponse(code=400, msg=param_error)
    topk = retrieval_params["top_k"]
    score_threshold = retrieval_params["score_threshold"]

    cleaned_history, history_error = _validate_history(history)
    if history_error:
        return BaseResponse(code=400, msg=history_error)

    try:
        vector_store = get_kb_vectorstore(kb_name)
    except Exception as e:
        logger.error(f'{e.__class__.__name__}: 加载知识库 {kb_name} 失败: {e}', exc_info=e)
        return BaseResponse(code=500, msg=f"加载知识库失败：{e}")
    if vector_store is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    try:
        docs, run_payload, retrieval_ms = await run_in_threadpool(
            _run_retrieval, vector_store, kb_name, retrieval_params
        )
    except Exception as e:
        logger.error(f'{e.__class__.__name__}: 检索失败: {e}', exc_info=e)
        return BaseResponse(code=500, msg=f"检索失败：{e}")
    expanded_queries = list(run_payload.get("expanded_queries") or [])
    serialized_docs = _serialize_chat_docs(run_payload)

    generate_chain = GenerateChain(llm=llm, stream=stream)
    augmented_user_content = generate_chain.augment(query=query, docs=docs)
    message_count = len(cleaned_history or []) + 1

    results: Dict[str, Any] = {}
    if return_docs:
        results["docs"] = serialized_docs
        results["score_note"] = _SCORE_NOTE

    if hasattr(llm, "clear_last_usage"):
        llm.clear_last_usage()
    res_generator = generate_chain.chain(query=query, docs=docs, history=cleaned_history)
    generate_started = time.perf_counter()
    trace_id = next_chat_trace_id() if persist_trace else None

    async def iterator():
        need_final_frame = bool(return_debug or persist_trace)
        generate_error: Optional[str] = None
        try:
            while True:
                ans = await run_in_threadpool(_next_chunk, res_generator)
                if ans is _STREAM_END:
                    break
                results["result"] = ans
                yield json.dumps(results, ensure_ascii=False)
        except Exception as e:
            logger.error(f'{e.__class__.__name__}: 生成回答失败: {e}', exc_info=e)
            generate_error = str(e)
            partial = results.get("result") or ""
            results["result"] = f"{partial}\n\n⚠️ 生成过程中出现错误：{e}"
            need_final_frame = True
        finally:
            if not need_final_frame:
                return
            generate_ms = int((time.perf_counter() - generate_started) * 1000)
            llm_usage = getattr(llm, "last_usage", None)
            if llm_usage and not isinstance(llm_usage, dict):
                llm_usage = None
            debug_payload = _build_debug_payload(
                query=query,
                kb_name=kb_name,
                topk=topk,
                score_threshold=score_threshold,
                retrieval_ms=retrieval_ms,
                generate_ms=generate_ms,
                expanded_queries=expanded_queries,
                doc_count=len(docs),
                augmented_user_content=augmented_user_content,
                message_count=message_count,
                stream=stream,
                usage=llm_usage,
                retrieval_config=run_payload.get("config") or {},
                route_status=_route_status_snapshot(run_payload),
                strategy=str(run_payload.get("strategy") or retrieval_params["strategy"]),
            )
            if return_debug:
                results["debug"] = debug_payload
            if persist_trace and trace_id:
                docs_for_store = results.get("docs")
                if docs_for_store is None:
                    docs_for_store = serialized_docs
                result_text = str(results.get("result") or "")
                if len(result_text) > _RESULT_STORE_LIMIT:
                    result_text = result_text[:_RESULT_STORE_LIMIT] + "…"
                trace_body = {
                    "trace_id": trace_id,
                    "run_id": trace_id,
                    "source": "chat",
                    "kb": kb_name,
                    "query": query,
                    "strategy": str(run_payload.get("strategy") or retrieval_params["strategy"]),
                    "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                    "topk": topk,
                    "score_threshold": score_threshold,
                    "history_count": len(cleaned_history or []),
                    "timings_ms": debug_payload["timings_ms"],
                    "result": result_text,
                    "generate_error": generate_error,
                    "docs": _trim_docs_for_storage(docs_for_store),
                    "debug": debug_payload,
                    "token_usage": llm_usage,
                }
                try:
                    await run_in_threadpool(save_trace, trace_body)
                except Exception as exc:
                    logger.error(f"{exc.__class__.__name__}: Chat Trace 落库失败: {exc}", exc_info=exc)
                results["trace_id"] = trace_id
            yield json.dumps(results, ensure_ascii=False)

    return EventSourceResponse(iterator())