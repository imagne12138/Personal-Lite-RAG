"""Lite-RAG 前端网关（BFF）。

职责：
1. 托管 frontend/web 下的静态资源（JS 前端）
2. 把 /api/* 请求代理到后端 api server（默认 http://127.0.0.1:7861）
3. 统一前端调用契约（CORS 无关、字段适配、错误格式统一）

环境变量：
    RAG_API_BASE_URL       后端 api server 地址，默认 http://127.0.0.1:7861
    RAG_VECTOR_STORE_TYPE  新建知识库使用的向量库类型，默认 milvus
    RAG_ENABLE_TRACE       是否开启 /api/trace 代理，默认 false
    RAG_GATEWAY_HOST       监听地址，默认 127.0.0.1
    RAG_GATEWAY_PORT       监听端口，默认 9003
"""
from __future__ import annotations

import argparse
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

import httpx
import uvicorn
from fastapi import Body, FastAPI, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

GATEWAY_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = GATEWAY_DIR.parent
WEB_DIR = FRONTEND_DIR / "web"

BACKEND_BASE_URL = os.getenv("RAG_API_BASE_URL", "http://127.0.0.1:7861").rstrip("/")
VECTOR_STORE_TYPE = os.getenv("RAG_VECTOR_STORE_TYPE", "milvus")
ENABLE_TRACE = os.getenv("RAG_ENABLE_TRACE", "false").strip().lower() in ("1", "true", "yes", "on")

DEFAULT_TIMEOUT = httpx.Timeout(connect=5.0, read=600.0, write=600.0, pool=10.0)

client: Optional[httpx.AsyncClient] = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global client
    # trust_env=False：本地服务调用不走系统代理
    client = httpx.AsyncClient(trust_env=False, timeout=DEFAULT_TIMEOUT)
    try:
        yield
    finally:
        await client.aclose()
        client = None


app = FastAPI(title="Lite-RAG Frontend Gateway", version="1.0.0", lifespan=lifespan)


def ok(data: Any = None, msg: str = "success") -> dict:
    return {"code": 200, "msg": msg, "data": data}


def fail(status: int, msg: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"code": status, "msg": msg, "data": None})


async def call_backend(method: str, path: str, **kwargs: Any):
    """调用后端接口，返回 (data, error_response)。"""
    try:
        resp = await client.request(method, BACKEND_BASE_URL + path, **kwargs)
    except httpx.TimeoutException:
        return None, fail(504, "后端服务响应超时，请稍后重试")
    except httpx.HTTPError as exc:
        return None, fail(
            502,
            f"无法连接后端服务 {BACKEND_BASE_URL}（{exc.__class__.__name__}），请确认 api server 已启动",
        )
    try:
        data = resp.json()
    except ValueError:
        return None, fail(502, f"后端返回了非 JSON 响应（HTTP {resp.status_code}）")
    if resp.status_code >= 400:
        detail = data.get("detail") if isinstance(data, dict) else None
        if isinstance(detail, list):
            detail = "; ".join(str(item.get("msg", item)) if isinstance(item, dict) else str(item) for item in detail)
        return None, fail(resp.status_code, str(detail or f"后端请求失败（HTTP {resp.status_code}）"))
    return data, None


# ---------------------------------------------------------------------------
# 健康检查
# ---------------------------------------------------------------------------
@app.get("/api/health")
async def health():
    backend_ok = False
    try:
        resp = await client.get(BACKEND_BASE_URL + "/openapi.json", timeout=3.0)
        backend_ok = resp.status_code == 200
    except httpx.HTTPError:
        backend_ok = False
    return ok(
        {
            "backend_ok": backend_ok,
            "backend_url": BACKEND_BASE_URL,
            "trace_enabled": ENABLE_TRACE,
        }
    )


# ---------------------------------------------------------------------------
# 知识库管理（代理到现有后端 API）
# ---------------------------------------------------------------------------
@app.post("/api/kb/list")
async def kb_list():
    data, error = await call_backend("POST", "/knowledge_base/list_knowledge_bases")
    if error:
        return error
    return data


@app.post("/api/kb/create")
async def kb_create(payload: dict = Body(...)):
    name = str(payload.get("knowledge_base_name") or "").strip()
    if not name:
        return fail(400, "知识库名称不能为空")
    data, error = await call_backend(
        "POST",
        "/knowledge_base/create_knowledge_base",
        json={
            "knowledge_base_name": name,
            "vector_store_type": payload.get("vector_store_type") or VECTOR_STORE_TYPE,
        },
    )
    if error:
        return error
    return data


@app.post("/api/kb/clear")
async def kb_clear(payload: dict = Body(...)):
    name = str(payload.get("knowledge_base_name") or "").strip()
    if not name:
        return fail(400, "知识库名称不能为空")
    # 后端 clear_knowledge_base 的 Body 参数是裸字符串
    data, error = await call_backend("POST", "/knowledge_base/clear_knowledge_base", json=name)
    if error:
        return error
    return data


