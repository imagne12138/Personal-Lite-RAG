"""Evaluation 实验配置、运行器与查询。"""
import threading
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from fastapi import Body, Query
from starlette.concurrency import run_in_threadpool

from rag.chains.generate import GenerateChain
from rag.common.configuration import settings
from rag.connector.base import llm

from server.chat import _run_retrieval, _serialize_chat_docs
from server.eval_judge import judge_answer, judge_prompt_version
from server.eval_metrics import (
    compute_retrieval_metrics,
    effective_k,
    relevant_set_from_item,
    summarize_query_metrics,
)
from server.eval_store import (
    delete_run as delete_eval_run,
    get_run as load_eval_run,
    list_runs as list_eval_runs,
    save_run as persist_eval_run,
)
from server.knowledge import get_kb_vectorstore, normalize_kb_name, validate_vectorstore_name
from server.retrieval import (
    DEFAULT_RRF_K,
    MIN_TOPK,
    MAX_TOPK,
    ROUTE_ORDER,
    STRATEGIES,
    _execute_run,
    _model_label,
    _select_routes,
    _validate_weights,
)
from server.utils import BaseResponse

_MAX_ITEMS_PER_RUN = 20
_run_lock = threading.Lock()
_run_seq = 0

RETRIEVAL_METRIC_KEYS = ("recall_at_k", "precision_at_k", "mrr", "ndcg")
JUDGE_METRIC_KEYS = ("faithfulness", "answer_relevance")
ALL_METRIC_KEYS = RETRIEVAL_METRIC_KEYS + JUDGE_METRIC_KEYS


def _next_eval_run_id() -> str:
    global _run_seq
    with _run_lock:
        _run_seq = (_run_seq + 1) % 100
        seq = _run_seq
    now = datetime.now()
    return now.strftime("eval-%Y%m%d-%H%M%S-") + f"{seq:02d}"


def _indexing_snapshot() -> dict:
    splitter = settings.text_splitter
    return {
        "chunk_size": splitter.chunk_size,
        "chunk_overlap": splitter.chunk_overlap,
        "embedding": _model_label(settings.embeddings.model_name_or_path),
    }


def _generation_snapshot() -> dict:
    return {
        "prompt_version": "rag_template@v1",
        "judge_model": _model_label(settings.llm.model_name),
        "judge_prompt_version": judge_prompt_version(),
    }


def get_eval_config() -> BaseResponse:
    splitter = settings.text_splitter
    data = {
        "defaults": {
            "pipeline": "retrieval_only",
            "metrics": list(RETRIEVAL_METRIC_KEYS),
            "top_k": 5,
            "strategy": "auto",
            "score_threshold": 0.0,
            "rerank": True,
            "rerank_top_n": 5,
        },
        "indexing": {
            "chunk_size": splitter.chunk_size,
            "chunk_overlap": splitter.chunk_overlap,
            "embedding": _model_label(settings.embeddings.model_name_or_path),
            "note": "修改切分需对知识库重新索引后实验结果才可比",
        },
        "generation": {
            "prompt_version": "rag_template@v1",
            "judge_available": True,
            "judge_model": _model_label(settings.llm.model_name),
        },
        "pipelines": [
            {
                "id": "retrieval_only",
                "label": "仅检索指标",
                "metrics": list(RETRIEVAL_METRIC_KEYS),
            },
            {
                "id": "rag_full",
                "label": "检索 + 生成 + Judge",
                "metrics": list(ALL_METRIC_KEYS),
            },
        ],
        "limits": {"max_items_per_run": _MAX_ITEMS_PER_RUN},
    }
    return BaseResponse(data=data)


def list_eval_runs_handler(
        kb: str = Query("", description="按知识库筛选"),
        dataset_id: str = Query("", description="按数据集 id 筛选"),
        limit: int = Query(50, description="1–100"),
        include_details: int = Query(1, description="1 返回 details，0 仅摘要"),
) -> BaseResponse:
    cap = int(limit or 50)
    if not (1 <= cap <= 100):
        return BaseResponse(code=400, msg="limit 取值范围为 1~100")
    kb_filter = None
    kb_raw = (kb or "").strip()
    if kb_raw and kb_raw.lower() != "all":
        kb_name = normalize_kb_name(kb_raw)
        if not validate_vectorstore_name(kb_name):
            return BaseResponse(code=400, msg="知识库名称不合法")
        kb_filter = kb_name
    ds_filter = (dataset_id or "").strip() or None
    try:
        items = list_eval_runs(
            kb_filter,
            ds_filter,
            cap,
            include_details=int(include_details or 0) != 0,
        )
    except Exception as exc:
        return BaseResponse(code=500, msg=f"读取评估实验失败：{exc}")
    return BaseResponse(data=items)


