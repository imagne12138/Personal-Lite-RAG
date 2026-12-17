"""知识库管理相关接口与业务逻辑。

包含知识库的创建、删除、清空、文件上传/向量化，以及向量库实例的缓存管理。
注意：本模块只做服务层的校验与编排，核心 RAG 流程仍在 rag 包内。
"""
import os
import re
import shutil
import threading
import urllib.parse
from typing import Dict, List, Optional

from fastapi import Body, File, Form, UploadFile

from rag.chains.indexing import IndexingChain
from rag.common.configuration import settings
from rag.common.utils import logger, run_in_thread_pool
from rag.connector.database.base import KB_ROOT_PATH
from rag.connector.database.repository.knowledge_base_repository import (
    add_kb_to_db,
    delete_kb_from_db,
    list_kbs_from_db,
    load_kb_from_db,
)
from rag.connector.database.repository.knowledge_file_repository import (
    delete_files_from_db,
    get_file_detail,
    list_files_from_db,
)
from rag.connector.database.utils import (
    KnowledgeFile,
    get_doc_path,
    get_file_path,
    get_kb_path,
)
from rag.connector.utils import get_vectorstore
from rag.connector.vectorstore.base import VectorStoreBase
from rag.connector.base import embedding_model

from server.utils import BaseResponse, ListResponse

# 知识库名称：字母/数字开头，仅允许字母、数字、下划线、连字符、点，长度 1~50
KB_NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$")

CHUNK_SIZE = settings.text_splitter.chunk_size
OVERLAP_SIZE = settings.text_splitter.chunk_overlap
ZH_TITLE_ENHANCE = False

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
        create_time = detail.get("create_time")
        if hasattr(create_time, "strftime"):
            create_time = create_time.strftime("%Y-%m-%d %H:%M:%S")
        elif create_time is not None:
            create_time = str(create_time)
        files.append({
            "file_name": detail.get("file_name", file_name),
            "file_ext": detail.get("file_ext", ""),
            "file_size": detail.get("file_size"),
            "docs_count": detail.get("docs_count"),
            "create_time": create_time,
        })
    return BaseResponse(code=200, msg="success", data=files)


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


def _sync_to_graphrag(knowledge_base_name: str, file_names: List[str]) -> None:
    """向量化完成后同步文件到 GraphRAG（失败只记录警告，不影响上传结果）。"""
    if not file_names:
        return
    try:
        from rag.connector.graphrag_api.inserter import default_inserter
    except Exception as e:
        logger.warning(f"[WARNING] 导入 GraphRAG inserter 失败：{e}")
        return

    for file_name in file_names:
        try:
            file_path = get_file_path(knowledge_base_name=knowledge_base_name, doc_name=file_name)
            result = default_inserter.load_file(
                file_path=file_path,
                knowledge_base=knowledge_base_name,
            )
            if result.get("success"):
                logger.info(f"[SUCCESS] GraphRAG同步成功: {file_name}")
            else:
                logger.warning(f"[WARNING] GraphRAG同步失败: {result.get('error')}")
        except Exception as e:
            logger.warning(f"[WARNING] GraphRAG同步异常: {e}")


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

    # 1. 保存上传文件到磁盘，仅将保存成功的文件送入后续向量化
    for result in _save_files_in_thread(files, knowledge_base_name=db_name, override=override):
        filename = result["file_name"]
        if result["code"] != 200:
            failed_files[filename] = result["msg"]
        elif filename not in saved_files:
            saved_files.append(filename)

    # 2. 对保存成功的文件进行切分与向量化
    if saved_files:
        index_failed = update_docs(
            knowledge_base_name=db_name,
            file_names=saved_files,
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
            zh_title_enhance=zh_title_enhance,
        )
        failed_files.update(index_failed)

    # 3. 向量化完成后，按配置同步到 GraphRAG（仅同步未被判定失败的文件）
    if settings.graphrag.auto_sync:
        succeeded = [name for name in saved_files if name not in failed_files]
        _sync_to_graphrag(db_name, succeeded)

    succeeded_files = [name for name in saved_files if name not in failed_files]
    return BaseResponse(
        code=200,
        msg="文件上传与向量化完成",
        data={"failed_files": failed_files, "succeeded_files": succeeded_files},
    )
