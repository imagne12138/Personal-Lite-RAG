"""知识库管理相关接口与业务逻辑。

包含知识库的创建、删除、清空、文件上传/向量化，以及向量库实例的缓存管理。
注意：本模块只做服务层的校验与编排，核心 RAG 流程仍在 rag 包内。
"""
import hashlib
import json
import os
import re
import shutil
import threading
import time
import urllib.parse
from typing import Dict, List, Optional

from fastapi import Body, File, Form, UploadFile

from rag.chains.indexing import IndexingChain
from rag.common.configuration import settings
from rag.common.utils import logger, run_in_thread_pool
from rag.connector.database.base import KB_ROOT_PATH
from rag.connector.database.models.knowledge_base_model import KnowledgeBaseModel
from rag.connector.database.repository.knowledge_base_repository import (
    add_kb_to_db,
    delete_kb_from_db,
    list_kbs_from_db,
    load_kb_from_db,
)
from rag.connector.database.repository.knowledge_file_repository import (
    delete_file_from_db,
    delete_files_from_db,
    get_file_detail,
    list_files_from_db,
)
from rag.connector.database.session import session_scope
from rag.connector.database.utils import (
    KnowledgeFile,
    get_doc_path,
    get_file_path,
    get_kb_path,
)
from rag.connector.utils import get_vectorstore
from rag.connector.vectorstore.base import VectorStoreBase
from rag.connector.base import embedding_model

from server.graphrag_sync import (
    delete_sync_file,
    delete_sync_kb,
    list_sync_status,
    sync_status_map,
    upsert_sync_status,
)
from server.kb_tasks import (
    add_log,
    add_stage,
    delete_tasks_kb,
    finish_task,
    latest_file_stages,
    latest_task,
    list_logs,
    start_task,
)
from server.utils import BaseResponse, ListResponse

# 知识库名称：字母/数字开头，仅允许字母、数字、下划线、连字符、点，长度 1~50
KB_NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$")

CHUNK_SIZE = settings.text_splitter.chunk_size
OVERLAP_SIZE = settings.text_splitter.chunk_overlap
ZH_TITLE_ENHANCE = False
CHUNK_PAGE_DEFAULT = 20
CHUNK_PAGE_MAX = 50
# Milvus query 单次上限；总数按此截断，避免一次拉出全部向量
CHUNK_COUNT_CAP = 16384

# ---------------------------------------------------------------------------
# 向量库实例缓存：避免每次请求都重新建立 Milvus 连接
# ---------------------------------------------------------------------------
_vectorstore_cache: Dict[str, VectorStoreBase] = {}
_vectorstore_lock = threading.Lock()


def get_vectorstore_cached(knowledge_base_name: str, vector_store_type: str) -> VectorStoreBase:
    """按知识库名称缓存向量库实例（线程安全）。"""
    key = knowledge_base_name.lower()
    with _vectorstore_lock:
        cached = _vectorstore_cache.get(key)
        if cached is None:
            cached = get_vectorstore(knowledge_base_name, vector_store_type, embedding_model)
            _vectorstore_cache[key] = cached
        return cached


def evict_vectorstore_cache(knowledge_base_name: str) -> None:
    """知识库被删除后移除对应的向量库缓存。"""
    with _vectorstore_lock:
        _vectorstore_cache.pop(knowledge_base_name.lower(), None)


class KBServiceFactory:
    """根据知识库名称获取向量库服务。"""

    @staticmethod
    def get_service(kb_name: str, vector_store_type: str) -> VectorStoreBase:
        return get_vectorstore_cached(kb_name, vector_store_type)

    @staticmethod
    def get_service_by_name(kb_name: str) -> Optional[VectorStoreBase]:
        """从 DB 中查询知识库的向量库类型，并返回向量库实例；不存在返回 None。"""
        db_name, vs_type, _ = load_kb_from_db(kb_name)
        if db_name is None:
            return None
        return get_vectorstore_cached(db_name, vs_type)


def get_kb_vectorstore(kb_name: str) -> Optional[VectorStoreBase]:
    """获取知识库对应的向量库实例；知识库不存在时返回 None。"""
    db_name, vs_type, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return None
    return get_vectorstore_cached(db_name, vs_type)


