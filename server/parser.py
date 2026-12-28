"""文档解析器配置。响应里不返回 MinerU token。"""
from fastapi import Body

from rag.module.indexing.loader.mineru_loader import (
    mineru_configured,
    parser_status,
    write_runtime_enabled,
)
from server.utils import BaseResponse


def get_parser_config() -> BaseResponse:
    return BaseResponse(code=200, msg="success", data=parser_status())


def set_mineru_enabled(
        enabled: bool = Body(..., embed=True, description="是否用 MinerU 解析 PDF 与 Word"),
) -> BaseResponse:
    if enabled and not mineru_configured():
        return BaseResponse(code=400, msg="尚未配置 MinerU token，请先写入 conf/config.yaml 并重启后端")
    write_runtime_enabled(bool(enabled))
    return BaseResponse(code=200, msg="success", data=parser_status())
