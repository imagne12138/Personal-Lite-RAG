import requests
from typing import List, Optional

from rag.common.configuration import settings
from rag.common.utils import logger
from langchain_core.documents import Document
from langchain_core.prompts import BasePromptTemplate
from langchain_core.prompts.prompt import PromptTemplate


CONTEXT_TEMPLATE = """下面是根据您的问题，在graphrag新建图数据库中查询得到的相关信息：

问题: {question}
查询结果: {context}"""

CONTEXT_PROMPT = PromptTemplate(
    template=CONTEXT_TEMPLATE, input_variables=["question", "context"]
)


class GraphragRetriever:

    def __init__(self,
                 url: str = None,
                 knowledge_base: str = None,
                 context_prompt: BasePromptTemplate = CONTEXT_PROMPT):
        self.url = url or f"{settings.graphrag.base_url}/invoke"
        self.knowledge_base = knowledge_base or settings.graphrag.default_knowledge_base
        self.context_prompt = context_prompt
        logger.info(f"初始化GraphRAG检索器，URL: {self.url}, 知识库: {self.knowledge_base}")

    def invoke(self, query: str) -> List[Document]:
        logger.info(f"调用GraphRAG查询: '{query}', 知识库: {self.knowledge_base}")
        try:
            # 发送请求并检查HTTP状态码
            request_data = {
                "query": query,
                "knowledge_base": self.knowledge_base,
                "top_k": 5
            }
            logger.info(f"发送GraphRAG请求: {self.url}, 数据: {request_data}")
            resp = requests.post(
                self.url,
                json=request_data,
                timeout=60
            )

            # 记录HTTP状态码和响应内容用于调试
            logger.info(f"GraphRAG HTTP状态码: {resp.status_code}")

            if resp.status_code != 200:
                logger.warning(f"GraphRAG服务返回非200状态码: {resp.status_code}, 响应: {resp.text[:200]}")
                return []

            # 解析JSON响应
            try:
                response_data = resp.json()
            except requests.exceptions.JSONDecodeError as e:
                logger.error(f"GraphRAG返回非JSON响应: {e}, 原始响应: {resp.text[:200]}")
                return []

            logger.info(f"GraphRAG响应数据: {response_data}")

            # 检查响应结构
            if not isinstance(response_data, dict):
                logger.error(f"GraphRAG响应不是字典: {type(response_data)}")
                return []

            # 检查success字段
            if not response_data.get("success", False):
                logger.warning(f"GraphRAG返回success=False: {response_data}")
                return []
            else:
                logger.info(f"GraphRAG返回success=True")

            # 获取data字段
            graph_result = response_data.get("data")
            # 检查data是否为None或空值（空列表、空字符串等）
            if graph_result is None or (isinstance(graph_result, (list, dict, str)) and not graph_result):
                logger.info(f"GraphRAG返回空结果，data字段为: {graph_result}")
                return []

            # 格式化为Document
            content = self.context_prompt.format(
                question=query,
                context=str(graph_result)
            )

            logger.info(f"GraphRAG生成内容长度: {len(content)}")
            logger.info(f"GraphRAG检索成功，返回1个文档")
            return [Document(page_content=content)]

        except Exception as e:
            msg = f"使用graphrag失败: {e}"
            logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
            return []