# ---------------------------------------------------------------------------
# 参数校验与路径安全
# ---------------------------------------------------------------------------
def normalize_kb_name(name: Optional[str]) -> str:
    """URL 解码并去除首尾空白。"""
    return urllib.parse.unquote((name or "").strip())


def validate_vectorstore_name(name: str) -> bool:
    """校验知识库名称是否合法（防止路径穿越与非法字符）。"""
    if not isinstance(name, str) or ".." in name:
        return False
    return KB_NAME_PATTERN.match(name) is not None


def _format_db_time(value) -> str:
    """把数据库时间格式化成页面使用的字符串。"""
    if value is None:
        return ""
    if hasattr(value, "strftime"):
        return value.strftime("%Y-%m-%d %H:%M:%S")
    return str(value)


def filename_source(file_name: str) -> str:
    """文件名 UTF-8 MD5，与向量库 metadata.source 的算法一致。"""
    return hashlib.md5((file_name or "").encode("utf-8")).hexdigest()


def _load_kb_detail(kb_name: str) -> Optional[dict]:
    """读取知识库元数据。不改表，只把已有列返回给接口。"""
    with session_scope() as session:
        kb = (
            session.query(KnowledgeBaseModel)
            .filter(KnowledgeBaseModel.kb_name.ilike(kb_name))
            .first()
        )
        if kb is None:
            return None
        return {
            "knowledge_base_name": kb.kb_name,
            "vector_store_type": kb.vs_type or "",
            "embed_model": kb.embed_model or "",
            "file_count": int(kb.file_count or 0),
            "create_time": _format_db_time(kb.create_time),
            "kb_info": kb.kb_info or "",
        }


def sanitize_upload_filename(filename: Optional[str]) -> Optional[str]:
    """提取安全的文件名（去掉路径部分，拒绝空名与 . / ..）。"""
    if not filename:
        return None
    name = filename.replace("\\", "/").split("/")[-1].replace("\x00", "").strip()
    if name in ("", ".", "..") or "/" in name or "\\" in name:
        return None
    return name


def _remove_local_files(knowledge_base_name: str, remove_root: bool = False) -> None:
    """删除知识库在本地磁盘上的文件。

    remove_root=False 时只删除 content 目录（清空知识库）；
    remove_root=True 时删除整个知识库目录（删除知识库）。
    """
    root = os.path.realpath(KB_ROOT_PATH)
    target = os.path.realpath(
        get_kb_path(knowledge_base_name) if remove_root else get_doc_path(knowledge_base_name)
    )
    if target != root and not target.startswith(root + os.sep):
        raise ValueError(f"非法路径：{target}")
    if os.path.isdir(target):
        shutil.rmtree(target)
        logger.info(f"已删除本地文件目录：{target}")


def _content_file_path(knowledge_base_name: str, file_name: str) -> str:
    """返回 content 目录内的文件路径，并拒绝越出该目录。"""
    root = os.path.realpath(get_doc_path(knowledge_base_name))
    target = os.path.realpath(get_file_path(knowledge_base_name, file_name))
    if target != root and not target.startswith(root + os.sep):
        raise ValueError(f"非法路径：{target}")
    return target


def _content_file_exists(knowledge_base_name: str, file_name: str) -> bool:
    return os.path.isfile(_content_file_path(knowledge_base_name, file_name))


def _remove_local_file(knowledge_base_name: str, file_name: str) -> None:
    """删除知识库 content 目录中的单个文件。"""
    target = _content_file_path(knowledge_base_name, file_name)
    if os.path.isfile(target):
        os.remove(target)
        logger.info(f"已删除本地文件：{target}")


