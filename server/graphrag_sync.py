"""GraphRAG 逐文件同步状态。

表建在现有 info.db 上，由服务层读写。不改 RAG 索引逻辑。
"""
from datetime import datetime
from typing import Dict, List, Optional

from sqlalchemy import Column, DateTime, Integer, String, UniqueConstraint

from rag.connector.database.base import Base, engine
from rag.connector.database.session import session_scope


class GraphSyncModel(Base):
    """一个知识库文件最近一次 GraphRAG 同步结果。"""

    __tablename__ = "graphrag_sync"
    __table_args__ = (UniqueConstraint("kb_name", "file_name", name="uq_graphrag_sync_file"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    kb_name = Column(String(50), nullable=False, index=True)
    file_name = Column(String(255), nullable=False)
    status = Column(String(20), nullable=False)
    error = Column(String(500), default="")
    synced_at = Column(DateTime, default=datetime.now)


def ensure_sync_table() -> None:
    GraphSyncModel.__table__.create(bind=engine, checkfirst=True)


def _row_to_dict(row: GraphSyncModel) -> dict:
    synced_at = row.synced_at
    if hasattr(synced_at, "strftime"):
        synced_at = synced_at.strftime("%Y-%m-%d %H:%M:%S")
    elif synced_at is not None:
        synced_at = str(synced_at)
    else:
        synced_at = ""
    return {
        "file_name": row.file_name,
        "status": row.status,
        "error": row.error or "",
        "synced_at": synced_at,
    }


def upsert_sync_status(kb_name: str, file_name: str, status: str, error: str = "") -> dict:
    ensure_sync_table()
    now = datetime.now()
    error = (error or "")[:500]
    with session_scope() as session:
        row = (
            session.query(GraphSyncModel)
            .filter(
                GraphSyncModel.kb_name.ilike(kb_name),
                GraphSyncModel.file_name.ilike(file_name),
            )
            .first()
        )
        if row is None:
            row = GraphSyncModel(
                kb_name=kb_name,
                file_name=file_name,
                status=status,
                error=error,
                synced_at=now,
            )
            session.add(row)
        else:
            row.file_name = file_name
            row.status = status
            row.error = error
            row.synced_at = now
        session.flush()
        return _row_to_dict(row)


def list_sync_status(kb_name: str) -> List[dict]:
    ensure_sync_table()
    with session_scope() as session:
        rows = (
            session.query(GraphSyncModel)
            .filter(GraphSyncModel.kb_name.ilike(kb_name))
            .all()
        )
        return [_row_to_dict(row) for row in rows]


def sync_status_map(kb_name: str) -> Dict[str, dict]:
    return {item["file_name"]: item for item in list_sync_status(kb_name)}


def delete_sync_file(kb_name: str, file_name: str) -> None:
    ensure_sync_table()
    with session_scope() as session:
        session.query(GraphSyncModel).filter(
            GraphSyncModel.kb_name.ilike(kb_name),
            GraphSyncModel.file_name.ilike(file_name),
        ).delete(synchronize_session=False)


def delete_sync_kb(kb_name: str) -> None:
    ensure_sync_table()
    with session_scope() as session:
        session.query(GraphSyncModel).filter(
            GraphSyncModel.kb_name.ilike(kb_name),
        ).delete(synchronize_session=False)


def get_sync_status(kb_name: str, file_name: str) -> Optional[dict]:
    for item in list_sync_status(kb_name):
        if item["file_name"].lower() == file_name.lower():
            return item
    return None
