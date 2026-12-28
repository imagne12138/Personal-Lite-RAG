"""Retrieval Lab 运行记录存储（独立 SQLite，不使用 knowledge_base/info.db）。"""
import json
import os
import sqlite3
import threading
from typing import Any, Dict, List, Optional

from rag.common.utils import logger

_DB_LOCK = threading.Lock()
_MAX_RUNS_PER_KB = 50
RETENTION_RETRIEVAL_PER_KB = _MAX_RUNS_PER_KB
_MAX_LIST_PER_KB = 100
_MAX_LIST_ALL = 200
_ROUTE_ORDER = ("vector", "bm25", "graphrag", "nebula")


def db_path() -> str:
    override = os.environ.get("RETRIEVAL_LAB_DB_PATH", "").strip()
    if override:
        parent = os.path.dirname(os.path.abspath(override))
        if parent:
            os.makedirs(parent, exist_ok=True)
        return override
    log_dir = os.path.join(os.getcwd(), "logs")
    os.makedirs(log_dir, exist_ok=True)
    return os.path.join(log_dir, "retrieval_lab.db")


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
        CREATE TABLE IF NOT EXISTS retrieval_run (
            run_id TEXT PRIMARY KEY,
            kb_name TEXT NOT NULL,
            query TEXT NOT NULL,
            strategy TEXT NOT NULL,
            status TEXT NOT NULL,
            total_ms INTEGER NOT NULL DEFAULT 0,
            final_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_retrieval_run_kb_created "
        "ON retrieval_run(kb_name, created_at DESC)"
    )
    conn.commit()


def derive_run_status(payload: dict) -> str:
    routes = payload.get("routes") if isinstance(payload.get("routes"), dict) else {}
    final = payload.get("final") if isinstance(payload.get("final"), list) else []
    failures = [
        route for route in _ROUTE_ORDER
        if isinstance(routes.get(route), dict)
        and routes[route].get("status") in ("failed", "timeout")
    ]
    if not final:
        return "degraded" if failures else "empty"
    if failures:
        return "partial"
    return "completed"


def _routes_summary(routes: Any) -> Dict[str, dict]:
    summary: Dict[str, dict] = {}
    data = routes if isinstance(routes, dict) else {}
    for route in _ROUTE_ORDER:
        entry = data.get(route)
        if not isinstance(entry, dict):
            summary[route] = {
                "status": "disabled",
                "latency_ms": 0,
                "candidate_count": 0,
                "error": None,
            }
            continue
        candidates = entry.get("candidates")
        count = len(candidates) if isinstance(candidates, list) else 0
        summary[route] = {
            "status": entry.get("status") or "disabled",
            "latency_ms": int(entry.get("latency_ms") or 0),
            "candidate_count": count,
            "error": entry.get("error"),
        }
    return summary


def _timings_summary(timings: Any) -> Dict[str, int]:
    data = timings if isinstance(timings, dict) else {}
    keys = (
        "pre_retrieval",
        "query_expansion",
        "embedding",
        "vector",
        "bm25",
        "graphrag",
        "nebula",
        "rrf",
        "rerank",
        "total",
    )
    out: Dict[str, int] = {}
    for key in keys:
        value = data.get(key)
        out[key] = int(value) if value is not None and str(value).strip() != "" else 0
    return out


def summary_from_payload(payload: dict, *, status: Optional[str] = None) -> dict:
    """列表摘要：含 timings 与各路状态，不含 Chunk 正文。"""
    timings = _timings_summary(payload.get("timings_ms"))
    routes_raw = payload.get("routes") if isinstance(payload.get("routes"), dict) else {}
    routes = _routes_summary(routes_raw)
    final = payload.get("final") if isinstance(payload.get("final"), list) else []
    derived = status or derive_run_status(payload)
    total_ms = int(timings.get("total") or 0)
    return {
        "run_id": str(payload.get("run_id") or ""),
        "kb": str(payload.get("kb") or ""),
        "query": str(payload.get("query") or ""),
        "strategy": str(payload.get("strategy") or "auto"),
        "status": derived,
        "total_ms": total_ms,
        "final_count": len(final),
        "created_at": str(payload.get("created_at") or ""),
        "source": "retrieval",
        "token_usage": None,
        "timings_ms": timings,
        "routes": routes,
    }