def _resolve_kb_file(knowledge_base_name: str, file_name: str):
    """校验知识库与文件名，确认文件记录存在。返回 (db_name, safe_file_name) 或 BaseResponse。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    safe_name = sanitize_upload_filename(file_name)
    if not safe_name:
        return BaseResponse(code=400, msg="文件名不合法")

    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    detail = get_file_detail(db_name, safe_name) or {}
    if not detail.get("file_name"):
        return BaseResponse(code=404, msg=f"未找到文件 {safe_name}")
    return db_name, detail.get("file_name") or safe_name


def _milvus_literal(value: str) -> str:
    return (value or "").replace("\\", "\\\\").replace('"', '\\"')


def _normalize_chunk_metadata(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {"raw": raw}
        if isinstance(parsed, dict):
            return parsed
    return {}


def _query_vector_chunks(vectorstore, file_name: str, offset: int, limit: int) -> dict:
    """从向量库按文件名 MD5 分页读取 chunk 原文。集合不存在时返回空页。"""
    client = getattr(vectorstore, "pyclient", None)
    collection = getattr(vectorstore, "collection_name", None)
    if client is None or not collection or not client.has_collection(collection):
        return {"total": 0, "items": []}

    if file_name:
        expr = f'metadata["source"] == "{_milvus_literal(filename_source(file_name))}"'
    else:
        expr = 'pk != ""'

    id_rows = client.query(
        collection_name=collection,
        filter=expr,
        output_fields=["pk"],
        limit=CHUNK_COUNT_CAP,
    ) or []
    total = len(id_rows)
    if offset >= total:
        return {"total": total, "items": []}

    rows = client.query(
        collection_name=collection,
        filter=expr,
        output_fields=["pk", "text", "metadata"],
        offset=offset,
        limit=limit,
    ) or []
    items = []
    for row in rows:
        items.append({
            "id": str(row.get("pk") or ""),
            "text": row.get("text") or "",
            "metadata": _normalize_chunk_metadata(row.get("metadata")),
        })
    return {"total": total, "items": items}


# ---------------------------------------------------------------------------
# 知识库列表 / 创建 / 删除 / 清空
# ---------------------------------------------------------------------------
def list_kbs():
    """获取知识库名称列表。"""
    return ListResponse(data=list_kbs_from_db())


def list_files(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
) -> BaseResponse:
    """获取知识库中的文件列表（含文件大小、文本块数、创建时间等元数据）。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    files: List[dict] = []
    for file_name in list_files_from_db(db_name):
        detail = get_file_detail(db_name, file_name) or {}
        stored_name = detail.get("file_name", file_name)
        file_mtime = detail.get("file_mtime")
        files.append({
            "file_name": stored_name,
            "file_ext": detail.get("file_ext", ""),
            "file_size": detail.get("file_size"),
            "docs_count": detail.get("docs_count"),
            "create_time": _format_db_time(detail.get("create_time")),
            "document_loader": detail.get("document_loader") or "",
            "text_splitter": detail.get("text_splitter") or "",
            "file_version": detail.get("file_version"),
            "file_mtime": None if file_mtime is None else float(file_mtime),
            "source": filename_source(stored_name),
        })
    sync_map = sync_status_map(db_name)
    for item in files:
        record = sync_map.get(item["file_name"]) or {}
        item["graphrag_status"] = record.get("status") or ""
        item["graphrag_error"] = record.get("error") or ""
        item["graphrag_synced_at"] = record.get("synced_at") or ""
    return BaseResponse(code=200, msg="success", data=files)


def _graphrag_binding() -> dict:
    return {
        "enabled": bool(settings.graphrag.enabled),
        "auto_sync": bool(settings.graphrag.auto_sync),
        "default_knowledge_base": settings.graphrag.default_knowledge_base,
    }


def get_graphrag_sync(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
) -> BaseResponse:
    """读取该知识库已记录的逐文件 GraphRAG 同步状态。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")
    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")
    data = _graphrag_binding()
    data["knowledge_base_name"] = db_name
    data["files"] = list_sync_status(db_name)
    return BaseResponse(code=200, msg="success", data=data)


def get_kb_detail(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
) -> BaseResponse:
    """获取知识库详情（向量库类型、嵌入模型、创建时间等已有元数据）。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    detail = _load_kb_detail(kb_name)
    if detail is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")
    return BaseResponse(code=200, msg="success", data=detail)


