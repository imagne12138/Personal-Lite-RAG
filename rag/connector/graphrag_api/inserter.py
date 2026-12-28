import requests
import os
import time
from typing import Optional, Dict, Any
from rag.common.utils import logger

class GraphRAGInserter:
    """GraphRAG文档插入客户端（增强版）"""

    def __init__(self,
                 base_url: str = "http://127.0.0.1:8001",
                 chunk_size: int = 5000,  # 分块大小（字符数）
                 max_retries: int = 2,
                 chunk_timeout: int = 120):  # 每块超时时间
        self.base_url = base_url
        self.chunk_size = chunk_size
        self.max_retries = max_retries
        self.chunk_timeout = chunk_timeout

    def _request_with_retry(self, endpoint: str, json_data: Dict[str, Any]) -> Dict[str, Any]:
        """带重试机制的HTTP请求"""
        for attempt in range(self.max_retries):
            try:
                resp = requests.post(
                    f"{self.base_url}/{endpoint}",
                    json=json_data,
                    timeout=self.chunk_timeout
                )
                return resp.json()
            except requests.exceptions.Timeout as e:
                if attempt < self.max_retries - 1:
                    wait_time = (attempt + 1) * 10
                    logger.warning(f"[WARNING] GraphRAG请求超时，第{attempt+1}次重试，等待{wait_time}秒... 错误: {e}")
                    time.sleep(wait_time)
                else:
                    logger.error(f"[ERROR] GraphRAG请求超时，已达最大重试次数: {e}")
                    raise
            except requests.exceptions.ConnectionError as e:
                if attempt < self.max_retries - 1:
                    wait_time = (attempt + 1) * 5
                    logger.warning(f"[WARNING] GraphRAG连接失败，第{attempt+1}次重试，等待{wait_time}秒... 错误: {e}")
                    time.sleep(wait_time)
                else:
                    logger.error(f"[ERROR] GraphRAG连接失败，已达最大重试次数: {e}")
                    raise

    def insert_document(self, text: str, knowledge_base: str = "default") -> Dict[str, Any]:
        """插入单个文档（带重试）"""
        try:
            result = self._request_with_retry(
                "insert",
                {"text": text, "knowledge_base": knowledge_base}
            )
            return result
        except Exception as e:
            logger.error(f"[ERROR] GraphRAG插入失败（重试{self.max_retries}次后）: {e}")
            return {"success": False, "error": str(e)}

    def load_file(self, file_path: str, knowledge_base: str = "default") -> Dict[str, Any]:
        """从文件加载文档（兼容旧版本）"""
        try:
            resp = requests.post(
                f"{self.base_url}/load_file",
                json={"file_path": file_path, "knowledge_base": knowledge_base},
                timeout=300
            )
            return resp.json()
        except Exception as e:
            logger.error(f"[ERROR] GraphRAG文件加载失败: {e}")
            return {"success": False, "error": str(e)}

    def load_file_chunked(self, file_path: str, knowledge_base: str = "default") -> Dict[str, Any]:
        """分块加载大文件到GraphRAG"""
        if not os.path.exists(file_path):
            return {"success": False, "error": f"文件不存在: {file_path}"}

        try:
            # 读取文件内容
            with open(file_path, 'r', encoding='utf-8', errors='ignore') as f:
                content = f.read()

            file_size = len(content)
            file_size_mb = file_size / (1024 * 1024)

            logger.info(f"[INFO] 开始分块插入文件: {file_path} ({file_size_mb:.2f}MB, {file_size}字符)")

            # 如果文件较小，使用单次插入
            if file_size <= self.chunk_size:
                logger.info(f"[INFO] 文件较小，使用单次插入")
                return self.insert_document(content, knowledge_base)

            # 分块插入
            chunks = []
            for i in range(0, file_size, self.chunk_size):
                chunk = content[i:i + self.chunk_size]
                chunks.append(chunk)

            total_chunks = len(chunks)
            logger.info(f"[INFO] 文件分割为 {total_chunks} 个块，每块最多 {self.chunk_size} 字符")

            success_count = 0
            failed_count = 0
            failed_errors = []

            for i, chunk in enumerate(chunks):
                chunk_num = i + 1
                try:
                    logger.info(f"[INFO] 插入第 {chunk_num}/{total_chunks} 块 ({len(chunk)}字符)")

                    result = self.insert_document(chunk, knowledge_base)

                    if result.get("success"):
                        success_count += 1
                        logger.info(f"[SUCCESS] 第 {chunk_num} 块插入成功")
                    else:
                        failed_count += 1
                        error_msg = result.get("error", "未知错误")
                        failed_errors.append(f"块{chunk_num}: {error_msg}")
                        logger.warning(f"[WARNING] 第 {chunk_num} 块插入失败: {error_msg}")

                except Exception as e:
                    failed_count += 1
                    failed_errors.append(f"块{chunk_num}: {str(e)}")
                    logger.warning(f"[WARNING] 第 {chunk_num} 块插入异常: {e}")

            # 汇总结果
            if failed_count == 0:
                logger.info(f"[SUCCESS] 文件全部分块插入成功: {success_count}/{total_chunks}")
                return {
                    "success": True,
                    "message": f"文件分块插入成功，共{total_chunks}块",
                    "knowledge_base": knowledge_base,
                    "total_chunks": total_chunks,
                    "success_chunks": success_count,
                    "failed_chunks": failed_count,
                    "file_size": file_size
                }
            else:
                logger.warning(f"[WARNING] 文件分块插入部分失败: 成功{success_count}/{total_chunks}")
                return {
                    "success": False,
                    "error": f"部分块插入失败: {success_count}成功, {failed_count}失败",
                    "knowledge_base": knowledge_base,
                    "total_chunks": total_chunks,
                    "success_chunks": success_count,
                    "failed_chunks": failed_count,
                    "failed_errors": failed_errors[:5],  # 只返回前5个错误
                    "file_size": file_size
                }

        except Exception as e:
            logger.error(f"[ERROR] 文件分块处理失败: {e}")
            return {"success": False, "error": str(e)}

# 默认实例（使用分块和重试）
default_inserter = GraphRAGInserter(
    base_url="http://127.0.0.1:8001",
    chunk_size=5000,  # 5KB 每块
    max_retries=2,
    chunk_timeout=120
)




