"""统一 Trace 只读查询（Retrieval Run + Chat Trace）。"""
from fastapi import Query

from server.chat_trace_store import get_trace as load_chat_trace
from server.retrieval_store import get_run as load_retrieval_run
from server.trace_aggregates import compute_errors, compute_logs, compute_metrics
from server.trace_query import gather_trace_items
from server.utils import BaseResponse


def _query_params(
        kb: str,
        source: str,
        strategy: str,
        status: str,
        q: str,
        range_key: str,
        limit: int,
) -> dict:
    return {
        "kb_raw": kb or "",
        "source": source or "",
        "strategy": strategy or "all",
        "status": status or "all",
        "q": q or "",
        "range_key": range_key or "all",
        "limit": limit,
    }


def list_traces(
        kb: str = Query("", description="知识库；空或 all 为跨库"),
        source: str = Query("", description="retrieval / chat / 空为全部"),
        strategy: str = Query("all", description="策略筛选，含 chat"),
        status: str = Query("all", description="ok / degraded / failed / empty / all"),
        q: str = Query("", description="搜索 query / trace id"),
        range: str = Query("all", description="1h / 24h / 7d / all"),
        limit: int = Query(200, description="返回条数上限 1–200"),
) -> BaseResponse:
    """合并 Retrieval Run 与 Chat Trace 摘要，按时间倒序。"""
    qp = _query_params(kb, source, strategy, status, q, range, limit)
    items, err, meta = gather_trace_items(**qp)
    if err:
        return BaseResponse(code=400, msg=err)
    return BaseResponse(data={**meta, "items": items})


def trace_metrics(
        kb: str = Query("", description="知识库；空或 all 为跨库"),
        source: str = Query(""),
        strategy: str = Query("all"),
        status: str = Query("all"),
        q: str = Query(""),
        range: str = Query("all"),
        limit: int = Query(200),
) -> BaseResponse:
    qp = _query_params(kb, source, strategy, status, q, range, limit)
    items, err, meta = gather_trace_items(**qp)
    if err:
        return BaseResponse(code=400, msg=err)
    payload = compute_metrics(items or [])
    payload["retention"] = meta.get("retention")
    payload["kb"] = meta.get("kb")
    return BaseResponse(data=payload)


def trace_logs(
        kb: str = Query("", description="知识库；空或 all 为跨库"),
        range: str = Query("all"),
        route: str = Query("all", description="vector / bm25 / graphrag / nebula / all"),
        status: str = Query("all", description="路线状态 ok / empty / failed / timeout / skipped"),
        limit: int = Query(200),
) -> BaseResponse:
    items, err, meta = gather_trace_items(
        kb_raw=kb or "",
        source="retrieval",
        strategy="all",
        status="all",
        q="",
        range_key=range or "all",
        limit=limit,
    )
    if err:
        return BaseResponse(code=400, msg=err)
    logs = compute_logs(items or [], route=route, status=status)
    return BaseResponse(
        data={
            "items": logs,
            "kb": meta.get("kb"),
            "retention": meta.get("retention"),
        }
    )


def trace_errors(
        kb: str = Query("", description="知识库；空或 all 为跨库"),
        source: str = Query(""),
        strategy: str = Query("all"),
        status: str = Query("all"),
        q: str = Query(""),
        range: str = Query("all"),
        limit: int = Query(200),
) -> BaseResponse:
    qp = _query_params(kb, source, strategy, status, q, range, limit)
    items, err, meta = gather_trace_items(**qp)
    if err:
        return BaseResponse(code=400, msg=err)
    return BaseResponse(
        data={
            "items": compute_errors(items or []),
            "kb": meta.get("kb"),
            "retention": meta.get("retention"),
        }
    )


def get_trace(trace_id: str) -> BaseResponse:
    """按 trace_id 回放完整 Trace（检索 Run 或 Chat 快照）。"""
    text = str(trace_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="trace_id 不能为空")

    if text.startswith("c-"):
        payload = load_chat_trace(text)
        if payload is None:
            return BaseResponse(code=404, msg=f"未找到 Trace {text}")
        return BaseResponse(data=payload)

    payload = load_retrieval_run(text)
    if payload is None and not text.startswith("r-"):
        payload = load_chat_trace(text)
    if payload is None:
        return BaseResponse(code=404, msg=f"未找到 Trace {text}")
    if isinstance(payload, dict) and payload.get("source") != "chat":
        payload = dict(payload)
        payload["source"] = "retrieval"
        payload["trace_id"] = text
        if not payload.get("run_id"):
            payload["run_id"] = text
    return BaseResponse(data=payload)