def list_chunks(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
        file_name: str = Body("", description="文件名，空则返回该库全部 chunk"),
        offset: int = Body(0, description="分页偏移"),
        limit: int = Body(CHUNK_PAGE_DEFAULT, description="每页条数，1~50"),
) -> BaseResponse:
    """分页读取已入库文本块。原文来自向量库，按文件名 MD5 过滤。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")
    if offset < 0:
        return BaseResponse(code=400, msg="offset 不能小于 0")
    if limit < 1 or limit > CHUNK_PAGE_MAX:
        return BaseResponse(code=400, msg=f"limit 需在 1~{CHUNK_PAGE_MAX} 之间")

    safe_name = ""
    if str(file_name or "").strip():
        resolved = _resolve_kb_file(kb_name, file_name)
        if isinstance(resolved, BaseResponse):
            return resolved
        kb_name, safe_name = resolved
    else:
        db_name, _, _ = load_kb_from_db(kb_name)
        if db_name is None:
            return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")
        kb_name = db_name

    vs = get_kb_vectorstore(kb_name)
    if vs is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    try:
        page = _query_vector_chunks(vs, safe_name, offset, limit)
    except Exception as e:
        msg = f"查询文本块失败：{e}"
        logger.error(f"{e.__class__.__name__}: {msg}", exc_info=e)
        return BaseResponse(code=500, msg=msg)

    return BaseResponse(code=200, msg="success", data={
        "knowledge_base_name": kb_name,
        "file_name": safe_name,
        "total": page["total"],
        "offset": offset,
        "limit": limit,
        "items": page["items"],
    })


def delete_knowledge_file(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
        file_name: str = Body(..., description="文件名", examples=["a.pdf"]),
) -> BaseResponse:
    """删除单个文件：向量记录、数据库记录与本地 content 文件。"""
    resolved = _resolve_kb_file(knowledge_base_name, file_name)
    if isinstance(resolved, BaseResponse):
        return resolved
    db_name, safe_name = resolved

    vs = get_kb_vectorstore(db_name)
    if vs is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {db_name}")

    task_id = _begin_task(db_name, "delete")
    try:
        vs.delete_doc(safe_name)
        delete_file_from_db(KnowledgeFile(filename=safe_name, knowledge_base_name=db_name))
        delete_sync_file(db_name, safe_name)
    except Exception as e:
        msg = f"删除文件时出现意外：{e}"
        logger.error(f"{e.__class__.__name__}: {msg}", exc_info=e)
        _task_log(task_id, db_name, safe_name, "error", msg)
        _end_task(task_id, "failed", msg)
        return BaseResponse(code=500, msg=msg)

    try:
        _remove_local_file(db_name, safe_name)
    except Exception as e:
        logger.warning(f"文件 {safe_name} 的索引记录已删除，但清理本地文件失败：{e}")
        _task_log(task_id, db_name, safe_name, "warning", f"索引记录已删除，但清理本地文件失败：{e}")

    _task_log(task_id, db_name, safe_name, "info", "已删除向量、数据库记录和同步状态")
    _end_task(task_id, "done")
    return BaseResponse(
        code=200,
        msg=f"已删除文件 {safe_name}",
        data={"knowledge_base_name": db_name, "file_name": safe_name, "task_id": task_id},
    )


def reindex_knowledge_file(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
        file_name: str = Body(..., description="文件名", examples=["a.pdf"]),
) -> BaseResponse:
    """对磁盘上仍在的文件重新切分并写入向量库。失败原因放在 failed_files。"""
    resolved = _resolve_kb_file(knowledge_base_name, file_name)
    if isinstance(resolved, BaseResponse):
        return resolved
    db_name, safe_name = resolved

    try:
        on_disk = _content_file_exists(db_name, safe_name)
    except ValueError as e:
        return BaseResponse(code=400, msg=str(e))
    if not on_disk:
        return BaseResponse(code=404, msg=f"文件不在磁盘上：{safe_name}")

    task_id = _begin_task(db_name, "reindex")
    index_started = time.perf_counter()
    failed_files = update_docs(knowledge_base_name=db_name, file_names=[safe_name])
    index_ms = int((time.perf_counter() - index_started) * 1000)
    succeeded = [] if safe_name in failed_files else [safe_name]
    if succeeded:
        _task_stage(task_id, db_name, safe_name, "indexing", "done", index_ms)
        _task_log(task_id, db_name, safe_name, "info", f"重新索引完成，耗时 {index_ms} ms；解析、切分、向量化未单独计时")
        _record_sync_stages(task_id, db_name, succeeded)
        _end_task(task_id, "done")
    else:
        reason = failed_files.get(safe_name) or "重新索引失败"
        _task_stage(task_id, db_name, safe_name, "indexing", "failed", index_ms, reason)
        _task_log(task_id, db_name, safe_name, "error", reason)
        _end_task(task_id, "failed", reason)
    return BaseResponse(
        code=200,
        msg="重新索引完成",
        data={"failed_files": failed_files, "succeeded_files": succeeded, "task_id": task_id},
    )


def create_knowledge_base(
        knowledge_base_name: str = Body("test_kb"),
        vector_store_type: str = Body("milvus"),
) -> BaseResponse:
    """创建知识库（只写入 DB 元数据，不连接向量库）。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not kb_name:
        return BaseResponse(code=400, msg="知识库名称不能为空，请重新填写知识库名称")
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法：仅支持字母、数字、下划线、连字符和点，长度 1~50")

    # 只查数据库判断是否存在，避免不必要的向量库连接
    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is not None:
        return BaseResponse(code=409, msg=f"已存在同名知识库 {kb_name}")

    try:
        embed_model = settings.embeddings.model_name_or_path
        res = add_kb_to_db(kb_name, "", vector_store_type, embed_model)
        if not res:
            raise RuntimeError("保存知识库信息失败")
    except Exception as e:
        msg = f"创建知识库出错： {e}"
        logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
        return BaseResponse(code=500, msg=msg)

    return BaseResponse(
        code=200,
        msg=f"已新增知识库 {kb_name}",
        data={"knowledge_base_name": kb_name, "vector_store_type": vector_store_type},
    )


