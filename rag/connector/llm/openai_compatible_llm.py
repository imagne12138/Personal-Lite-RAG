import inspect
from typing import Any, Dict, List, Optional

from openai import OpenAI
from langchain_core.language_models import LLM
from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.outputs import GenerationChunk

from rag.common.utils import logger

_STREAM_USAGE_SUPPORTED: Optional[bool] = None


def _chat_completions_supports_stream_usage() -> bool:
    global _STREAM_USAGE_SUPPORTED
    if _STREAM_USAGE_SUPPORTED is not None:
        return _STREAM_USAGE_SUPPORTED
    try:
        from openai.resources.chat.completions import Completions

        _STREAM_USAGE_SUPPORTED = "stream_options" in inspect.signature(Completions.create).parameters
    except Exception:
        _STREAM_USAGE_SUPPORTED = False
    return _STREAM_USAGE_SUPPORTED


def _friendly_inference_error(exc: Exception) -> str:
    name = exc.__class__.__name__
    if name == "AuthenticationError":
        return (
            "⚠️ LLM 鉴权失败：请检查仓库根目录 .env 中的 APP_LLM_API_KEY 是否有效，"
            "或 conf/config.yaml 的 llm.base_url 是否与所选服务商匹配。"
        )
    if name == "TypeError" and "stream_options" in str(exc):
        return "⚠️ LLM 流式调用失败：当前 openai SDK 版本不支持 stream_options，请升级 openai 或更新 Lite-RAG。"
    return f"⚠️ LLM 调用失败（{name}）：{exc}"


def _normalize_usage(usage: Any) -> Optional[Dict[str, int]]:
    if usage is None:
        return None
    if hasattr(usage, "model_dump"):
        raw = usage.model_dump()
    elif isinstance(usage, dict):
        raw = usage
    else:
        return None
    out: Dict[str, int] = {}
    for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
        value = raw.get(key)
        if value is not None:
            out[key] = int(value)
    if not out:
        return None
    if out.get("total_tokens") is None and "prompt_tokens" in out and "completion_tokens" in out:
        out["total_tokens"] = out["prompt_tokens"] + out["completion_tokens"]
    return out


class OpenaiCompatibleLLM(LLM):

    model_name: str
    api_key: str
    base_url: str

    def clear_last_usage(self) -> None:
        object.__setattr__(self, "last_usage", None)

    def _record_usage(self, usage: Any) -> None:
        normalized = _normalize_usage(usage)
        if normalized:
            object.__setattr__(self, "last_usage", normalized)

    def _chat_messages(self, prompt: str) -> List[Dict[str, str]]:
        return [
            {"role": "system", "content": "You are a helpful assistant."},
            {"role": "user", "content": prompt},
        ]

    def _create_completion(self, client: OpenAI, prompt: str, *, stream: bool):
        kwargs: Dict[str, Any] = {
            "model": self.model_name,
            "messages": self._chat_messages(prompt),
        }
        if stream:
            kwargs["stream"] = True
            if _chat_completions_supports_stream_usage():
                kwargs["stream_options"] = {"include_usage": True}
        return client.chat.completions.create(**kwargs)

    def _stream(self,
                prompt: str,
                stop: Optional[List[str]] = None,
                run_manager: Optional[CallbackManagerForLLMRun] = None,
                **kwargs: Any, ):
        self.clear_last_usage()
        try:
            client = OpenAI(
                    api_key=self.api_key,
                    base_url=self.base_url
                )
            response = self._create_completion(client, prompt, stream=True)

        except Exception as e:
            msg = f'inference request error'
            logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
            yield GenerationChunk(text=_friendly_inference_error(e))
            return

        for res in response:
            if getattr(res, "usage", None):
                self._record_usage(res.usage)
            if not res.choices:
                continue
            token = res.choices[0].delta.content
            if token:
                yield GenerationChunk(text=token)

    def _call(self,
              prompt: str,
              stop: Optional[List[str]] = None,
              run_manager: Optional[CallbackManagerForLLMRun] = None,
              **kwargs: Any, ):
        self.clear_last_usage()
        try:
            client = OpenAI(
                api_key=self.api_key,
                base_url=self.base_url
            )
            response = self._create_completion(client, prompt, stream=False)
        except Exception as e:
            msg = f'inference request error'
            logger.error(f'{e.__class__.__name__}: {msg}', exc_info=e)
            return _friendly_inference_error(e)

        self._record_usage(getattr(response, "usage", None))
        return response.choices[0].message.content

    def _llm_type(self) -> str:
        """Return type of chat model."""
        return self.model_name