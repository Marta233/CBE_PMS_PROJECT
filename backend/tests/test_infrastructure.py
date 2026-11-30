"""LLM client wire format, upload guard and knowledge-base persistence."""
from __future__ import annotations

import asyncio
import io
import json
import math
import zipfile

import httpx
import numpy as np
import pytest

from pms.ingestion import knowledge_base as kb
from pms.ingestion.common import upload_guard as guard
from pms.llm import client


# ── LLM client ───────────────────────────────────────────────────────────────
def _mock_server(monkeypatch, handler):
    monkeypatch.setattr(
        client, "_client",
        lambda timeout: httpx.Client(base_url="http://llm/v1", transport=httpx.MockTransport(handler)),
    )


def test_chat_json_sends_openai_request_and_returns_content(monkeypatch):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = request.url.path
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok": 1}'}}]})

    _mock_server(monkeypatch, handler)
    out = client.chat_json("sys", "user", model="m", seed=7, num_predict=50, label="t")
    assert out == '{"ok": 1}'
    assert seen["path"] == "/v1/chat/completions"
    body = seen["body"]
    assert body["model"] == "m" and body["seed"] == 7 and body["max_tokens"] == 50
    assert body["response_format"] == {"type": "json_object"}
    assert [m["role"] for m in body["messages"]] == ["system", "user"]


def test_chat_json_maps_timeouts_and_errors(monkeypatch):
    def slow(request):
        raise httpx.ReadTimeout("slow", request=request)

    _mock_server(monkeypatch, slow)
    with pytest.raises(client.LLMTimeoutError):
        client.chat_json("s", "u", model="m")

    _mock_server(monkeypatch, lambda r: httpx.Response(500))
    with pytest.raises(client.LLMUnavailableError):
        client.chat_json("s", "u", model="m")


@pytest.mark.parametrize("served, model, ok", [
    (["qwen3:4b"], "qwen3:4b", True),
    (["llama3:latest"], "llama3", True),
    (["qwen3:4b"], "llama3", False),
    ([], "qwen3:4b", False),
])
def test_check_llm_available(monkeypatch, served, model, ok):
    _mock_server(monkeypatch, lambda r: httpx.Response(200, json={"data": [{"id": s} for s in served]}))
    if ok:
        client.check_llm_available(model)
    else:
        with pytest.raises(client.LLMUnavailableError):
            client.check_llm_available(model)


# ── Upload guard ─────────────────────────────────────────────────────────────
def _docx(extra: dict[str, bytes] | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", "<w/>")
        for name, data in (extra or {}).items():
            zf.writestr(name, data)
    return buf.getvalue()


def test_signature_must_match_extension():
    guard.check_signature(".docx", _docx())
    guard.check_signature(".pdf", b"%PDF-1.7 ...")
    guard.check_signature(".csv", b"a,b\n1,2\n")
    with pytest.raises(guard.UploadRejected):
        guard.check_signature(".pdf", _docx())
    with pytest.raises(guard.UploadRejected):
        guard.check_signature(".xlsx", b"%PDF")


def test_archive_safety_rejects_macros_and_path_tricks():
    guard.check_archive_safety(".docx", _docx())
    with pytest.raises(guard.UploadRejected, match="macros"):
        guard.check_archive_safety(".docx", _docx({"word/vbaProject.bin": b"x"}))
    with pytest.raises(guard.UploadRejected, match="unsafe"):
        guard.check_archive_safety(".docx", _docx({"../evil": b"x"}))


class _Upload:
    def __init__(self, data: bytes):
        self._buf = io.BytesIO(data)

    async def read(self, n: int) -> bytes:
        return self._buf.read(n)


def test_read_capped_enforces_size_and_non_empty():
    assert asyncio.run(guard.read_capped(_Upload(b"abc"), max_bytes=10)) == b"abc"
    with pytest.raises(guard.UploadRejected) as big:
        asyncio.run(guard.read_capped(_Upload(b"x" * 11), max_bytes=10))
    assert big.value.status_code == 413
    with pytest.raises(guard.UploadRejected) as empty:
        asyncio.run(guard.read_capped(_Upload(b""), max_bytes=10))
    assert empty.value.status_code == 422


# ── Knowledge base ───────────────────────────────────────────────────────────
def test_save_handles_numpy_and_nan_and_keeps_backup(tmp_path):
    path = tmp_path / "kb.json"
    kb.save([{"text": "a", "metadata": {"n": np.int64(3), "w": float("nan"), "f": np.float64(1.5)}}], path)
    kb.save([{"text": "b", "metadata": {}}], path)
    assert kb.load(path)[0]["text"] == "b"
    first = json.loads(path.with_suffix(".json.bak").read_text())
    assert first[0]["metadata"] == {"n": 3, "w": None, "f": 1.5}


def test_unreadable_knowledge_base_is_not_treated_as_empty(tmp_path):
    path = tmp_path / "kb.json"
    path.write_text("{not json")
    with pytest.raises(kb.KnowledgeBaseUnreadable):
        kb.load(path)