def delete_knowledge_base(
        knowledge_base_name: str = Body("test_kb"),
) -> BaseResponse:
    """删除知识库：清空向量库、DB 记录与本地文件。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    db_name, vs_type, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    try:
        vs = get_vectorstore_cached(db_name, vs_type)
        vs.drop_vectorstore()
        delete_files_from_db(db_name)
        delete_kb_from_db(db_name)
        delete_sync_kb(db_name)
        delete_tasks_kb(db_name)
        evict_vectorstore_cache(db_name)
    except Exception as e:
        msg = f"删除知识库时出现意外： {e}"
        logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
        return BaseResponse(code=500, msg=msg)

    try:
        _remove_local_files(db_name, remove_root=True)
    except Exception as e:
        logger.warning(f"知识库 {db_name} 已删除，但清理本地文件失败：{e}")

    return BaseResponse(code=200, msg=f"成功删除知识库 {db_name}")


def clear_knowledge_base(
        knowledge_base_name: str = Body("test_kb"),
) -> BaseResponse:
    """清空知识库：清空向量库与 DB 文件记录，并删除本地 content 文件，保留知识库本身。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    db_name, vs_type, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    try:
        vs = get_vectorstore_cached(db_name, vs_type)
        vs.clear_vectorstore()
        delete_files_from_db(db_name)
        delete_sync_kb(db_name)
        delete_tasks_kb(db_name)
    except Exception as e:
        msg = f"清空知识库时出现意外： {e}"
        logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
        return BaseResponse(code=500, msg=msg)

    try:
        _remove_local_files(db_name, remove_root=False)
    except Exception as e:
        logger.warning(f"知识库 {db_name} 已清空，但清理本地文件失败：{e}")

    return BaseResponse(code=200, msg=f"成功清空知识库 {db_name}")


# ---------------------------------------------------------------------------
# 文件上传与向量化
# ---------------------------------------------------------------------------
def _save_single_file(file: UploadFile, knowledge_base_name: str, override: bool) -> dict:
    """保存单个上传文件到知识库 content 目录。"""
    raw_filename = file.filename or ""
    filename = sanitize_upload_filename(raw_filename)
    if not filename:
        msg = f"文件名不合法：{raw_filename or '(空)'}"
        logger.warning(msg)
        return {"code": 400, "msg": msg, "file_name": raw_filename or "unnamed"}

    file_path = get_file_path(knowledge_base_name=knowledge_base_name, doc_name=filename)
    try:
        content = file.file.read()
        if (
                os.path.isfile(file_path)
                and not override
                and os.path.getsize(file_path) == len(content)
        ):
            msg = f"文件 {filename} 已存在。"
            logger.warning(msg)
            return {"code": 409, "msg": msg, "file_name": filename}

        os.makedirs(os.path.dirname(file_path), exist_ok=True)
        with open(file_path, "wb") as f:
            f.write(content)
        return {"code": 200, "msg": f"成功上传文件 {filename}", "file_name": filename}
    except Exception as e:
        msg = f"{filename} 文件上传失败，报错信息为: {e}"
        logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
        return {"code": 500, "msg": msg, "file_name": filename}