@app.post("/api/kb/delete")
async def kb_delete(payload: dict = Body(...)):
    name = str(payload.get("knowledge_base_name") or "").strip()
    if not name:
        return fail(400, "知识库名称不能为空")
    # 后端 delete_knowledge_base 的 Body 参数是裸字符串
    data, error = await call_backend("POST", "/knowledge_base/delete_knowledge_base", json=name)
    if error:
        return error
    return data


@app.post("/api/kb/upload")
async def kb_upload(request: Request):
    # 原样透传浏览器提交的 multipart/form-data，网关无需解析表单（也不依赖 python-multipart）
    content_type = request.headers.get("content-type", "")
    if not content_type.startswith("multipart/form-data"):
        return fail(400, "请以 multipart/form-data 方式上传文件")
    body = await request.body()
    if not body:
        return fail(400, "请选择要上传的文件")
    data, error = await call_backend(
        "POST",
        "/knowledge_base/upload_docs",
        content=body,
        headers={"content-type": content_type},
    )
    if error:
        return error
    return data


# ---------------------------------------------------------------------------
# 文件列表（代理到后端 /knowledge_base/list_files）
# ---------------------------------------------------------------------------
@app.get("/api/kb/files")
async def kb_files(kb: str = Query(..., min_length=1)):
    # 后端 list_files 的 Body 参数是裸字符串（与 clear/delete 风格一致）
    data, error = await call_backend("POST", "/knowledge_base/list_files", json=kb)
    if error:
        return error
    return data


# ---------------------------------------------------------------------------
# 对话（SSE 流式透传）
# ---------------------------------------------------------------------------
@app.post("/api/chat/stream")
async def chat_stream(payload: dict = Body(...)):
    query = str(payload.get("query") or "").strip()
    kb_name = str(payload.get("knowledge_base_name") or "").strip()
    if not query or not kb_name:
        return fail(400, "query 和 knowledge_base_name 不能为空")

    try:
        topk = int(payload.get("topk", 5))
        score_threshold = float(payload.get("score_threshold", 0.0))
    except (TypeError, ValueError):
        return fail(400, "topk / score_threshold 参数格式错误")

    body = {
        "query": query,
        "knowledge_base_name": kb_name,
        "history": payload.get("history") or [],
        "score_threshold": score_threshold,
        "topk": topk,
        "stream": True,
        "return_docs": bool(payload.get("return_docs", False)),
    }

    request = client.build_request(
        "POST", BACKEND_BASE_URL + "/chat/knowledge_base_chat", json=body, timeout=DEFAULT_TIMEOUT
    )
    try:
        upstream = await client.send(request, stream=True)
    except httpx.HTTPError as exc:
        return fail(
            502,
            f"无法连接后端服务 {BACKEND_BASE_URL}（{exc.__class__.__name__}），请确认 api server 已启动",
        )

    content_type = upstream.headers.get("content-type", "")
    if upstream.status_code != 200 or "text/event-stream" not in content_type:
        raw = await upstream.aread()
        await upstream.aclose()
        code = upstream.status_code if upstream.status_code != 200 else 502
        msg = f"后端响应异常（HTTP {upstream.status_code}）"
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                if data.get("msg"):
                    msg = str(data["msg"])
                    code = int(data.get("code") or code)
                elif data.get("detail"):
                    msg = str(data["detail"])
        except (ValueError, TypeError):
            pass
        if code == 200:
            code = 502
        # 与后端风格保持一致：HTTP 200 + 业务 code，前端统一按 code 判断
        return JSONResponse(status_code=200, content={"code": code, "msg": msg, "data": None})

    async def relay():
        try:
            async for chunk in upstream.aiter_raw():
                if chunk:
                    yield chunk
        except httpx.HTTPError:
            pass
        finally:
            await upstream.aclose()

    return StreamingResponse(
        relay(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------------------
# Trace（默认关闭，避免重复执行检索与生成）
# ---------------------------------------------------------------------------
@app.post("/api/trace")
async def trace(payload: dict = Body(...)):
    if not ENABLE_TRACE:
        return fail(403, "trace 已关闭；如需开启请设置环境变量 RAG_ENABLE_TRACE=true 并重启网关")
    data, error = await call_backend(
        "POST",
        "/trace/rag_pipeline",
        json={
            "query": payload.get("query") or "",
            "knowledge_base_name": payload.get("knowledge_base_name") or "",
            "history": payload.get("history") or [],
        },
    )
    if error:
        return error
    return data


# 静态资源最后挂载，保证 /api/* 路由优先匹配
app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")


def main():
    parser = argparse.ArgumentParser(description="Lite-RAG frontend gateway")
    parser.add_argument("--host", default=os.getenv("RAG_GATEWAY_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("RAG_GATEWAY_PORT", "9003")))
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
