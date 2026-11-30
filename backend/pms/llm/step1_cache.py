"""In-memory cache of Step 1 drafts, so regenerating for the same employee skips one LLM call."""
from __future__ import annotations

import hashlib
import time
from collections import OrderedDict
from threading import Lock
from typing import Any

from pms import settings

_store: OrderedDict[str, tuple[float, list[dict[str, Any]]]] = OrderedDict()
_lock = Lock()


def cache_key(*, employee_id: str, fiscal_year: int, prompt_version: str,
              num_drafts: int, contexts: tuple[str, ...]) -> str:
    context_digest = hashlib.sha256("|".join(contexts).encode("utf-8")).hexdigest()
    raw = "|".join(map(str, (employee_id.strip().lower(), fiscal_year, prompt_version,
                             num_drafts, context_digest)))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def get(key: str) -> list[dict[str, Any]] | None:
    with _lock:
        entry = _store.get(key)
        if entry is None:
            return None
        expires_at, drafts = entry
        if time.time() > expires_at:
            del _store[key]
            return None
        _store.move_to_end(key)
        return drafts


def put(key: str, drafts: list[dict[str, Any]]) -> None:
    with _lock:
        _store[key] = (time.time() + settings.STEP1_CACHE_TTL, drafts)
        _store.move_to_end(key)
        while len(_store) > max(1, settings.STEP1_CACHE_MAX_SIZE):
            _store.popitem(last=False)


def clear() -> None:
    with _lock:
        _store.clear()
