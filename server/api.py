"""FastAPI 应用创建与路由注册。"""
from fastapi import FastAPI
import uvicorn

from server.chat import get_chat_config, knowledge_base_chat
from server.knowledge import (
    clear_knowledge_base,
    create_knowledge_base,
    delete_knowledge_base,
    delete_knowledge_file,
    get_graphrag_sync,
    get_kb_detail,
    list_chunks,
    list_files,
    list_kb_logs,
    list_kb_tasks,
    list_kbs,
    reindex_knowledge_file,
    sync_graph,
    upload_docs,
)
from server.parser import get_parser_config, set_mineru_enabled
from server.eval import (
    create_eval_run,
    delete_eval_run_handler,
    get_eval_config,
    get_eval_run_handler,
    list_eval_runs_handler,
)
from server.eval_datasets import (
    add_eval_item_from_trace,
    append_eval_dataset_items,
    create_eval_dataset,
    get_eval_dataset,
    list_eval_datasets,
    remove_eval_dataset,
    replace_eval_dataset_items,
    update_eval_dataset,
)
from server.retrieval import get_retrieval_config, get_retrieval_run, list_retrieval_runs, run_retrieval
from server.trace import trace_rag_pipeline
from server.traces import get_trace, list_traces, trace_errors, trace_logs, trace_metrics
from server.utils import BaseResponse, ListResponse

VERSION = "v1.0"

TAG_KB = "Knowledge Base Management"
TAG_CHAT = "Chat"
TAG_RETRIEVAL = "Retrieval"
TAG_EVAL = "Evaluation"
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
        "/knowledge_base/get_knowledge_base_detail",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="获取知识库详情",
    )(get_kb_detail)
    app.post(
        "/knowledge_base/list_chunks",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="分页查询知识库文本块",
    )(list_chunks)
    app.post(
        "/knowledge_base/delete_file",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="删除知识库中的单个文件",
    )(delete_knowledge_file)
    app.post(
        "/knowledge_base/reindex_file",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="重新索引单个文件",
    )(reindex_knowledge_file)
    app.post(
        "/knowledge_base/get_graphrag_sync",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="获取逐文件 GraphRAG 同步状态",
    )(get_graphrag_sync)
    app.post(
        "/knowledge_base/sync_graph",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="重试 GraphRAG 同步",
    )(sync_graph)
    app.post(
        "/knowledge_base/list_kb_tasks",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="获取知识库最近一次任务",
    )(list_kb_tasks)
    app.post(
        "/knowledge_base/list_kb_logs",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="获取知识库处理日志与阶段记录",
    )(list_kb_logs)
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


def _register_parser_routes(app: FastAPI) -> None:
    app.get(
        "/parser/config",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="获取文档解析器配置",
    )(get_parser_config)
    app.post(
        "/parser/mineru",
        tags=[TAG_KB],
        response_model=BaseResponse,
        summary="开关 MinerU 解析",
    )(set_mineru_enabled)


def _register_chat_routes(app: FastAPI) -> None:
    """注册对话相关路由。"""
    app.get(
        "/chat/config",
        tags=[TAG_CHAT],
        response_model=BaseResponse,
        summary="获取对话只读配置（Prompt 模板与模型标签）",
    )(get_chat_config)
    app.post(
        "/chat/knowledge_base_chat",
        tags=[TAG_CHAT],
        summary="与知识库对话",
    )(knowledge_base_chat)


def _register_retrieval_routes(app: FastAPI) -> None:
    """注册检索相关路由。"""
    app.get(
        "/retrieval/config",
        tags=[TAG_RETRIEVAL],
        response_model=BaseResponse,
        summary="获取检索实验配置",
    )(get_retrieval_config)
    app.post(
        "/retrieval/run",
        tags=[TAG_RETRIEVAL],
        response_model=BaseResponse,
        summary="执行一次分路检索",
    )(run_retrieval)
    app.get(
        "/retrieval/runs",
        tags=[TAG_RETRIEVAL],
        response_model=BaseResponse,
        summary="列举知识库最近 Run 摘要",
    )(list_retrieval_runs)
    app.get(
        "/retrieval/runs/{run_id}",
        tags=[TAG_RETRIEVAL],
        response_model=BaseResponse,
        summary="回放一次 Run 完整 JSON",
    )(get_retrieval_run)


def _register_eval_routes(app: FastAPI) -> None:
    """注册评估实验相关路由。"""
    app.post(
        "/eval/datasets/items/from-trace",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="从 Trace 导入评估条目",
    )(add_eval_item_from_trace)
    app.get(
        "/eval/datasets",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="列举评估数据集摘要",
    )(list_eval_datasets)
    app.post(
        "/eval/datasets",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="创建评估数据集",
    )(create_eval_dataset)
    app.get(
        "/eval/datasets/{dataset_id}",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="获取评估数据集（含条目）",
    )(get_eval_dataset)
    app.put(
        "/eval/datasets/{dataset_id}",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="更新评估数据集元数据",
    )(update_eval_dataset)
    app.delete(
        "/eval/datasets/{dataset_id}",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="删除评估数据集",
    )(remove_eval_dataset)
    app.post(
        "/eval/datasets/{dataset_id}/items",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="批量追加评估条目",
    )(append_eval_dataset_items)
    app.put(
        "/eval/datasets/{dataset_id}/items",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="全量替换评估条目",
    )(replace_eval_dataset_items)
    app.get(
        "/eval/config",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="评估运行只读配置（指标、切分与 Judge）",
    )(get_eval_config)
    app.get(
        "/eval/runs",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="列举评估实验（含指标与逐 query 明细）",
    )(list_eval_runs_handler)
    app.get(
        "/eval/runs/{run_id}",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="回放单次评估实验",
    )(get_eval_run_handler)
    app.post(
        "/eval/runs",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="在数据集上运行评估实验",
    )(create_eval_run)
    app.delete(
        "/eval/runs/{run_id}",
        tags=[TAG_EVAL],
        response_model=BaseResponse,
        summary="删除评估实验记录",
    )(delete_eval_run_handler)


def _register_tracing_routes(app: FastAPI) -> None:
    """注册 trace 相关路由。"""
    app.get(
        "/traces",
        tags=[TAG_TRACING],
        response_model=BaseResponse,
        summary="列举 Trace 摘要（Retrieval + Chat）",
    )(list_traces)
    app.get(
        "/traces/metrics",
        tags=[TAG_TRACING],
        response_model=BaseResponse,
        summary="Trace 延迟与 Token 聚合指标",
    )(trace_metrics)
    app.get(
        "/traces/logs",
        tags=[TAG_TRACING],
        response_model=BaseResponse,
        summary="检索路线日志（按 Run 展开）",
    )(trace_logs)
    app.get(
        "/traces/errors",
        tags=[TAG_TRACING],
        response_model=BaseResponse,
        summary="错误与零召回聚合",
    )(trace_errors)
    app.get(
        "/traces/{trace_id}",
        tags=[TAG_TRACING],
        response_model=BaseResponse,
        summary="回放 Trace 详情",
    )(get_trace)
    app.post(
        "/trace/rag_pipeline",
        tags=[TAG_TRACING],
        response_model=BaseResponse,
        summary="追踪RAG管道执行",
    )(trace_rag_pipeline)


def mount_app_routes(app: FastAPI, run_mode: str = None) -> None:
    """挂载全部业务路由。"""
    _register_kb_routes(app)
    _register_parser_routes(app)
    _register_chat_routes(app)
    _register_retrieval_routes(app)
    _register_eval_routes(app)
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
