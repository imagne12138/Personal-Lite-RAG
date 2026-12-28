"""评估数据集 HTTP 接口与 Trace 导入。"""
from typing import Any, Dict, List, Optional

from fastapi import Body, Query

from server.chat_trace_store import get_trace as load_chat_trace
from server.eval_dataset_store import (
    append_items,
    create_dataset,
    delete_dataset,
    get_dataset,
    list_datasets,
    replace_items,
    update_dataset_meta,
)
from server.knowledge import normalize_kb_name, validate_vectorstore_name
from server.retrieval_store import get_run as load_retrieval_run
from server.utils import BaseResponse


def _load_trace_payload(trace_id: str) -> Optional[dict]:
    text = str(trace_id or "").strip()
    if not text:
        return None
    if text.startswith("c-"):
        return load_chat_trace(text)
    payload = load_retrieval_run(text)
    if payload is None and not text.startswith("r-"):
        payload = load_chat_trace(text)
    return payload


def extract_trace_item(trace: dict) -> dict:
    """从 Trace 快照构造评估条目（检索命中作为 relevant_chunks 初值，需人工标注）。"""
    source = str(trace.get("source") or "")
    if not source:
        source = "chat" if trace.get("result") is not None or trace.get("docs") else "retrieval"
    query = str(trace.get("query") or "").strip()
    kb = str(trace.get("kb") or trace.get("knowledge_base") or "").strip()
    chunk_ids: List[str] = []
    doc_names: List[str] = []

    if source == "chat":
        for doc in trace.get("docs") or []:
            if not isinstance(doc, dict):
                continue
            cid = str(doc.get("chunk_id") or "").strip()
            if cid and cid not in chunk_ids:
                chunk_ids.append(cid)
            fn = str(doc.get("filename") or "").strip()
            if fn and fn not in doc_names:
                doc_names.append(fn)
        answer = str(trace.get("result") or "").strip()
        tid = str(trace.get("trace_id") or trace.get("run_id") or "")
        note = "来自 Chat Trace " + tid + "；chunk 为检索命中，请按需补充 ground truth 标注"
        return {
            "query": query,
            "kb": kb,
            "ground_truth_answer": answer,
            "relevant_docs": ", ".join(doc_names),
            "relevant_chunks": ", ".join(chunk_ids),
            "note": note,
        }

    final = trace.get("final") if isinstance(trace.get("final"), list) else []
    for row in final:
        if not isinstance(row, dict):
            continue
        cid = str(row.get("chunk_id") or "").strip()
        if cid and cid not in chunk_ids:
            chunk_ids.append(cid)
        meta = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
        fn = str(meta.get("filename") or "").strip()
        if fn and fn not in doc_names:
            doc_names.append(fn)
    tid = str(trace.get("run_id") or trace.get("trace_id") or "")
    note = "来自 Retrieval Trace " + tid + "；chunk 为 final 命中，请按需补充标注"
    return {
        "query": query,
        "kb": kb,
        "ground_truth_answer": "",
        "relevant_docs": ", ".join(doc_names),
        "relevant_chunks": ", ".join(chunk_ids),
        "note": note,
    }


def list_eval_datasets(kb: str = Query("", description="按知识库筛选，空为全部")) -> BaseResponse:
    kb_filter = None
    kb_raw = (kb or "").strip()
    if kb_raw and kb_raw.lower() != "all":
        kb_name = normalize_kb_name(kb_raw)
        if not validate_vectorstore_name(kb_name):
            return BaseResponse(code=400, msg="知识库名称不合法")
        kb_filter = kb_name
    try:
        items = list_datasets(kb_filter)
    except Exception as exc:
        return BaseResponse(code=500, msg=f"读取数据集列表失败：{exc}")
    return BaseResponse(data=items)


def create_eval_dataset(body: dict = Body(...)) -> BaseResponse:
    if not isinstance(body, dict):
        return BaseResponse(code=400, msg="请求体应为 JSON 对象")
    name = str(body.get("name") or "").strip()
    if not name:
        return BaseResponse(code=400, msg="数据集名称不能为空")
    kb = str(body.get("kb") or "").strip()
    if kb:
        kb = normalize_kb_name(kb)
        if not validate_vectorstore_name(kb):
            return BaseResponse(code=400, msg="知识库名称不合法")
    description = str(body.get("description") or "")
    source = str(body.get("source") or "manual")
    items = body.get("items") if isinstance(body.get("items"), list) else []
    try:
        payload = create_dataset(name, kb, description, source, items)
    except ValueError as exc:
        return BaseResponse(code=400, msg=str(exc))
    except Exception as exc:
        return BaseResponse(code=500, msg=f"创建数据集失败：{exc}")
    return BaseResponse(data=payload)


def get_eval_dataset(dataset_id: str) -> BaseResponse:
    text = str(dataset_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="dataset_id 不能为空")
    payload = get_dataset(text)
    if payload is None:
        return BaseResponse(code=404, msg=f"未找到数据集 {text}")
    return BaseResponse(data=payload)


