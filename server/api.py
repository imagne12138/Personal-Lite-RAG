"""FastAPI 应用创建与路由注册。"""
from fastapi import FastAPI
import uvicorn

from server.chat import knowledge_base_chat
from server.knowledge import (
    clear_knowledge_base,
    create_knowledge_base,
    delete_knowledge_base,
    list_files,
    list_kbs,
    upload_docs,
)
from server.trace import trace_rag_pipeline
from server.utils import BaseResponse, ListResponse

VERSION = "v1.0"

TAG_KB = "Knowledge Base Management"
TAG_CHAT = "Chat"
TAG_TRACING = "Tracing"


def create_app(run_mode: str = None) -> FastAPI:
    """创建 FastAPI 应用实例。"""
    app = FastAPI(
        title="RAG API Server",
        version=VERSION,
    )
    mount_app_routes(app, run_mode=run_mode)
    return app


def _register_kb_routes(app: FastAPI) -> None:
    """注册知识库管理相关路由。"""
    app.post(
        "/knowledge_base/list_knowledge_bases",
        tags=[TAG_KB],
        response_model=ListResponse,
        summary="获取知识库列表",
    )(list_kbs)
    app.post(
        "/knowledge_base/list_files",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="获取知识库文件列表",
    )(list_files)
    app.post(
        "/knowledge_base/create_knowledge_base",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="创建知识库",
    )(create_knowledge_base)
    app.post(
        "/knowledge_base/delete_knowledge_base",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="删除知识库",
    )(delete_knowledge_base)
    app.post(
        "/knowledge_base/clear_knowledge_base",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="清空知识库",
    )(clear_knowledge_base)
    app.post(
        "/knowledge_base/upload_docs",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="上传文件到知识库，并/或进行向量化",
    )(upload_docs)


def _register_chat_routes(app: FastAPI) -> None:
    """注册对话相关路由。"""
    app.post(
        "/chat/knowledge_base_chat",
        tags=[TAG_CHAT],
        summary="与知识库对话",
    )(knowledge_base_chat)


def _register_tracing_routes(app: FastAPI) -> None:
    """注册 trace 相关路由。"""
    app.post(
        "/trace/rag_pipeline",
        tags=[TAG_TRACING],
        response_model=BaseResponse,
        summary="追踪RAG管道执行",
    )(trace_rag_pipeline)


def mount_app_routes(app: FastAPI, run_mode: str = None) -> None:
    """挂载全部业务路由。"""
    _register_kb_routes(app)
    _register_chat_routes(app)
    _register_tracing_routes(app)


def run_api(host: str, port: int, **kwargs) -> None:
    """启动 uvicorn 服务（可选 SSL）。"""
    app = create_app()
    ssl_keyfile = kwargs.get("ssl_keyfile")
    ssl_certfile = kwargs.get("ssl_certfile")
    if ssl_keyfile and ssl_certfile:
        uvicorn.run(
            app,
            host=host,
            port=port,
            ssl_keyfile=ssl_keyfile,
            ssl_certfile=ssl_certfile,
        )
    else:
        uvicorn.run(app, host=host, port=port)