def get_eval_run_handler(run_id: str) -> BaseResponse:
    text = str(run_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="run_id 不能为空")
    payload = load_eval_run(text)
    if payload is None:
        return BaseResponse(code=404, msg=f"未找到评估实验 {text}")
    return BaseResponse(data=payload)


def delete_eval_run_handler(run_id: str) -> BaseResponse:
    text = str(run_id or "").strip()
    if not text:
        return BaseResponse(code=400, msg="run_id 不能为空")
    try:
        ok = delete_eval_run(text)
    except Exception as exc:
        return BaseResponse(code=500, msg=f"删除评估实验失败：{exc}")
    if not ok:
        return BaseResponse(code=404, msg=f"未找到评估实验 {text}")
    return BaseResponse(data={"run_id": text, "deleted": True})


def _parse_retrieval_cfg(raw: Optional[dict], kb_name: str) -> Tuple[Optional[dict], Optional[str]]:
    cfg = dict(raw or {})
    strategy = str(cfg.get("strategy") or "auto")
    if strategy not in STRATEGIES:
        return None, "不支持的检索策略：" + strategy
    top_k = int(cfg.get("top_k") if cfg.get("top_k") is not None else 5)
    score_threshold = float(cfg.get("score_threshold") if cfg.get("score_threshold") is not None else 0.0)
    rerank = bool(cfg.get("rerank", True))
    rerank_top_n = int(cfg.get("rerank_top_n") if cfg.get("rerank_top_n") is not None else 5)
    rrf_k = int(cfg.get("rrf_k") if cfg.get("rrf_k") is not None else DEFAULT_RRF_K)
    multi_query = bool(cfg.get("multi_query", True))
    route_query_by_file = bool(cfg.get("route_query_by_file", False))
    debug = bool(cfg.get("debug", False))
    probe_routes = bool(cfg.get("probe_routes", False))
    routes = cfg.get("routes")
    if routes is not None and not isinstance(routes, list):
        return None, "routes 应为字符串数组"
    if not (MIN_TOPK <= top_k <= MAX_TOPK):
        return None, f"top_k 取值范围为 {MIN_TOPK}~{MAX_TOPK}"
    if not (0.0 <= score_threshold <= 1.0):
        return None, "score_threshold 取值范围为 0~1"
    if rerank and rerank_top_n < 1:
        return None, "rerank_top_n 需为 ≥1 的整数"
    if rrf_k < 1:
        return None, "rrf_k 需为 ≥1 的整数"
    selected = _select_routes(strategy, routes)
    if strategy == "hybrid" and not selected:
        return None, "Hybrid 至少需要启用一条检索路线"
    weight_routes = selected if strategy == "hybrid" else list(ROUTE_ORDER)
    parsed_weights, weight_error = _validate_weights(cfg.get("weights"), weight_routes)
    if weight_error:
        return None, weight_error
    return {
        "strategy": strategy,
        "selected": selected,
        "top_k": top_k,
        "score_threshold": score_threshold,
        "rerank": rerank,
        "rerank_top_n": rerank_top_n,
        "rrf_k": rrf_k,
        "multi_query": multi_query,
        "route_query_by_file": route_query_by_file,
        "debug": debug,
        "probe_routes": probe_routes,
        "weights": parsed_weights,
        "routes": selected,
    }, None


def _retrieval_config_snapshot(retrieval: dict) -> dict:
    return {
        "strategy": retrieval["strategy"],
        "routes": list(retrieval.get("routes") or retrieval.get("selected") or []),
        "top_k": retrieval["top_k"],
        "score_threshold": retrieval["score_threshold"],
        "rerank": retrieval["rerank"],
        "rerank_top_n": retrieval["rerank_top_n"],
        "multi_query": retrieval["multi_query"],
        "route_query_by_file": retrieval["route_query_by_file"],
        "weights": retrieval.get("weights"),
        "rrf_k": retrieval.get("rrf_k"),
    }


