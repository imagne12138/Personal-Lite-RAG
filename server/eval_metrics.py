"""检索类评估指标（Recall@K / Precision@K / MRR / NDCG@K）。"""
import math
from typing import List, Optional, Set, Tuple


def _parse_id_list(raw) -> List[str]:
    if raw is None:
        return []
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    text = str(raw).strip()
    if not text:
        return []
    return [part.strip() for part in text.replace(";", ",").split(",") if part.strip()]


def relevant_set_from_item(item: dict) -> Set[str]:
    return set(_parse_id_list(item.get("relevant_chunks")))


def effective_k(retrieval_cfg: dict, retrieved_count: int) -> int:
    rerank = bool(retrieval_cfg.get("rerank"))
    top_k = int(retrieval_cfg.get("top_k") or 5)
    rerank_top_n = int(retrieval_cfg.get("rerank_top_n") or top_k)
    k = rerank_top_n if rerank else top_k
    k = max(1, k)
    if retrieved_count <= 0:
        return k
    return min(k, retrieved_count)


def compute_retrieval_metrics(
        retrieved_ids: List[str],
        relevant: Set[str],
        k: int,
) -> Tuple[Optional[float], Optional[float], Optional[float], Optional[float]]:
    """返回 recall@k, precision@k, mrr, ndcg@k；relevant 为空时前三个为 None，ndcg 亦为 None。"""
    if not relevant:
        return None, None, None, None
    top = [str(x) for x in retrieved_ids[: max(1, k)]]
    hits = [cid for cid in top if cid in relevant]
    hit_count = len(hits)
    recall = hit_count / len(relevant)
    precision = hit_count / max(1, len(top)) if top else 0.0
    mrr = 0.0
    for index, cid in enumerate(top, start=1):
        if cid in relevant:
            mrr = 1.0 / index
            break
    dcg = 0.0
    for index, cid in enumerate(top):
        rel = 1.0 if cid in relevant else 0.0
        dcg += rel / math.log2(index + 2)
    ideal_len = min(len(relevant), len(top))
    idcg = sum(1.0 / math.log2(i + 2) for i in range(ideal_len))
    ndcg = (dcg / idcg) if idcg > 0 else None
    return recall, precision, mrr, ndcg


def average_metric(values: List[Optional[float]]) -> Optional[float]:
    nums = [float(v) for v in values if v is not None and not (isinstance(v, float) and math.isnan(v))]
    if not nums:
        return None
    return round(sum(nums) / len(nums), 2)


def summarize_query_metrics(details: List[dict], keys: List[str]) -> dict:
    out = {}
    for key in keys:
        out[key] = average_metric([row.get(key) for row in details if isinstance(row, dict)])
    return out