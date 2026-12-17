"""知识库流式对话接口。"""
import json
from typing import List, Optional, Tuple

from fastapi import Body
from sse_starlette.sse import EventSourceResponse
from starlette.concurrency import run_in_threadpool

from rag.chains.generate import GenerateChain
from rag.chains.retrieval import RetrievalChain
from rag.common.utils import logger
from rag.connector.base import llm
from rag.connector.graphrag_api.fastapi_graphrag import GraphragRetriever
from rag.connector.knowledge_graph.nebula_graph import NebulaKnowledgeGraph
from rag.module.base import reranker

from server.knowledge import get_kb_vectorstore, normalize_kb_name, validate_vectorstore_name
from server.utils import BaseResponse

MIN_TOPK, MAX_TOPK = 1, 50
_STREAM_END = object()


def _validate_history(history) -> Tuple[Optional[List[Tuple[str, str]]], Optional[str]]:
    """校验对话历史格式：仅允许 user / assistant 角色，内容为字符串。"""
    if history is None:
        return [], None
    if not isinstance(history, (list, tuple)):
        return None, "history 格式错误，应为 [[role, content], ...]"
    cleaned: List[Tuple[str, str]] = []
    for index, item in enumerate(history):
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            return None, f"history 第 {index + 1} 项格式错误，应为 [role, content]"
        role, content = item
        if role not in ("user", "assistant"):
            return None, f"history 第 {index + 1} 项角色非法：仅支持 user / assistant"
        if not isinstance(content, str):
            return None, f"history 第 {index + 1} 项内容必须为字符串"
        cleaned.append((role, content))
    return cleaned, None


def _retrieve_documents(
        vector_store,
        query: str,
        topk: int,
        score_threshold: float,
) -> list:
    """执行检索链路（同步、阻塞操作，由调用方放入线程池执行）。"""
    retrievers = [
        NebulaKnowledgeGraph(llm=llm),
        GraphragRetriever(),
    ]
    retrieval_chain = RetrievalChain(
        vectorstore=vector_store,
        reranker=reranker,
        score_threshold=score_threshold,
        retrievers=retrievers,
        top_k=topk,
    )
    return [doc["document"] for doc in retrieval_chain.chain(query=query)]


def _next_chunk(generator):
    """从同步生成器中取下一段文本；结束返回哨兵。"""
    return next(generator, _STREAM_END)


async def knowledge_base_chat(
        query: str = Body(..., description="用户输入", examples=["你好"]),
        knowledge_base_name: str = Body(..., description="知识库名称", examples=["rag"]),
        history: List[Tuple[str, str]] = Body(
            default=[],
            description="历史对话",
            examples=[[("user", "我们来玩成语接龙，我先来，生龙活虎"),
                       ("assistant", "虎头虎脑")]],
        ),
        score_threshold: float = Body(0.0, description="相似度阈值"),
        topk: int = Body(5, description="检索召回的相似度文档数量"),
        stream: bool = Body(True, description="流式输出"),
        return_docs: bool = Body(False, description="返回检索结果"),
):
    """与知识库对话，以 SSE 流式返回累计文本：data: {"result": "...", "docs": [...]}。"""
    query = (query or "").strip()
    if not query:
        return BaseResponse(code=400, msg="问题不能为空")

    kb_name = normalize_kb_name(knowledge_base_name)
    if not validate_vectorstore_name(kb_name):
        return BaseResponse(code=400, msg="知识库名称不合法")

    if not (MIN_TOPK <= topk <= MAX_TOPK):
        return BaseResponse(code=400, msg=f"topk 取值范围为 {MIN_TOPK}~{MAX_TOPK}")
    if not (0.0 <= score_threshold <= 1.0):
        return BaseResponse(code=400, msg="score_threshold 取值范围为 0~1")

    cleaned_history, history_error = _validate_history(history)
    if history_error:
        return BaseResponse(code=400, msg=history_error)

    # 获取向量库（缓存实例）
    try:
        vector_store = get_kb_vectorstore(kb_name)
    except Exception as e:
        logger.error(f'{e.__class__.__name__}: 加载知识库 {kb_name} 失败: {e}', exc_info=e)
        return BaseResponse(code=500, msg=f"加载知识库失败：{e}")
    if vector_store is None:
        return BaseResponse(code=404, msg=f"未找到知识库 {kb_name}")

    # 检索链路为同步阻塞调用，放入线程池避免阻塞事件循环
    try:
        docs = await run_in_threadpool(
            _retrieve_documents, vector_store, query, topk, score_threshold
        )
    except Exception as e:
        logger.error(f'{e.__class__.__name__}: 检索失败: {e}', exc_info=e)
        return BaseResponse(code=500, msg=f"检索失败：{e}")

    # 组装返回结果（可选的检索文档）
    generate_chain = GenerateChain(llm=llm, stream=stream)
    results = {}
    if return_docs:
        results["docs"] = [
            {
                "filename": d.metadata.get("filename"),
                "context": d.page_content,
                "similarity_score": getattr(d, "score", None),
            }
            for d in docs
        ]

    res_generator = generate_chain.chain(query=query, docs=docs, history=cleaned_history)

    async def iterator():
        try:
            while True:
                ans = await run_in_threadpool(_next_chunk, res_generator)
                if ans is _STREAM_END:
                    break
                results["result"] = ans
                yield json.dumps(results, ensure_ascii=False)
        except Exception as e:
            logger.error(f'{e.__class__.__name__}: 生成回答失败: {e}', exc_info=e)
            partial = results.get("result") or ""
            results["result"] = f"{partial}\n\n⚠️ 生成过程中出现错误：{e}"
            yield json.dumps(results, ensure_ascii=False)

    return EventSourceResponse(iterator())