def _chunk_ids_from_lab_final(final: List[dict]) -> List[str]:
    ids: List[str] = []
    for item in final or []:
        if not isinstance(item, dict):
            continue
        cid = str(item.get("chunk_id") or "").strip()
        if cid and cid not in ids:
            ids.append(cid)
    return ids


def _run_lab_query(vector_store, kb_name: str, query: str, retrieval: dict) -> Tuple[List[str], Optional[str]]:
    params = dict(retrieval)
    params["query"] = query
    try:
        payload = _execute_run(vector_store, kb_name, params)
    except Exception as exc:
        return [], str(exc)
    final = payload.get("final") if isinstance(payload.get("final"), list) else []
    return _chunk_ids_from_lab_final(final), None


def _run_rag_query(
        vector_store,
        kb_name: str,
        query: str,
        topk: int,
        score_threshold: float,
) -> Tuple[str, List[str], str, Optional[str]]:
    try:
        docs, raw_chain, _expanded, ip_map, _ret_ms = _run_retrieval(
            vector_store, query, topk, score_threshold
        )
    except Exception as exc:
        return "", [], "", str(exc)
    serialized = _serialize_chat_docs(raw_chain, ip_map)
    retrieved = []
    for row in serialized:
        cid = str(row.get("chunk_id") or "").strip()
        if cid and cid not in retrieved:
            retrieved.append(cid)
    context = "\n\n".join(str(row.get("context") or "") for row in serialized[:topk])
    generate_chain = GenerateChain(llm=llm, stream=False)
    answer = ""
    try:
        for piece in generate_chain.chain(query=query, docs=docs, history=[]):
            answer = str(piece or "")
    except Exception as exc:
        return "", retrieved, context, str(exc)
    return answer.strip(), retrieved, context, None


def _detail_row(
        *,
        query: str,
        retrieved: List[str],
        relevant: set,
        retrieval_cfg: dict,
        answer: str = "",
        ground_truth: str = "",
        context: str = "",
        pipeline: str,
        error: Optional[str] = None,
) -> dict:
    k = effective_k(retrieval_cfg, len(retrieved))
    recall, precision, mrr, ndcg = compute_retrieval_metrics(retrieved, relevant, k)
    row = {
        "query": query,
        "retrieved": retrieved,
        "relevant": sorted(relevant),
        "recall_at_k": round(recall, 2) if recall is not None else None,
        "precision_at_k": round(precision, 2) if precision is not None else None,
        "mrr": round(mrr, 2) if mrr is not None else None,
        "ndcg": round(ndcg, 2) if ndcg is not None else None,
        "faithfulness": None,
        "answer_relevance": None,
        "answer": answer or "",
        "error": error,
    }
    if pipeline == "rag_full" and answer and not error:
        faith, rel, judge_err = judge_answer(query, answer, context, ground_truth)
        row["faithfulness"] = faith
        row["answer_relevance"] = rel
        if judge_err and faith is None and rel is None:
            row["error"] = (error + "; " if error else "") + f"Judge: {judge_err}"
    return row


def _derive_status(details: List[dict]) -> str:
    if not details:
        return "failed"
    errors = sum(1 for row in details if row.get("error"))
    if errors >= len(details):
        return "failed"
    if errors > 0:
        return "partial"
    return "completed"


