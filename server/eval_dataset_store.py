"""评估数据集存储（与 eval_store 共用 evaluation.db）。"""
import sqlite3
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from server.eval_store import _DB_LOCK, _ensure_schema, db_path

_MAX_ITEMS_PER_DATASET = 500


def _now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _new_dataset_id() -> str:
    return "ds-" + datetime.now().strftime("%Y%m%d%H%M%S") + "-" + uuid.uuid4().hex[:8]


def _new_item_id() -> str:
    return "itm-" + uuid.uuid4().hex[:12]


def _normalize_item_row(row: sqlite3.Row) -> dict:
    return {
        "id": row["item_id"],
        "query": row["query"],
        "kb": row["kb_name"] or "",
        "ground_truth_answer": row["ground_truth_answer"] or "",
        "relevant_docs": row["relevant_docs"] or "",
        "relevant_chunks": row["relevant_chunks"] or "",
        "note": row["note"] or "",
    }


def _dataset_payload(conn: sqlite3.Connection, dataset_id: str) -> Optional[dict]:
    row = conn.execute(
        """
        SELECT dataset_id, name, kb_name, description, source, created_at, updated_at
        FROM eval_dataset WHERE dataset_id = ?
        """,
        (dataset_id,),
    ).fetchone()
    if not row:
        return None
    items = conn.execute(
        """
        SELECT item_id, query, kb_name, ground_truth_answer, relevant_docs, relevant_chunks, note, sort_order
        FROM eval_dataset_item
        WHERE dataset_id = ?
        ORDER BY sort_order ASC, item_id ASC
        """,
        (dataset_id,),
    ).fetchall()
    return {
        "id": row["dataset_id"],
        "name": row["name"],
        "kb": row["kb_name"] or "",
        "description": row["description"] or "",
        "source": row["source"] or "manual",
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "item_count": len(items),
        "items": [_normalize_item_row(item) for item in items],
    }