def _save_files_in_thread(
        files: List[UploadFile],
        knowledge_base_name: str,
        override: bool,
):
    """通过线程池保存上传文件，逐个产出保存结果。"""
    params = [
        {"file": file, "knowledge_base_name": knowledge_base_name, "override": override}
        for file in files
    ]
    yield from run_in_thread_pool(_save_single_file, params=params)


def _record_sync(kb_name: str, file_name: str, status: str, error: str = "") -> dict:
    try:
        return upsert_sync_status(kb_name, file_name, status, error)
    except Exception as e:
        logger.warning(f"写入 GraphRAG 同步状态失败 {file_name}: {e}")
        return {
            "file_name": file_name,
            "status": status,
            "error": error or str(e),
            "synced_at": "",
        }


def _sync_to_graphrag(knowledge_base_name: str, file_names: List[str]) -> List[dict]:
    """同步文件到 GraphRAG，并把每个文件的结果写入 graphrag_sync。"""
    results: List[dict] = []
    if not file_names:
        return results
    try:
        from rag.connector.graphrag_api.inserter import default_inserter
    except Exception as e:
        logger.warning(f"[WARNING] 导入 GraphRAG inserter 失败：{e}")
        for file_name in file_names:
            results.append(_record_sync(knowledge_base_name, file_name, "failed", str(e)))
        return results

    for file_name in file_names:
        try:
            file_path = get_file_path(knowledge_base_name=knowledge_base_name, doc_name=file_name)
            result = default_inserter.load_file(
                file_path=file_path,
                knowledge_base=knowledge_base_name,
            )
            if result.get("success"):
                logger.info(f"[SUCCESS] GraphRAG同步成功: {file_name}")
                results.append(_record_sync(knowledge_base_name, file_name, "synced"))
            else:
                error = str(result.get("error") or "GraphRAG 同步失败")
                logger.warning(f"[WARNING] GraphRAG同步失败: {error}")
                results.append(_record_sync(knowledge_base_name, file_name, "failed", error))
        except Exception as e:
            logger.warning(f"[WARNING] GraphRAG同步异常: {e}")
            results.append(_record_sync(knowledge_base_name, file_name, "failed", str(e)))
    return results


def _sync_after_index(knowledge_base_name: str, file_names: List[str]) -> List[dict]:
    """索引成功后按配置同步。关闭自动同步或 GraphRAG 未启用时记为 skipped。"""
    if not file_names:
        return []
    if not settings.graphrag.enabled or not settings.graphrag.auto_sync:
        reason = "GraphRAG 未启用" if not settings.graphrag.enabled else "未开启自动同步"
        return [_record_sync(knowledge_base_name, name, "skipped", reason) for name in file_names]
    return _sync_to_graphrag(knowledge_base_name, file_names)


def _task_log(task_id: str, kb_name: str, file_name: str, level: str, message: str) -> None:
    try:
        add_log(task_id, kb_name, file_name, level, message)
    except Exception as e:
        logger.warning(f"写入任务日志失败：{e}")


def _task_stage(
        task_id: str,
        kb_name: str,
        file_name: str,
        stage: str,
        status: str,
        duration_ms: Optional[int] = None,
        error: str = "",
) -> None:
    try:
        add_stage(task_id, kb_name, file_name, stage, status, duration_ms, error)
    except Exception as e:
        logger.warning(f"写入任务阶段失败：{e}")


def _begin_task(kb_name: str, kind: str) -> str:
    try:
        return start_task(kb_name, kind)
    except Exception as e:
        logger.warning(f"创建任务记录失败：{e}")
        return ""


def _end_task(task_id: str, status: str, error: str = "") -> None:
    if not task_id:
        return
    try:
        finish_task(task_id, status, error)
    except Exception as e:
        logger.warning(f"结束任务记录失败：{e}")


