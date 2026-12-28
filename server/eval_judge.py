"""LLM-as-judge：Faithfulness / Answer Relevance（0–1）。"""
import json
import re
from typing import Optional, Tuple

from rag.common.utils import logger
from rag.connector.base import llm

_JUDGE_PROMPT_VERSION = "faithfulness_answer_relevance@v1"
_SCORE_RE = re.compile(r"([01](?:\.\d+)?|0?\.\d+)")


def judge_prompt_version() -> str:
    return _JUDGE_PROMPT_VERSION


def _extract_scores(text: str) -> Tuple[Optional[float], Optional[float]]:
    if not text:
        return None, None
    cleaned = text.strip()
    try:
        payload = json.loads(cleaned)
        if isinstance(payload, dict):
            faith = payload.get("faithfulness")
            rel = payload.get("answer_relevance")
            return _clamp_score(faith), _clamp_score(rel)
    except json.JSONDecodeError:
        pass
    faith_match = re.search(r"faithfulness[\"']?\s*[:=]\s*([01](?:\.\d+)?)", cleaned, re.I)
    rel_match = re.search(r"answer[_\s-]?relevance[\"']?\s*[:=]\s*([01](?:\.\d+)?)", cleaned, re.I)
    faith = _clamp_score(faith_match.group(1)) if faith_match else None
    rel = _clamp_score(rel_match.group(1)) if rel_match else None
    if faith is not None and rel is not None:
        return faith, rel
    numbers = [_clamp_score(m.group(1)) for m in _SCORE_RE.finditer(cleaned)]
    numbers = [n for n in numbers if n is not None]
    if len(numbers) >= 2:
        return numbers[0], numbers[1]
    if len(numbers) == 1:
        return numbers[0], numbers[0]
    return None, None


def _clamp_score(value) -> Optional[float]:
    if value is None:
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if num < 0:
        return 0.0
    if num > 1:
        return 1.0
    return round(num, 2)


def judge_answer(
        query: str,
        answer: str,
        context: str,
        ground_truth: str = "",
) -> Tuple[Optional[float], Optional[float], Optional[str]]:
    """对生成答案打分；失败时返回 (None, None, error_message)。"""
    query = (query or "").strip()
    answer = (answer or "").strip()
    if not query or not answer:
        return None, None, "缺少 query 或 answer，无法 Judge"
    ctx = (context or "").strip()
    if len(ctx) > 6000:
        ctx = ctx[:6000] + "…"
    gt = (ground_truth or "").strip()
    prompt = (
        "你是 RAG 评估裁判。根据用户问题、检索上下文与模型回答，输出 JSON，仅包含两个 0 到 1 之间的小数：\n"
        '{"faithfulness": <回答是否只依据上下文、无编造>, "answer_relevance": <回答是否切题>}\n'
        f"问题：{query}\n"
        f"检索上下文：\n{ctx or '（无）'}\n"
        + (f"参考答案（可选对照）：{gt}\n" if gt else "")
        + f"模型回答：{answer}\n"
        "只输出 JSON，不要其他文字。"
    )
    try:
        result = llm.invoke(prompt)
        text = result.content if hasattr(result, "content") else str(result)
        faith, rel = _extract_scores(str(text))
        if faith is None and rel is None:
            return None, None, "无法解析 Judge 分数"
        return faith, rel, None
    except Exception as exc:
        logger.error(f"{exc.__class__.__name__}: Judge 调用失败: {exc}", exc_info=exc)
        return None, None, str(exc)