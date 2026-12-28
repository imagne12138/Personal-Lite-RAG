"""Trace 列表收集与筛选（Retrieval Run + Chat Trace）。"""
from datetime import datetime, timedelta
from typing import List, Optional, Tuple

from server.chat_trace_store import RETENTION_CHAT_GLOBAL, list_traces as list_chat_traces
from server.knowledge import normalize_kb_name, validate_vectorstore_name
from server.retrieval_store import RETENTION_RETRIEVAL_PER_KB, list_runs as list_retrieval_runs


def parse_created_at(text: str) -> Optional[datetime]:
    raw = (text or "").strip()
    if not raw:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(raw, fmt)
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(raw.replace(" ", "T"))
    except ValueError:
        return None


def range_cutoff(range_key: str) -> Optional[datetime]:
    key = (range_key or "all").strip().lower()
    now = datetime.now()
    if key == "1h":
        return now - timedelta(hours=1)
    if key == "24h":
        return now - timedelta(hours=24)
    if key == "7d":
        return now - timedelta(days=7)
    return None


def retention_meta() -> dict:
    return {
        "retrieval_per_kb": RETENTION_RETRIEVAL_PER_KB,
        "chat_global": RETENTION_CHAT_GLOBAL,
        "note": "按条数淘汰，非完整审计日志；时间范围筛选在可查到的记录内生效。",
    }


def retrieval_as_trace(item: dict) -> dict:
    run_id = str(item.get("run_id") or "")
    return {
        **item,
        "trace_id": run_id,
        "source": item.get("source") or "retrieval",
    }


def matches_filters(
        item: dict,
        *,
        strategy: str,
        status: str,
        q: str,
        since: Optional[datetime],
) -> bool:
    if strategy and strategy != "all" and str(item.get("strategy") or "") != strategy:
        return False
    if status and status != "all":
        mapped = str(item.get("status") or "")
        if status == "ok" and mapped not in ("completed", "ok"):
            return False
        if status == "degraded" and mapped not in ("partial", "degraded"):
            return False
        if status == "failed" and mapped not in ("failed", "degraded"):
            return False
        if status == "empty" and mapped != "empty":
            return False
    if q:
        hay = " ".join(
            [
                str(item.get("query") or ""),
                str(item.get("trace_id") or item.get("run_id") or ""),
                str(item.get("kb") or ""),
            ]
        ).lower()
        if q.lower() not in hay:
            return False
    if since:
        created = parse_created_at(str(item.get("created_at") or ""))
        if not created or created < since:
            return False
    return True


def resolve_kb(kb_raw: str) -> Tuple[bool, Optional[str], str, Optional[str]]:
    """返回 (cross_kb, kb_filter, kb_label, error_msg)。"""
    text = (kb_raw or "").strip()
    cross_kb = not text or text.lower() == "all"
    if cross_kb:
        return True, None, "all", None
    kb_name = normalize_kb_name(text)
    if not validate_vectorstore_name(kb_name):
        return False, None, "", "知识库名称不合法"
    return False, kb_name, kb_name, None


def gather_trace_items(
        *,
        kb_raw: str = "",
        source: str = "",
        strategy: str = "all",
        status: str = "all",
        q: str = "",
        range_key: str = "all",
        limit: int = 200,
) -> Tuple[Optional[List[dict]], Optional[str], dict]:
    cross_kb, kb_filter, kb_label, kb_error = resolve_kb(kb_raw)
    if kb_error:
        return None, kb_error, {}
    cap = max(1, min(int(limit or 200), 200))
    source_key = (source or "").strip().lower()
    if source_key and source_key not in ("retrieval", "chat"):
        return None, "source 仅支持 retrieval、chat 或留空", {}

    items: List[dict] = []
    fetch_cap = min(400, max(cap * 2, cap))
    if source_key in ("", "retrieval"):
        items.extend(retrieval_as_trace(row) for row in list_retrieval_runs(kb_filter, fetch_cap))
    if source_key in ("", "chat"):
        items.extend(list_chat_traces(kb_filter, fetch_cap))

    since = range_cutoff(range_key)
    filtered = [
        row for row in items
        if matches_filters(
            row,
            strategy=(strategy or "all").strip(),
            status=(status or "all").strip(),
            q=(q or "").strip(),
            since=since,
        )
    ]
    filtered.sort(
        key=lambda row: (str(row.get("created_at") or ""), str(row.get("trace_id") or "")),
        reverse=True,
    )
    meta = {"kb": kb_label, "limit": cap, "source": source_key or "all", "retention": retention_meta()}
    return filtered[:cap], None, meta