def _record_sync_stages(task_id: str, kb_name: str, file_names: List[str]) -> List[dict]:
    """逐个同步并记录 GraphRAG 阶段耗时。"""
    results: List[dict] = []
    for file_name in file_names:
        started = time.perf_counter()
        one = _sync_after_index(kb_name, [file_name])
        duration_ms = int((time.perf_counter() - started) * 1000)
        item = one[0] if one else {"file_name": file_name, "status": "failed", "error": "同步没有返回结果"}
        status = item.get("status") or "failed"
        stage_status = "done" if status == "synced" else status
        _task_stage(task_id, kb_name, file_name, "graphrag", stage_status, duration_ms, item.get("error") or "")
        level = "info" if status in ("synced", "skipped") else "error"
        _task_log(
            task_id,
            kb_name,
            file_name,
            level,
            f"GraphRAG {status}，耗时 {duration_ms} ms" + (f"：{item.get('error')}" if item.get("error") else ""),
        )
        results.append(item)
    return results


def update_docs(
        knowledge_base_name: str,
        file_names: List[str],
        chunk_size: int = CHUNK_SIZE,
        chunk_overlap: int = OVERLAP_SIZE,
        zh_title_enhance: bool = ZH_TITLE_ENHANCE,
) -> Dict[str, str]:
    """对已保存到磁盘的文件执行切分与向量化，返回失败文件及原因。"""
    failed_files: Dict[str, str] = {}

    if not validate_vectorstore_name(knowledge_base_name):
        return {name: "知识库名称不合法" for name in file_names}

    vs = KBServiceFactory.get_service_by_name(knowledge_base_name)
    if vs is None:
        return {name: f"未找到知识库 {knowledge_base_name}" for name in file_names}

    kb_files = []
    for file_name in file_names:
        try:
            kb_files.append(KnowledgeFile(filename=file_name, knowledge_base_name=knowledge_base_name))
        except Exception as e:
            msg = f"加载文档 {file_name} 时出错：{e}"
            logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
            failed_files[file_name] = msg

    if kb_files:
        indexing_chain = IndexingChain(
            vectorstore=vs,
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
            zh_title_enhance=zh_title_enhance,
            multi_vector_param={
                "smaller_chunk_size": settings.text_splitter.smaller_chunk_size,
                "summary": settings.text_splitter.summary,
            },
        )
        chain_failed = indexing_chain.chain(kb_files)
        if isinstance(chain_failed, dict):
            failed_files.update(chain_failed)

    return failed_files