def list_datasets(kb_name: Optional[str] = None) -> List[dict]:
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            if kb_name:
                rows = conn.execute(
                    """
                    SELECT d.dataset_id, d.name, d.kb_name, d.description, d.source, d.created_at, d.updated_at,
                           (SELECT COUNT(*) FROM eval_dataset_item i WHERE i.dataset_id = d.dataset_id) AS item_count
                    FROM eval_dataset d
                    WHERE d.kb_name = ?
                    ORDER BY d.updated_at DESC, d.dataset_id DESC
                    """,
                    (kb_name,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT d.dataset_id, d.name, d.kb_name, d.description, d.source, d.created_at, d.updated_at,
                           (SELECT COUNT(*) FROM eval_dataset_item i WHERE i.dataset_id = d.dataset_id) AS item_count
                    FROM eval_dataset d
                    ORDER BY d.updated_at DESC, d.dataset_id DESC
                    """
                ).fetchall()
            return [
                {
                    "id": row["dataset_id"],
                    "name": row["name"],
                    "kb": row["kb_name"] or "",
                    "description": row["description"] or "",
                    "source": row["source"] or "manual",
                    "createdAt": row["created_at"],
                    "updatedAt": row["updated_at"],
                    "item_count": int(row["item_count"] or 0),
                }
                for row in rows
            ]
        finally:
            conn.close()


def get_dataset(dataset_id: str) -> Optional[dict]:
    text = str(dataset_id or "").strip()
    if not text:
        return None
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            return _dataset_payload(conn, text)
        finally:
            conn.close()


def create_dataset(
        name: str,
        kb_name: str = "",
        description: str = "",
        source: str = "manual",
        items: Optional[List[dict]] = None,
) -> dict:
    dataset_id = _new_dataset_id()
    now = _now_str()
    body_items = items or []
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            conn.execute(
                """
                INSERT INTO eval_dataset (
                    dataset_id, name, kb_name, description, source, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (dataset_id, name, kb_name or "", description or "", source or "manual", now, now),
            )
            _insert_items(conn, dataset_id, kb_name or "", body_items, 0)
            conn.commit()
            payload = _dataset_payload(conn, dataset_id)
            assert payload is not None
            return payload
        finally:
            conn.close()


def update_dataset_meta(
        dataset_id: str,
        *,
        name: Optional[str] = None,
        kb_name: Optional[str] = None,
        description: Optional[str] = None,
) -> Optional[dict]:
    text = str(dataset_id or "").strip()
    if not text:
        return None
    now = _now_str()
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            row = conn.execute(
                "SELECT dataset_id FROM eval_dataset WHERE dataset_id = ?", (text,)
            ).fetchone()
            if not row:
                return None
            if name is not None:
                conn.execute("UPDATE eval_dataset SET name = ?, updated_at = ? WHERE dataset_id = ?", (name, now, text))
            if kb_name is not None:
                conn.execute(
                    "UPDATE eval_dataset SET kb_name = ?, updated_at = ? WHERE dataset_id = ?",
                    (kb_name, now, text),
                )
            if description is not None:
                conn.execute(
                    "UPDATE eval_dataset SET description = ?, updated_at = ? WHERE dataset_id = ?",
                    (description, now, text),
                )
            conn.commit()
            return _dataset_payload(conn, text)
        finally:
            conn.close()


def delete_dataset(dataset_id: str) -> bool:
    text = str(dataset_id or "").strip()
    if not text:
        return False
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        try:
            _ensure_schema(conn)
            conn.execute("DELETE FROM eval_dataset_item WHERE dataset_id = ?", (text,))
            cur = conn.execute("DELETE FROM eval_dataset WHERE dataset_id = ?", (text,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def _coerce_item(raw: dict, default_kb: str) -> Optional[dict]:
    if not isinstance(raw, dict):
        return None
    query = str(raw.get("query") or "").strip()
    if not query:
        return None
    rel_docs = raw.get("relevant_docs")
    rel_chunks = raw.get("relevant_chunks")
    if isinstance(rel_docs, list):
        rel_docs = ", ".join(str(x) for x in rel_docs)
    if isinstance(rel_chunks, list):
        rel_chunks = ", ".join(str(x) for x in rel_chunks)
    item_id = str(raw.get("id") or "").strip() or _new_item_id()
    return {
        "id": item_id,
        "query": query,
        "kb": str(raw.get("kb") or default_kb or "").strip(),
        "ground_truth_answer": str(raw.get("ground_truth_answer") or ""),
        "relevant_docs": str(rel_docs or ""),
        "relevant_chunks": str(rel_chunks or ""),
        "note": str(raw.get("note") or ""),
    }


def _insert_items(
        conn: sqlite3.Connection,
        dataset_id: str,
        default_kb: str,
        items: List[dict],
        start_order: int,
) -> List[dict]:
    count_row = conn.execute(
        "SELECT COUNT(*) AS c FROM eval_dataset_item WHERE dataset_id = ?",
        (dataset_id,),
    ).fetchone()
    existing = int(count_row["c"] if count_row else 0)
    if existing + len(items) > _MAX_ITEMS_PER_DATASET:
        raise ValueError(f"数据集条目上限为 {_MAX_ITEMS_PER_DATASET} 条")
    saved: List[dict] = []
    order = start_order
    for raw in items:
        item = _coerce_item(raw, default_kb)
        if not item:
            continue
        conn.execute(
            """
            INSERT OR REPLACE INTO eval_dataset_item (
                item_id, dataset_id, query, kb_name, ground_truth_answer,
                relevant_docs, relevant_chunks, note, sort_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item["id"],
                dataset_id,
                item["query"],
                item["kb"],
                item["ground_truth_answer"],
                item["relevant_docs"],
                item["relevant_chunks"],
                item["note"],
                order,
            ),
        )
        saved.append(item)
        order += 1
    return saved


def append_items(dataset_id: str, items: List[dict]) -> Optional[dict]:
    text = str(dataset_id or "").strip()
    if not text or not items:
        return None
    now = _now_str()
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            row = conn.execute(
                "SELECT kb_name FROM eval_dataset WHERE dataset_id = ?", (text,)
            ).fetchone()
            if not row:
                return None
            max_row = conn.execute(
                "SELECT COALESCE(MAX(sort_order), -1) AS m FROM eval_dataset_item WHERE dataset_id = ?",
                (text,),
            ).fetchone()
            start = int(max_row["m"] if max_row else -1) + 1
            _insert_items(conn, text, row["kb_name"] or "", items, start)
            conn.execute("UPDATE eval_dataset SET updated_at = ? WHERE dataset_id = ?", (now, text))
            conn.commit()
            return _dataset_payload(conn, text)
        finally:
            conn.close()


def replace_items(dataset_id: str, items: List[dict]) -> Optional[dict]:
    text = str(dataset_id or "").strip()
    if not text:
        return None
    now = _now_str()
    with _DB_LOCK:
        conn = sqlite3.connect(db_path(), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            _ensure_schema(conn)
            row = conn.execute(
                "SELECT kb_name FROM eval_dataset WHERE dataset_id = ?", (text,)
            ).fetchone()
            if not row:
                return None
            default_kb = row["kb_name"] or ""
            if len(items) > _MAX_ITEMS_PER_DATASET:
                raise ValueError(f"数据集条目上限为 {_MAX_ITEMS_PER_DATASET} 条")
            conn.execute("DELETE FROM eval_dataset_item WHERE dataset_id = ?", (text,))
            _insert_items(conn, text, default_kb, items, 0)
            conn.execute("UPDATE eval_dataset SET updated_at = ? WHERE dataset_id = ?", (now, text))
            conn.commit()
            return _dataset_payload(conn, text)
        finally:
            conn.close()