def _summary_from_row(row: sqlite3.Row) -> dict:
    try:
        payload = json.loads(row["payload_json"])
    except (json.JSONDecodeError, TypeError, KeyError):
        payload = None
    if isinstance(payload, dict) and payload.get("run_id"):
        return summary_from_payload(payload, status=str(row["status"]))
    return {
        "run_id": row["run_id"],
        "kb": row["kb_name"],
        "query": row["query"],
        "strategy": row["strategy"],
        "status": row["status"],
        "total_ms": int(row["total_ms"] or 0),
        "final_count": int(row["final_count"] or 0),
        "created_at": row["created_at"],
        "source": "retrieval",
        "token_usage": None,
        "timings_ms": {"total": int(row["total_ms"] or 0)},
        "routes": _routes_summary({}),
    }


def save_run(payload: dict) -> None:
    if not isinstance(payload, dict) or not payload.get("run_id"):
        return
    run_id = str(payload["run_id"])
    kb_name = str(payload.get("kb") or "")
    query = str(payload.get("query") or "")
    strategy = str(payload.get("strategy") or "auto")
    created_at = str(payload.get("created_at") or "")
    timings = payload.get("timings_ms") if isinstance(payload.get("timings_ms"), dict) else {}
    total_ms = int(timings.get("total") or 0)
    final = payload.get("final") if isinstance(payload.get("final"), list) else []
    status = derive_run_status(payload)
    body = json.dumps(payload, ensure_ascii=False)

    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            conn.execute(
                """
                INSERT OR REPLACE INTO retrieval_run (
                    run_id, kb_name, query, strategy, status, total_ms, final_count, created_at, payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (run_id, kb_name, query, strategy, status, total_ms, len(final), created_at, body),
            )
            conn.execute(
                """
                DELETE FROM retrieval_run
                WHERE kb_name = ?
                AND run_id NOT IN (
                    SELECT run_id FROM retrieval_run
                    WHERE kb_name = ?
                    ORDER BY created_at DESC, run_id DESC
                    LIMIT ?
                )
                """,
                (kb_name, kb_name, _MAX_RUNS_PER_KB),
            )
            conn.commit()
        finally:
            conn.close()


def list_runs(kb_name: Optional[str], limit: int = 50) -> List[dict]:
    """列举 Run 摘要。kb_name 为 None 时跨知识库；单库上限 100，跨库上限 200。"""
    cross_kb = kb_name is None
    default_cap = _MAX_LIST_ALL if cross_kb else 50
    hard_cap = _MAX_LIST_ALL if cross_kb else _MAX_LIST_PER_KB
    cap = max(1, min(int(limit or default_cap), hard_cap))
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            if cross_kb:
                rows = conn.execute(
                    """
                    SELECT run_id, kb_name, query, strategy, status, total_ms, final_count, created_at, payload_json
                    FROM retrieval_run
                    ORDER BY created_at DESC, run_id DESC
                    LIMIT ?
                    """,
                    (cap,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT run_id, kb_name, query, strategy, status, total_ms, final_count, created_at, payload_json
                    FROM retrieval_run
                    WHERE kb_name = ?
                    ORDER BY created_at DESC, run_id DESC
                    LIMIT ?
                    """,
                    (kb_name, cap),
                ).fetchall()
            return [_summary_from_row(row) for row in rows]
        finally:
            conn.close()


def get_run(run_id: str) -> Optional[dict]:
    text = str(run_id or "").strip()
    if not text:
        return None
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            row = conn.execute(
                "SELECT payload_json FROM retrieval_run WHERE run_id = ?",
                (text,),
            ).fetchone()
            if not row:
                return None
            return json.loads(row["payload_json"])
        except (json.JSONDecodeError, TypeError) as exc:
            logger.error(f"{exc.__class__.__name__}: Run 记录 JSON 损坏 run_id={text}: {exc}")
            return None
        finally:
            conn.close()