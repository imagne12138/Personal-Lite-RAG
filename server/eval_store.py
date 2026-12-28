"""Evaluation 实验结果存储（独立 SQLite，不使用 knowledge_base/info.db）。"""
import json
import os
import sqlite3
import threading
from typing import Any, Dict, List, Optional

from rag.common.utils import logger

_DB_LOCK = threading.Lock()
_MAX_RUNS_GLOBAL = 100


def db_path() -> str:
    override = os.environ.get("EVALUATION_DB_PATH", "").strip()
    if override:
        parent = os.path.dirname(os.path.abspath(override))
        if parent:
            os.makedirs(parent, exist_ok=True)
        return override
    log_dir = os.path.join(os.getcwd(), "logs")
    os.makedirs(log_dir, exist_ok=True)
    return os.path.join(log_dir, "evaluation.db")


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
        CREATE TABLE IF NOT EXISTS eval_dataset (
            dataset_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kb_name TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'manual',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS eval_dataset_item (
            item_id TEXT PRIMARY KEY,
            dataset_id TEXT NOT NULL,
            query TEXT NOT NULL,
            kb_name TEXT NOT NULL DEFAULT '',
            ground_truth_answer TEXT NOT NULL DEFAULT '',
            relevant_docs TEXT NOT NULL DEFAULT '',
            relevant_chunks TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (dataset_id) REFERENCES eval_dataset(dataset_id) ON DELETE CASCADE
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_eval_dataset_kb ON eval_dataset(kb_name, updated_at DESC)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_eval_item_dataset ON eval_dataset_item(dataset_id, sort_order)"
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS eval_run (
            run_id TEXT PRIMARY KEY,
            kb_name TEXT NOT NULL,
            dataset_id TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_eval_run_kb_created ON eval_run(kb_name, created_at DESC)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_eval_run_dataset ON eval_run(dataset_id, created_at DESC)"
    )
    conn.commit()


def save_run(payload: dict) -> None:
    if not isinstance(payload, dict) or not payload.get("run_id"):
        return
    run_id = str(payload["run_id"])
    kb_name = str(payload.get("kb") or "")
    dataset_id = str(payload.get("dataset_id") or "")
    name = str(payload.get("name") or run_id)
    status = str(payload.get("status") or "completed")
    created_at = str(payload.get("created_at") or "")
    body = json.dumps(payload, ensure_ascii=False)

    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        try:
            _ensure_schema(conn)
            conn.execute(
                """
                INSERT OR REPLACE INTO eval_run (
                    run_id, kb_name, dataset_id, name, status, created_at, payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (run_id, kb_name, dataset_id, name, status, created_at, body),
            )
            conn.execute(
                """
                DELETE FROM eval_run
                WHERE run_id NOT IN (
                    SELECT run_id FROM eval_run
                    ORDER BY created_at DESC, run_id DESC
                    LIMIT ?
                )
                """,
                (_MAX_RUNS_GLOBAL,),
            )
            conn.commit()
        finally:
            conn.close()


def list_runs(
        kb_name: Optional[str] = None,
        dataset_id: Optional[str] = None,
        limit: int = 50,
        include_details: bool = True,
) -> List[dict]:
    cap = max(1, min(int(limit or 50), 100))
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            sql = "SELECT payload_json FROM eval_run WHERE 1=1"
            params: List[Any] = []
            if kb_name:
                sql += " AND kb_name = ?"
                params.append(kb_name)
            if dataset_id:
                sql += " AND dataset_id = ?"
                params.append(dataset_id)
            sql += " ORDER BY created_at DESC, run_id DESC LIMIT ?"
            params.append(cap)
            rows = conn.execute(sql, params).fetchall()
            items: List[dict] = []
            for row in rows:
                try:
                    payload = json.loads(row["payload_json"])
                except (json.JSONDecodeError, TypeError) as exc:
                    logger.error(f"{exc.__class__.__name__}: Eval 记录 JSON 损坏: {exc}")
                    continue
                if not include_details and isinstance(payload, dict):
                    slim = dict(payload)
                    slim.pop("details", None)
                    items.append(slim)
                else:
                    items.append(payload)
            return items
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
                "SELECT payload_json FROM eval_run WHERE run_id = ?",
                (text,),
            ).fetchone()
            if not row:
                return None
            return json.loads(row["payload_json"])
        except (json.JSONDecodeError, TypeError) as exc:
            logger.error(f"{exc.__class__.__name__}: Eval 记录 JSON 损坏 run_id={text}: {exc}")
            return None


def delete_run(run_id: str) -> bool:
    text = str(run_id or "").strip()
    if not text:
        return False
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        try:
            _ensure_schema(conn)
            cur = conn.execute("DELETE FROM eval_run WHERE run_id = ?", (text,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()