"""知识库任务与处理日志。

上传仍在一次请求里同步完成。这里只记录实际测到的阶段和日志，
不把索引链路拆成没有单独计时的解析、切分、向量化耗时。
"""
import uuid
from datetime import datetime
from typing import List, Optional

from sqlalchemy import Column, DateTime, Integer, String, Text

from rag.connector.database.base import Base, engine
from rag.connector.database.session import session_scope


class KbTaskModel(Base):
    __tablename__ = "kb_task"

    task_id = Column(String(32), primary_key=True)
    kb_name = Column(String(50), nullable=False, index=True)
    kind = Column(String(20), nullable=False)
    status = Column(String(20), nullable=False)
    error = Column(String(500), default="")
    started_at = Column(DateTime, default=datetime.now)
    finished_at = Column(DateTime, nullable=True)


class KbTaskStageModel(Base):
    __tablename__ = "kb_task_stage"

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(String(32), nullable=False, index=True)
    kb_name = Column(String(50), nullable=False, index=True)
    file_name = Column(String(255), nullable=False, index=True)
    stage = Column(String(20), nullable=False)
    status = Column(String(20), nullable=False)
    duration_ms = Column(Integer, nullable=True)
    error = Column(String(500), default="")
    finished_at = Column(DateTime, default=datetime.now)


class KbTaskLogModel(Base):
    __tablename__ = "kb_task_log"

    id = Column(Integer, primary_key=True, autoincrement=True)
    task_id = Column(String(32), nullable=False, index=True)
    kb_name = Column(String(50), nullable=False, index=True)
    file_name = Column(String(255), default="", index=True)
    level = Column(String(10), nullable=False)
    message = Column(Text, nullable=False)
    created_at = Column(DateTime, default=datetime.now)


def ensure_task_tables() -> None:
    KbTaskModel.__table__.create(bind=engine, checkfirst=True)
    KbTaskStageModel.__table__.create(bind=engine, checkfirst=True)
    KbTaskLogModel.__table__.create(bind=engine, checkfirst=True)


def _fmt(value) -> str:
    if value is None:
        return ""
    if hasattr(value, "strftime"):
        return value.strftime("%Y-%m-%d %H:%M:%S")
    return str(value)


def start_task(kb_name: str, kind: str) -> str:
    ensure_task_tables()
    task_id = uuid.uuid4().hex
    with session_scope() as session:
        session.add(KbTaskModel(
            task_id=task_id,
            kb_name=kb_name,
            kind=kind,
            status="running",
            error="",
            started_at=datetime.now(),
        ))
    return task_id


def finish_task(task_id: str, status: str, error: str = "") -> None:
    ensure_task_tables()
    with session_scope() as session:
        row = session.query(KbTaskModel).filter(KbTaskModel.task_id == task_id).first()
        if row is None:
            return
        row.status = status
        row.error = (error or "")[:500]
        row.finished_at = datetime.now()


def add_stage(
        task_id: str,
        kb_name: str,
        file_name: str,
        stage: str,
        status: str,
        duration_ms: Optional[int] = None,
        error: str = "",
) -> None:
    ensure_task_tables()
    with session_scope() as session:
        session.add(KbTaskStageModel(
            task_id=task_id,
            kb_name=kb_name,
            file_name=file_name,
            stage=stage,
            status=status,
            duration_ms=duration_ms,
            error=(error or "")[:500],
            finished_at=datetime.now(),
        ))


def add_log(task_id: str, kb_name: str, file_name: str, level: str, message: str) -> None:
    ensure_task_tables()
    with session_scope() as session:
        session.add(KbTaskLogModel(
            task_id=task_id,
            kb_name=kb_name,
            file_name=file_name or "",
            level=level,
            message=message,
            created_at=datetime.now(),
        ))


def latest_task(kb_name: str) -> Optional[dict]:
    ensure_task_tables()
    with session_scope() as session:
        row = (
            session.query(KbTaskModel)
            .filter(KbTaskModel.kb_name.ilike(kb_name))
            .order_by(KbTaskModel.started_at.desc())
            .first()
        )
        if row is None:
            return None
        return {
            "task_id": row.task_id,
            "knowledge_base_name": row.kb_name,
            "kind": row.kind,
            "status": row.status,
            "error": row.error or "",
            "started_at": _fmt(row.started_at),
            "finished_at": _fmt(row.finished_at),
        }


def latest_file_stages(kb_name: str, file_name: str) -> List[dict]:
    """每个阶段取该文件最近一次记录。"""
    ensure_task_tables()
    with session_scope() as session:
        rows = (
            session.query(KbTaskStageModel)
            .filter(
                KbTaskStageModel.kb_name.ilike(kb_name),
                KbTaskStageModel.file_name.ilike(file_name),
            )
            .order_by(KbTaskStageModel.finished_at.desc(), KbTaskStageModel.id.desc())
            .all()
        )
    latest = {}
    for row in rows:
        if row.stage in latest:
            continue
        latest[row.stage] = {
            "file_name": row.file_name,
            "stage": row.stage,
            "status": row.status,
            "duration_ms": row.duration_ms,
            "error": row.error or "",
            "finished_at": _fmt(row.finished_at),
            "task_id": row.task_id,
        }
    return list(latest.values())


def list_logs(kb_name: str, file_name: str = "", limit: int = 50) -> List[dict]:
    ensure_task_tables()
    with session_scope() as session:
        query = session.query(KbTaskLogModel).filter(KbTaskLogModel.kb_name.ilike(kb_name))
        if file_name:
            query = query.filter(KbTaskLogModel.file_name.ilike(file_name))
        rows = query.order_by(KbTaskLogModel.id.desc()).limit(limit).all()
    rows = list(reversed(rows))
    return [{
        "task_id": row.task_id,
        "file_name": row.file_name or "",
        "level": row.level,
        "message": row.message,
        "created_at": _fmt(row.created_at),
    } for row in rows]


def delete_tasks_kb(kb_name: str) -> None:
    ensure_task_tables()
    with session_scope() as session:
        session.query(KbTaskLogModel).filter(KbTaskLogModel.kb_name.ilike(kb_name)).delete(synchronize_session=False)
        session.query(KbTaskStageModel).filter(KbTaskStageModel.kb_name.ilike(kb_name)).delete(synchronize_session=False)
        session.query(KbTaskModel).filter(KbTaskModel.kb_name.ilike(kb_name)).delete(synchronize_session=False)