def upload_docs(
        files: List[UploadFile] = File(..., description="上传文件，支持多文件"),
        knowledge_base_name: str = Form(..., description="知识库名称", examples=["samples"]),
        override: bool = Form(True, description="覆盖已有文件"),
        chunk_size: int = Form(CHUNK_SIZE, description="知识库中单段文本最大长度"),
        chunk_overlap: int = Form(OVERLAP_SIZE, description="知识库中相邻文本重合长度"),
        zh_title_enhance: bool = Form(ZH_TITLE_ENHANCE, description="是否开启中文标题加强"),
) -> BaseResponse:
    """上传文件并向量化（失败文件记录在 data.failed_files 中）。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    failed_files: Dict[str, str] = {}
    saved_files: List[str] = []
    task_id = _begin_task(db_name, "upload")
    _task_log(task_id, db_name, "", "info", "开始上传")

    # 1. 保存上传文件到磁盘，仅将保存成功的文件送入后续向量化
    save_started = time.perf_counter()
    for result in _save_files_in_thread(files, knowledge_base_name=db_name, override=override):
        filename = result["file_name"]
        if result["code"] != 200:
            failed_files[filename] = result["msg"]
            _task_stage(task_id, db_name, filename, "uploaded", "failed", None, result["msg"])
            _task_log(task_id, db_name, filename, "error", result["msg"])
        elif filename not in saved_files:
            saved_files.append(filename)
    save_ms = int((time.perf_counter() - save_started) * 1000)
    for filename in saved_files:
        _task_stage(task_id, db_name, filename, "uploaded", "done", save_ms)
        _task_log(task_id, db_name, filename, "info", f"已保存到磁盘，本批保存耗时 {save_ms} ms")

    # 2. 对保存成功的文件进行切分与向量化。解析、切分、向量化在索引链路内一次完成，只记录整段耗时。
    if saved_files:
        index_started = time.perf_counter()
        index_failed = update_docs(
            knowledge_base_name=db_name,
            file_names=saved_files,
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
            zh_title_enhance=zh_title_enhance,
        )
        index_ms = int((time.perf_counter() - index_started) * 1000)
        failed_files.update(index_failed)
        for filename in saved_files:
            if filename in index_failed:
                _task_stage(task_id, db_name, filename, "indexing", "failed", index_ms, index_failed[filename])
                _task_log(task_id, db_name, filename, "error", index_failed[filename])
            else:
                _task_stage(task_id, db_name, filename, "indexing", "done", index_ms)
                _task_log(task_id, db_name, filename, "info", f"索引完成，本批索引耗时 {index_ms} ms；解析、切分、向量化未单独计时")

    # 3. 向量化完成后同步 GraphRAG，并记录逐文件状态。同步失败不影响上传结果。
    succeeded_for_sync = [name for name in saved_files if name not in failed_files]
    _record_sync_stages(task_id, db_name, succeeded_for_sync)

    succeeded_files = [name for name in saved_files if name not in failed_files]
    _end_task(task_id, "failed" if failed_files and not succeeded_files else "done", "部分文件失败" if failed_files else "")
    return BaseResponse(
        code=200,
        msg="文件上传与向量化完成",
        data={
            "failed_files": failed_files,
            "succeeded_files": succeeded_files,
            "task_id": task_id,
        },
    )


def sync_graph(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
        file_names: List[str] = Body(default=[], description="要同步的文件名，空则同步该库全部文件"),
) -> BaseResponse:
    """重试 GraphRAG 同步。结果写入 graphrag_sync，失败不影响向量索引。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")
    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    requested = [str(name) for name in (file_names or []) if str(name).strip()]
    if not requested:
        requested = list_files_from_db(db_name)

    targets: List[str] = []
    for raw_name in requested:
        resolved = _resolve_kb_file(db_name, raw_name)
        if isinstance(resolved, BaseResponse):
            return resolved
        _, safe_name = resolved
        try:
            if not _content_file_exists(db_name, safe_name):
                return BaseResponse(code=404, msg=f"文件不在磁盘上：{safe_name}")
        except ValueError as e:
            return BaseResponse(code=400, msg=str(e))
        if safe_name not in targets:
            targets.append(safe_name)

    task_id = _begin_task(db_name, "sync")
    if not settings.graphrag.enabled:
        results = []
        for name in targets:
            item = _record_sync(db_name, name, "skipped", "GraphRAG 未启用")
            _task_stage(task_id, db_name, name, "graphrag", "skipped", 0, "GraphRAG 未启用")
            _task_log(task_id, db_name, name, "info", "GraphRAG 未启用，已跳过同步")
            results.append(item)
    else:
        results = _record_sync_stages(task_id, db_name, targets)
    failed_sync = [item for item in results if item.get("status") == "failed"]
    _end_task(task_id, "failed" if failed_sync and len(failed_sync) == len(results) else "done")

    data = _graphrag_binding()
    data["knowledge_base_name"] = db_name
    data["files"] = results
    data["task_id"] = task_id
    failed = [item for item in results if item.get("status") == "failed"]
    msg = "GraphRAG 同步完成" if not failed else f"GraphRAG 同步完成，{len(failed)} 个文件失败"
    return BaseResponse(code=200, msg=msg, data=data)


def list_kb_tasks(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
) -> BaseResponse:
    """返回该知识库最近一次任务。没有记录时 data 为 null。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")
    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")
    return BaseResponse(code=200, msg="success", data=latest_task(db_name))


def list_kb_logs(
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["samples"]),
        file_name: str = Body("", description="文件名，空则返回该库日志"),
        limit: int = Body(50, description="最多返回条数，1~200"),
) -> BaseResponse:
    """返回处理日志，以及该文件最近一次各阶段记录。"""
    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")
    if limit < 1 or limit > 200:
        return BaseResponse(code=400, msg="limit 需在 1~200 之间")
    db_name, _, _ = load_kb_from_db(kb_name)
    if db_name is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    safe_name = ""
    if str(file_name or "").strip():
        safe_name = sanitize_upload_filename(file_name)
        if not safe_name:
            return BaseResponse(code=400, msg="文件名不合法")

    return BaseResponse(code=200, msg="success", data={
        "knowledge_base_name": db_name,
        "file_name": safe_name,
        "stages": latest_file_stages(db_name, safe_name) if safe_name else [],
        "logs": list_logs(db_name, safe_name, limit),
    })