def update_eval_dataset(dataset_id: str, body: dict = Body(...)) -> BaseResponse:
    text = str(dataset_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="dataset_id 不能为空")
    if not isinstance(body, dict):
        return BaseResponse(code=400, msg="请求体应为 JSON 对象")
    name = body.get("name")
    kb = body.get("kb")
    description = body.get("description")
    if kb is not None and str(kb).strip():
        kb_norm = normalize_kb_name(str(kb))
        if not validate_vectorstore_name(kb_norm):
            return BaseResponse(code=400, msg="知识库名称不合法")
        kb = kb_norm
    elif kb is not None:
        kb = ""
    try:
        payload = update_dataset_meta(
            text,
            name=str(name).strip() if name is not None else None,
            kb_name=kb if "kb" in body else None,
            description=str(description) if description is not None else None,
        )
    except Exception as exc:
        return BaseResponse(code=500, msg=f"更新数据集失败：{exc}")
    if payload is None:
        return BaseResponse(code=404, msg=f"未找到数据集 {text}")
    return BaseResponse(data=payload)


def remove_eval_dataset(dataset_id: str) -> BaseResponse:
    text = str(dataset_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="dataset_id 不能为空")
    try:
        ok = delete_dataset(text)
    except Exception as exc:
        return BaseResponse(code=500, msg=f"删除数据集失败：{exc}")
    if not ok:
        return BaseResponse(code=404, msg=f"未找到数据集 {text}")
    return BaseResponse(data={"dataset_id": text, "deleted": True})


def append_eval_dataset_items(dataset_id: str, body: dict = Body(...)) -> BaseResponse:
    text = str(dataset_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="dataset_id 不能为空")
    if not isinstance(body, dict):
        return BaseResponse(code=400, msg="请求体应为 JSON 对象")
    items = body.get("items") if isinstance(body.get("items"), list) else []
    if not items:
        return BaseResponse(code=400, msg="items 不能为空")
    try:
        payload = append_items(text, items)
    except ValueError as exc:
        return BaseResponse(code=400, msg=str(exc))
    except Exception as exc:
        return BaseResponse(code=500, msg=f"追加条目失败：{exc}")
    if payload is None:
        return BaseResponse(code=404, msg=f"未找到数据集 {text}")
    return BaseResponse(data=payload)


def add_eval_item_from_trace(body: dict = Body(...)) -> BaseResponse:
    if not isinstance(body, dict):
        return BaseResponse(code=400, msg="请求体应为 JSON 对象")
    trace_id = str(body.get("trace_id") or "").strip()
    if not trace_id:
        return BaseResponse(code=400, msg="trace_id 不能为空")
    trace = _load_trace_payload(trace_id)
    if trace is None:
        return BaseResponse(code=404, msg=f"未找到 Trace {trace_id}")
    item = extract_trace_item(trace)
    if body.get("query"):
        item["query"] = str(body.get("query")).strip()
    if body.get("kb"):
        kb = normalize_kb_name(str(body.get("kb")))
        if not validate_vectorstore_name(kb):
            return BaseResponse(code=400, msg="知识库名称不合法")
        item["kb"] = kb
    if not item.get("query"):
        return BaseResponse(code=400, msg="Trace 中缺少 query，请在请求体中提供 query")

    dataset_id = str(body.get("dataset_id") or "").strip()
    dataset_name = str(body.get("dataset_name") or "").strip()
    try:
        if dataset_id:
            payload = append_items(dataset_id, [item])
            if payload is None:
                return BaseResponse(code=404, msg=f"未找到数据集 {dataset_id}")
            return BaseResponse(data={"dataset": payload, "item": item, "created_dataset": False})
        name = dataset_name or f"Trace 导入 · {trace_id[:24]}"
        kb = item.get("kb") or ""
        payload = create_dataset(name, kb, f"由 Trace {trace_id} 创建", "trace", [item])
    except ValueError as exc:
        return BaseResponse(code=400, msg=str(exc))
    except Exception as exc:
        return BaseResponse(code=500, msg=f"写入数据集失败：{exc}")
    return BaseResponse(data={"dataset": payload, "item": item, "created_dataset": True})


def replace_eval_dataset_items(dataset_id: str, body: dict = Body(...)) -> BaseResponse:
    text = str(dataset_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="dataset_id 不能为空")
    if not isinstance(body, dict):
        return BaseResponse(code=400, msg="请求体应为 JSON 对象")
    items = body.get("items") if isinstance(body.get("items"), list) else None
    if items is None:
        return BaseResponse(code=400, msg="items 应为数组")
    try:
        payload = replace_items(text, items)
    except ValueError as exc:
        return BaseResponse(code=400, msg=str(exc))
    except Exception as exc:
        return BaseResponse(code=500, msg=f"替换条目失败：{exc}")
    if payload is None:
        return BaseResponse(code=404, msg=f"未找到数据集 {text}")
    return BaseResponse(data=payload)