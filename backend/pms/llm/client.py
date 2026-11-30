"""LLM client for any OpenAI-compatible chat server (Ollama, LM Studio, MLX, llama.cpp, vLLM)."""
from __future__ import annotations

import time
from typing import Any

import httpx

from pms import settings

from .perf_log import log_llm_request


class LLMUnavailableError(Exception):
    """The LLM server is unreachable or does not serve the configured model."""


class LLMTimeoutError(LLMUnavailableError):
    """An LLM request exceeded PMS_LLM_TIMEOUT."""


def _client(timeout: float) -> httpx.Client:
    return httpx.Client(
        base_url=settings.LLM_BASE_URL,
        timeout=timeout,
        headers={"Authorization": f"Bearer {settings.LLM_API_KEY}"},
    )


def check_llm_available(model: str | None = None) -> None:
    """Raise LLMUnavailableError unless the server answers and lists the model."""
    model = model or settings.LLM_MODEL
    try:
        with _client(5.0) as client:
            resp = client.get("/models")
            resp.raise_for_status()
            served = {m.get("id", "") for m in resp.json().get("data", [])}
    except Exception as exc:
        raise LLMUnavailableError(
            f"LLM unavailable at {settings.LLM_BASE_URL}. Is the model server running?"
        ) from exc
    # Ollama lists "qwen3:4b"; a request for "qwen3" means the :latest tag.
    wanted = {model, model if ":" in model else f"{model}:latest"}
    if not wanted & served:
        raise LLMUnavailableError(
            f"LLM model '{model}' is not available. Served: {', '.join(sorted(served)) or 'none'}"
        )


def chat_json(
    system: str,
    user: str,
    *,
    model: str | None = None,
    temperature: float = 0.2,
    num_predict: int = 800,
    seed: int | None = None,
    label: str = "chat",
) -> str:
    """Send one chat turn that must answer with a JSON object. Returns the raw text."""
    model = model or settings.LLM_MODEL
    body: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "temperature": temperature,
        "top_p": 0.9,
        "max_tokens": num_predict,
        "response_format": {"type": "json_object"},
    }
    if seed is not None:
        body["seed"] = seed
    if settings.LLM_REASONING_EFFORT:
        body["reasoning_effort"] = settings.LLM_REASONING_EFFORT

    started = time.perf_counter()
    status, error, content = "OK", None, ""
    try:
        with _client(settings.LLM_TIMEOUT_SECONDS) as client:
            resp = client.post("/chat/completions", json=body)
            resp.raise_for_status()
            content = resp.json()["choices"][0]["message"].get("content") or ""
        return content
    except httpx.TimeoutException as exc:
        status, error = "TIMEOUT", str(exc)
        raise LLMTimeoutError(
            f"LLM request timed out after {settings.LLM_TIMEOUT_SECONDS:.0f}s."
        ) from exc
    except Exception as exc:
        status, error = "ERROR", str(exc)
        raise LLMUnavailableError(f"LLM request to {settings.LLM_BASE_URL} failed: {exc}") from exc
    finally:
        log_llm_request(
            model=model,
            label=label,
            status=status,
            duration_seconds=time.perf_counter() - started,
            system_chars=len(system),
            user_chars=len(user),
            response_chars=len(content),
            error=error,
        )
