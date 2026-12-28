"""Chat 请求 Trace 存储（独立 SQLite，不使用 knowledge_base/info.db）。"""
import json
import os
import sqlite3
import threading
from datetime import datetime
from typing import Any, Dict, List, Optional

from rag.common.utils import logger

_DB_LOCK = threading.Lock()
_MAX_TRACES = 200
RETENTION_CHAT_GLOBAL = _MAX_TRACES
_chat_seq = 0
_chat_seq_lock = threading.Lock()

_RESULT_LIST_PREVIEW = 240


def db_path() -> str:
    override = os.environ.get("CHAT_TRACE_DB_PATH", "").strip()
    if override:
        parent = os.path.dirname(os.path.abspath(override))
        if parent:
            os.makedirs(parent, exist_ok=True)
        return override
    log_dir = os.path.join(os.getcwd(), "logs")
    os.makedirs(log_dir, exist_ok=True)
    return os.path.join(log_dir, "chat_traces.db")


def next_chat_trace_id() -> str:
    global _chat_seq
    with _chat_seq_lock:
        _chat_seq = (_chat_seq + 1) % 100
        seq = _chat_seq
    return datetime.now().strftime("c-%Y%m%d-%H%M%S-") + f"{seq:02d}"


def create_tables() -> None:
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        try:
            _ensure_schema(conn)
        finally:
            conn.close()


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS chat_trace (
            trace_id TEXT PRIMARY KEY,
            kb_name TEXT NOT NULL,
            query TEXT NOT NULL,
            status TEXT NOT NULL,
            total_ms INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_chat_trace_kb_created ON chat_trace(kb_name, created_at DESC)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_chat_trace_created ON chat_trace(created_at DESC)"
    )
    conn.commit()


def derive_chat_status(payload: dict) -> str:
    if payload.get("generate_error"):
        return "failed"
    result = str(payload.get("result") or "").strip()
    if not result:
        return "empty"
    return "completed"


def _token_usage_from_payload(payload: dict) -> Optional[dict]:
    debug = payload.get("debug") if isinstance(payload.get("debug"), dict) else {}
    generate = debug.get("generate") if isinstance(debug.get("generate"), dict) else {}
    usage = generate.get("usage")
    if not isinstance(usage, dict):
        return None
    out = {}
    for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
        value = usage.get(key)
        if value is not None:
            out[key] = int(value)
    return out or None


def summary_from_payload(payload: dict, *, status: Optional[str] = None) -> dict:
    timings = payload.get("timings_ms") if isinstance(payload.get("timings_ms"), dict) else {}
    total_ms = int(timings.get("total") or 0)
    derived = status or derive_chat_status(payload)
    trace_id = str(payload.get("trace_id") or "")
    preview = str(payload.get("result") or "")
    if len(preview) > _RESULT_LIST_PREVIEW:
        preview = preview[:_RESULT_LIST_PREVIEW] + "…"
    return {
        "trace_id": trace_id,
        "run_id": trace_id,
        "source": "chat",
        "kb": str(payload.get("kb") or ""),
        "query": str(payload.get("query") or ""),
        "strategy": "chat",
        "status": derived,
        "total_ms": total_ms,
        "final_count": 0,
        "created_at": str(payload.get("created_at") or ""),
        "token_usage": _token_usage_from_payload(payload),
        "timings_ms": {
            "pre_retrieval": 0,
            "query_expansion": 0,
            "embedding": 0,
            "vector": 0,
            "bm25": 0,
            "graphrag": 0,
            "nebula": 0,
            "rrf": 0,
            "rerank": 0,
            "retrieval": int(timings.get("retrieval") or 0),
            "generate": int(timings.get("generate") or 0),
            "total": total_ms,
        },
        "routes": None,
        "result_preview": preview,
    }


def _summary_from_row(row: sqlite3.Row) -> dict:
    try:
        payload = json.loads(row["payload_json"])
    except (json.JSONDecodeError, TypeError, KeyError):
        payload = None
    if isinstance(payload, dict) and payload.get("trace_id"):
        return summary_from_payload(payload, status=str(row["status"]))
    trace_id = row["trace_id"]
    return {
        "trace_id": trace_id,
        "run_id": trace_id,
        "source": "chat",
        "kb": row["kb_name"],
        "query": row["query"],
        "strategy": "chat",
        "status": row["status"],
        "total_ms": int(row["total_ms"] or 0),
        "final_count": 0,
        "created_at": row["created_at"],
        "token_usage": None,
        "timings_ms": {"total": int(row["total_ms"] or 0)},
        "routes": None,
        "result_preview": "",
    }


def save_trace(payload: dict) -> None:
    if not isinstance(payload, dict) or not payload.get("trace_id"):
        return
    trace_id = str(payload["trace_id"])
    kb_name = str(payload.get("kb") or "")
    query = str(payload.get("query") or "")
    created_at = str(payload.get("created_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    timings = payload.get("timings_ms") if isinstance(payload.get("timings_ms"), dict) else {}
    total_ms = int(timings.get("total") or 0)
    status = derive_chat_status(payload)
    body = json.dumps(payload, ensure_ascii=False)

    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        try:
            _ensure_schema(conn)
            conn.execute(
                """
                INSERT OR REPLACE INTO chat_trace (
                    trace_id, kb_name, query, status, total_ms, created_at, payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (trace_id, kb_name, query, status, total_ms, created_at, body),
            )
            conn.execute(
                """
                DELETE FROM chat_trace
                WHERE trace_id NOT IN (
                    SELECT trace_id FROM chat_trace
                    ORDER BY created_at DESC, trace_id DESC
                    LIMIT ?
                )
                """,
                (_MAX_TRACES,),
            )
            conn.commit()
        finally:
            conn.close()


def list_traces(kb_name: Optional[str], limit: int = 50) -> List[dict]:
    cross_kb = kb_name is None
    hard_cap = 200 if cross_kb else 100
    cap = max(1, min(int(limit or 50), hard_cap))
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            if cross_kb:
                rows = conn.execute(
                    """
                    SELECT trace_id, kb_name, query, status, total_ms, created_at, payload_json
                    FROM chat_trace
                    ORDER BY created_at DESC, trace_id DESC
                    LIMIT ?
                    """,
                    (cap,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT trace_id, kb_name, query, status, total_ms, created_at, payload_json
                    FROM chat_trace
                    WHERE kb_name = ?
                    ORDER BY created_at DESC, trace_id DESC
                    LIMIT ?
                    """,
                    (kb_name, cap),
                ).fetchall()
            return [_summary_from_row(row) for row in rows]
        finally:
            conn.close()


def get_trace(trace_id: str) -> Optional[dict]:
    text = str(trace_id or "").strip()
    if not text:
        return None
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            row = conn.execute(
                "SELECT payload_json FROM chat_trace WHERE trace_id = ?",
                (text,),
            ).fetchone()
            if not row:
                return None
            payload = json.loads(row["payload_json"])
            if not isinstance(payload, dict):
                return None
            payload["source"] = "chat"
            payload["run_id"] = payload.get("trace_id") or text
            return payload
        except (json.JSONDecodeError, TypeError) as exc:
            logger.error(f"{exc.__class__.__name__}: Chat Trace JSON 损坏 trace_id={text}: {exc}")
            return None
        finally:
            conn.close()