def _execute_eval_run(body: dict) -> dict:
    name = str(body.get("name") or "").strip()
    dataset = body.get("dataset") if isinstance(body.get("dataset"), dict) else {}
    dataset_id = str(dataset.get("id") or "").strip()
    dataset_name = str(dataset.get("name") or dataset_id or "未命名数据集").strip()
    kb_default = str(dataset.get("kb") or "").strip()
    items = dataset.get("items") if isinstance(dataset.get("items"), list) else []
    valid_items = [it for it in items if isinstance(it, dict) and str(it.get("query") or "").strip()]
    if not valid_items:
        raise ValueError("dataset.items 至少需要一条含 query 的条目")
    if len(valid_items) > _MAX_ITEMS_PER_RUN:
        raise ValueError(f"单次实验最多 {_MAX_ITEMS_PER_RUN} 条 query")

    run_cfg = body.get("config") if isinstance(body.get("config"), dict) else {}
    pipeline = str(run_cfg.get("pipeline") or "retrieval_only")
    if pipeline not in ("retrieval_only", "rag_full"):
        raise ValueError("pipeline 仅支持 retrieval_only 或 rag_full")

    retrieval, r_err = _parse_retrieval_cfg(run_cfg.get("retrieval"), kb_default)
    if r_err:
        raise ValueError(r_err)

    kb_name = kb_default
    if not kb_name and valid_items:
        kb_name = str(valid_items[0].get("kb") or "").strip()
    kb_name = normalize_kb_name(kb_name)
    if not validate_vectorstore_name(kb_name):
        raise ValueError("知识库名称不合法")
    vector_store = get_kb_vectorstore(kb_name)
    if vector_store is None:
        raise ValueError(f"未找到知识库 {kb_name}")

    run_id = _next_eval_run_id()
    created_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    if not name:
        name = f"{dataset_name} · {retrieval['strategy']} · {created_at[:10]}"

    config_snapshot = {
        "retrieval": _retrieval_config_snapshot(retrieval),
        "indexing": _indexing_snapshot(),
        "generation": _generation_snapshot(),
        "pipeline": pipeline,
    }
    if pipeline == "rag_full":
        config_snapshot["note"] = "RAG 模式使用 Chat RetrievalChain 全链检索与生成；检索策略字段仅用于指标 K 与快照对照。"

    details: List[dict] = []
    for item in valid_items:
        query = str(item.get("query") or "").strip()
        item_kb = str(item.get("kb") or kb_name).strip()
        if item_kb and normalize_kb_name(item_kb) != kb_name:
            details.append(
                _detail_row(
                    query=query,
                    retrieved=[],
                    relevant=relevant_set_from_item(item),
                    retrieval_cfg=retrieval,
                    pipeline=pipeline,
                    error=f"条目 kb={item_kb} 与实验 kb={kb_name} 不一致",
                )
            )
            continue
        relevant = relevant_set_from_item(item)
        gt = str(item.get("ground_truth_answer") or "")
        if pipeline == "retrieval_only":
            retrieved, err = _run_lab_query(vector_store, kb_name, query, retrieval)
            details.append(
                _detail_row(
                    query=query,
                    retrieved=retrieved,
                    relevant=relevant,
                    retrieval_cfg=retrieval,
                    pipeline=pipeline,
                    error=err,
                )
            )
        else:
            answer, retrieved, context, err = _run_rag_query(
                vector_store,
                kb_name,
                query,
                retrieval["top_k"],
                retrieval["score_threshold"],
            )
            details.append(
                _detail_row(
                    query=query,
                    retrieved=retrieved,
                    relevant=relevant,
                    retrieval_cfg=retrieval,
                    answer=answer,
                    ground_truth=gt,
                    context=context,
                    pipeline=pipeline,
                    error=err,
                )
            )

    metrics = summarize_query_metrics(details, list(ALL_METRIC_KEYS))
    completed = sum(1 for row in details if not row.get("error"))
    status = _derive_status(details)
    return {
        "run_id": run_id,
        "name": name,
        "status": status,
        "dataset_id": dataset_id,
        "dataset": dataset_name,
        "kb": kb_name,
        "created_at": created_at,
        "counts": {
            "queries": len(details),
            "completed": completed,
            "failed": len(details) - completed,
        },
        "config": config_snapshot,
        "metrics": metrics,
        "details": details,
    }


async def create_eval_run(body: dict = Body(...)) -> BaseResponse:
    if not isinstance(body, dict):
        return BaseResponse(code=400, msg="请求体应为 JSON 对象")
    try:
        payload = await run_in_threadpool(_execute_eval_run, body)
    except ValueError as exc:
        return BaseResponse(code=400, msg=str(exc))
    except Exception as exc:
        return BaseResponse(code=500, msg=f"评估运行失败：{exc}")
    try:
        await run_in_threadpool(persist_eval_run, payload)
    except Exception as exc:
        return BaseResponse(code=500, msg=f"评估结果落库失败：{exc}")
    return BaseResponse(data=payload)