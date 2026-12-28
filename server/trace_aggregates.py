"""Trace 聚合指标（Observability 服务端）。"""
from typing import Dict, List, Optional

_ROUTE_ORDER = ("vector", "bm25", "graphrag", "nebula")
_STAGE_KEYS = (
    ("pre_retrieval", "Preprocessing / Query Expansion"),
    ("embedding", "Query Embedding"),
    ("vector", "Vector Retrieval"),
    ("bm25", "BM25 Retrieval"),
    ("graphrag", "GraphRAG Retrieval"),
    ("nebula", "NebulaGraph Retrieval"),
    ("rrf", "RRF Fusion"),
    ("rerank", "Reranker"),
    ("retrieval", "Retrieval Chain (Chat)"),
    ("generate", "LLM Generation (Chat)"),
    ("total", "总耗时"),
)


def _percentile(values: List[float], p: float) -> Optional[float]:
    if not values:
        return None
    sorted_vals = sorted(values)
    idx = (len(sorted_vals) - 1) * p
    lo = int(idx // 1)
    hi = min(lo + 1, len(sorted_vals) - 1)
    if lo == hi:
        return float(sorted_vals[lo])
    frac = idx - lo
    return float(sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * frac)


def _total_ms(item: dict) -> float:
    timings = item.get("timings_ms") if isinstance(item.get("timings_ms"), dict) else {}
    total = timings.get("total")
    if total is not None and float(total) > 0:
        return float(total)
    if item.get("total_ms") is not None:
        return float(item.get("total_ms") or 0)
    return 0.0


def _route_candidate_count(route_entry: Optional[dict]) -> int:
    if not isinstance(route_entry, dict):
        return 0
    if route_entry.get("candidate_count") is not None:
        return int(route_entry.get("candidate_count") or 0)
    candidates = route_entry.get("candidates")
    return len(candidates) if isinstance(candidates, list) else 0


def _is_chat(item: dict) -> bool:
    return str(item.get("source") or "") == "chat" or str(item.get("strategy") or "") == "chat"


def _is_retrieval_failed(item: dict) -> bool:
    routes = item.get("routes") if isinstance(item.get("routes"), dict) else {}
    for route in _ROUTE_ORDER:
        entry = routes.get(route)
        if isinstance(entry, dict) and entry.get("status") in ("failed", "timeout"):
            return True
    return False


def _final_count(item: dict) -> int:
    if isinstance(item.get("final"), list):
        return len(item["final"])
    if item.get("final_count") is not None:
        return int(item.get("final_count") or 0)
    return 0


def _token_total(item: dict) -> Optional[int]:
    usage = item.get("token_usage")
    if not isinstance(usage, dict):
        return None
    if usage.get("total_tokens") is not None:
        return int(usage["total_tokens"])
    prompt = usage.get("prompt_tokens")
    completion = usage.get("completion_tokens")
    if prompt is not None and completion is not None:
        return int(prompt) + int(completion)
    return None


def compute_metrics(items: List[dict]) -> dict:
    n = len(items)
    totals = [_total_ms(row) for row in items if _total_ms(row) > 0]
    degraded = failed = 0
    candidate_sum = final_sum = 0
    for row in items:
        if _is_chat(row):
            if row.get("status") == "failed":
                failed += 1
            final_sum += 0
            continue
        failures = _is_retrieval_failed(row)
        final_len = _final_count(row)
        if failures:
            if final_len:
                degraded += 1
            else:
                failed += 1
        routes = row.get("routes") if isinstance(row.get("routes"), dict) else {}
        for route in _ROUTE_ORDER:
            candidate_sum += _route_candidate_count(routes.get(route))
        final_sum += final_len

    retrieval_n = sum(1 for row in items if not _is_chat(row))
    stage_stats = []
    for key, label in _STAGE_KEYS:
        vals: List[float] = []
        for row in items:
            timings = row.get("timings_ms") if isinstance(row.get("timings_ms"), dict) else {}
            if key == "total":
                val = _total_ms(row)
            else:
                val = float(timings.get(key) or 0)
            if val > 0:
                vals.append(val)
        avg = sum(vals) / len(vals) if vals else None
        stage_stats.append(
            {
                "key": key,
                "label": label,
                "sample": len(vals),
                "p50_ms": _percentile(vals, 0.5),
                "p95_ms": _percentile(vals, 0.95),
                "avg_ms": avg,
            }
        )

    token_vals = [_token_total(row) for row in items if _is_chat(row)]
    token_nums = [v for v in token_vals if v is not None]
    recent = sorted(items, key=lambda r: str(r.get("created_at") or ""), reverse=True)[:12]
    recent.reverse()
    recent_totals = [
        {
            "created_at": row.get("created_at"),
            "query": row.get("query"),
            "total_ms": int(_total_ms(row)) if _total_ms(row) > 0 else 0,
            "trace_id": row.get("trace_id") or row.get("run_id"),
        }
        for row in recent
    ]

    return {
        "request_count": n,
        "retrieval_count": retrieval_n,
        "chat_count": n - retrieval_n,
        "latency_p50_ms": _percentile(totals, 0.5),
        "latency_p95_ms": _percentile(totals, 0.95),
        "avg_candidates": (candidate_sum / retrieval_n) if retrieval_n else None,
        "avg_final_count": (final_sum / retrieval_n) if retrieval_n else None,
        "degraded_rate": (degraded / retrieval_n) if retrieval_n else None,
        "failed_rate": (failed / n) if n else None,
        "stage_stats": stage_stats,
        "recent_totals": recent_totals,
        "token": {
            "sample_count": len(token_nums),
            "avg_total_tokens": (sum(token_nums) / len(token_nums)) if token_nums else None,
            "p50_total_tokens": _percentile([float(v) for v in token_nums], 0.5) if token_nums else None,
            "note": "仅统计 Chat Trace 且 DeepSeek/OpenAI 兼容接口返回 usage 的记录",
        },
    }


def compute_logs(items: List[dict], *, route: str = "all", status: str = "all") -> List[dict]:
    logs: List[dict] = []
    route_key = (route or "all").strip()
    status_key = (status or "all").strip()
    for run in items:
        if _is_chat(run):
            continue
        routes = run.get("routes") if isinstance(run.get("routes"), dict) else {}
        for rt in _ROUTE_ORDER:
            entry = routes.get(rt)
            if not isinstance(entry, dict) or entry.get("status") == "disabled":
                continue
            if route_key != "all" and rt != route_key:
                continue
            st = str(entry.get("status") or "")
            if status_key != "all" and st != status_key:
                continue
            summary = entry.get("error") or (
                "无候选/无命中" if st == "empty" else ("已跳过" if st == "skipped" else "—")
            )
            logs.append(
                {
                    "run_id": run.get("trace_id") or run.get("run_id"),
                    "created_at": run.get("created_at"),
                    "kb": run.get("kb"),
                    "strategy": run.get("strategy"),
                    "query": run.get("query"),
                    "route": rt,
                    "status": st,
                    "latency_ms": entry.get("latency_ms"),
                    "candidates": _route_candidate_count(entry),
                    "error": entry.get("error") or "",
                    "summary": summary,
                }
            )
    logs.sort(
        key=lambda row: (str(row.get("created_at") or ""), _ROUTE_ORDER.index(row.get("route") or "vector")),
        reverse=True,
    )
    return logs


def _classify_error(route: dict) -> str:
    err = str(route.get("error") or "")
    st = str(route.get("status") or "")
    if st == "timeout" or "timeout" in err.lower() or "超时" in err:
        return "请求超时"
    if any(token in err.lower() for token in ("connection", "refused", "connect", "unreachable")):
        return "服务不可达"
    if err:
        return "执行失败"
    return "执行失败"


def compute_errors(items: List[dict]) -> List[dict]:
    groups: Dict[str, dict] = {}
    zero_recall: List[dict] = []

    for run in items:
        if _is_chat(run):
            if run.get("status") == "failed" or run.get("generate_error"):
                key = "chat|生成失败"
                if key not in groups:
                    groups[key] = {
                        "stage": "生成",
                        "route": "chat",
                        "type": "执行失败",
                        "count": 0,
                        "latest": "",
                        "sample_trace_id": run.get("trace_id") or run.get("run_id"),
                        "sample_query": run.get("query") or "",
                        "error": run.get("generate_error") or "",
                        "zero": False,
                    }
                groups[key]["count"] += 1
                if str(run.get("created_at") or "") >= str(groups[key].get("latest") or ""):
                    groups[key]["latest"] = run.get("created_at") or ""
                    groups[key]["sample_trace_id"] = run.get("trace_id") or run.get("run_id")
                    groups[key]["sample_query"] = run.get("query") or ""
                    groups[key]["error"] = run.get("generate_error") or ""
            continue

        routes = run.get("routes") if isinstance(run.get("routes"), dict) else {}
        failures = [
            rt for rt in _ROUTE_ORDER
            if isinstance(routes.get(rt), dict) and routes[rt].get("status") in ("failed", "timeout")
        ]
        for rt in failures:
            entry = routes[rt]
            err_type = _classify_error(entry)
            key = f"{rt}|{err_type}"
            if key not in groups:
                groups[key] = {
                    "stage": "检索",
                    "route": rt,
                    "type": err_type,
                    "count": 0,
                    "latest": "",
                    "sample_trace_id": run.get("trace_id") or run.get("run_id"),
                    "sample_query": run.get("query") or "",
                    "error": entry.get("error") or "",
                    "zero": False,
                }
            groups[key]["count"] += 1
            if str(run.get("created_at") or "") >= str(groups[key].get("latest") or ""):
                groups[key]["latest"] = run.get("created_at") or ""
                groups[key]["sample_trace_id"] = run.get("trace_id") or run.get("run_id")
                groups[key]["sample_query"] = run.get("query") or ""
                groups[key]["error"] = entry.get("error") or ""

        enabled = [
            rt for rt in _ROUTE_ORDER
            if isinstance(routes.get(rt), dict) and routes[rt].get("status") in ("ok", "empty")
        ]
        candidate_count = sum(_route_candidate_count(routes.get(rt)) for rt in enabled)
        if enabled and candidate_count == 0 and not failures:
            zero_recall.append(run)

    result = sorted(groups.values(), key=lambda g: (-g["count"], str(g.get("latest") or "")))
    if zero_recall:
        zero_recall.sort(key=lambda r: str(r.get("created_at") or ""), reverse=True)
        result.append(
            {
                "stage": "检索",
                "route": "all",
                "type": "零召回（非错误）",
                "count": len(zero_recall),
                "latest": zero_recall[0].get("created_at") or "",
                "sample_trace_id": zero_recall[0].get("trace_id") or zero_recall[0].get("run_id"),
                "sample_query": zero_recall[0].get("query") or "",
                "error": "",
                "zero": True,
            }
        )
    return result