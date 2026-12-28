"""MinerU 精准解析。本地 PDF / Word 走批量上传接口，结果取压缩包里的 full.md。"""
import io
import json
import os
import time
import zipfile
from typing import List, Optional

import requests
from langchain_core.documents import Document

from rag.common.configuration import settings
from rag.common.utils import logger
from rag.connector.database.base import KB_ROOT_PATH

RUNTIME_PATH = os.path.join(KB_ROOT_PATH, "parser_runtime.json")
MINERU_EXTENSIONS = {".pdf", ".doc", ".docx"}
MAX_FILE_BYTES = 200 * 1024 * 1024
DONE_STATES = {"done"}
FAIL_STATES = {"failed"}


class MinerUError(RuntimeError):
    pass


def _mineru_settings():
    return getattr(settings, "mineru", None)


def read_runtime_enabled() -> Optional[bool]:
    """读取界面写入的开关。文件不存在时返回 None，表示沿用配置。"""
    if not os.path.isfile(RUNTIME_PATH):
        return None
    try:
        with open(RUNTIME_PATH, "r", encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, ValueError):
        return None
    if isinstance(payload, dict) and "enabled" in payload:
        return bool(payload.get("enabled"))
    return None


def write_runtime_enabled(enabled: bool) -> None:
    os.makedirs(os.path.dirname(RUNTIME_PATH), exist_ok=True)
    with open(RUNTIME_PATH, "w", encoding="utf-8") as handle:
        json.dump({"enabled": bool(enabled)}, handle)


def mineru_configured() -> bool:
    cfg = _mineru_settings()
    token = (getattr(cfg, "token", "") or "").strip() if cfg is not None else ""
    return bool(token)


def mineru_enabled() -> bool:
    runtime = read_runtime_enabled()
    if runtime is not None:
        return runtime
    cfg = _mineru_settings()
    return bool(getattr(cfg, "enabled", False)) if cfg is not None else False


def mineru_enabled_for(ext: str) -> bool:
    return mineru_enabled() and (ext or "").lower() in MINERU_EXTENSIONS


def parser_status() -> dict:
    cfg = _mineru_settings()
    return {
        "mineru_enabled": mineru_enabled(),
        "mineru_configured": mineru_configured(),
        "model_version": getattr(cfg, "model_version", "vlm") if cfg is not None else "vlm",
        "language": getattr(cfg, "language", "ch") if cfg is not None else "ch",
        "extensions": sorted(MINERU_EXTENSIONS),
        "fallback_pdf": "CustomizedOcrPdfLoader",
        "fallback_word": "CustomizedOcrDocLoader",
    }


def _headers(token: str) -> dict:
    return {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
    }


def _check_api(payload: dict, action: str) -> dict:
    if not isinstance(payload, dict) or payload.get("code") != 0:
        message = ""
        if isinstance(payload, dict):
            message = str(payload.get("msg") or payload.get("message") or "")
        raise MinerUError(f"{action}失败：{message or 'MinerU 返回异常'}")
    data = payload.get("data")
    if not isinstance(data, dict):
        raise MinerUError(f"{action}失败：响应缺少 data")
    return data


def _markdown_from_zip(content: bytes) -> str:
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise MinerUError("MinerU 结果不是有效的压缩包") from exc
    names = archive.namelist()
    preferred = [name for name in names if name.replace("\\", "/").endswith("full.md")]
    markdown_names = preferred or [name for name in names if name.lower().endswith(".md")]
    if not markdown_names:
        raise MinerUError("MinerU 压缩包中没有 Markdown 结果")
    text = archive.read(markdown_names[0]).decode("utf-8", errors="replace").strip()
    if not text:
        raise MinerUError("MinerU 解析结果为空")
    return text


def extract_markdown(file_path: str) -> str:
    """上传本地文件到 MinerU，轮询完成后返回 Markdown 正文。"""
    cfg = _mineru_settings()
    token = (getattr(cfg, "token", "") or "").strip() if cfg is not None else ""
    if not token:
        raise MinerUError("未配置 MinerU token，请在 conf/config.yaml 的 mineru.token 填写后重启后端")
    if not os.path.isfile(file_path):
        raise MinerUError(f"文件不存在：{file_path}")
    size = os.path.getsize(file_path)
    if size <= 0:
        raise MinerUError("空文件不能提交 MinerU 解析")
    if size > MAX_FILE_BYTES:
        raise MinerUError("文件超过 MinerU 精准解析的 200MB 限制")

    base_url = (getattr(cfg, "base_url", "") or "https://mineru.net").rstrip("/")
    model_version = getattr(cfg, "model_version", "vlm") or "vlm"
    language = getattr(cfg, "language", "ch") or "ch"
    timeout = int(getattr(cfg, "timeout", 600) or 600)
    interval = float(getattr(cfg, "poll_interval", 3) or 3)
    file_name = os.path.basename(file_path)

    apply_body = {
        "files": [{
            "name": file_name,
            "is_ocr": bool(getattr(cfg, "is_ocr", False)),
            "data_id": "literag",
        }],
        "model_version": model_version,
        "language": language,
        "enable_table": bool(getattr(cfg, "enable_table", True)),
        "enable_formula": bool(getattr(cfg, "enable_formula", True)),
    }
    apply_resp = requests.post(
        f"{base_url}/api/v4/file-urls/batch",
        headers=_headers(token),
        json=apply_body,
        timeout=60,
    )
    apply_resp.raise_for_status()
    applied = _check_api(apply_resp.json(), "申请上传链接")
    batch_id = applied.get("batch_id")
    urls = applied.get("file_urls") or []
    if not batch_id or not urls:
        raise MinerUError("MinerU 没有返回上传链接")

    with open(file_path, "rb") as handle:
        # 文档要求上传时不要设置 Content-Type
        uploaded = requests.put(urls[0], data=handle, timeout=300)
    if uploaded.status_code not in (200, 201):
        raise MinerUError(f"上传到 MinerU 失败，HTTP {uploaded.status_code}")

    deadline = time.time() + timeout
    zip_url = ""
    while time.time() < deadline:
        poll = requests.get(
            f"{base_url}/api/v4/extract-results/batch/{batch_id}",
            headers=_headers(token),
            timeout=60,
        )
        poll.raise_for_status()
        data = _check_api(poll.json(), "查询解析结果")
        results = data.get("extract_result") or []
        item = results[0] if results else {}
        state = item.get("state") or ""
        if state in DONE_STATES:
            zip_url = item.get("full_zip_url") or ""
            break
        if state in FAIL_STATES:
            raise MinerUError(item.get("err_msg") or "MinerU 解析失败")
        time.sleep(interval)
    if not zip_url:
        raise MinerUError(f"MinerU 解析超时（{timeout} 秒）")

    zip_resp = requests.get(zip_url, timeout=120)
    zip_resp.raise_for_status()
    markdown = _markdown_from_zip(zip_resp.content)
    logger.info(f"MinerU 解析完成：{file_name}")
    return markdown


class MinerULoader:
    """与现有 Loader 相同：构造时接收路径，load() 返回 Document 列表。"""

    def __init__(self, file_path: str):
        self.file_path = file_path

    def load(self) -> List[Document]:
        text = extract_markdown(self.file_path)
        return [Document(page_content=text, metadata={"source": self.file_path, "parser": "mineru"})]
