"""Append-only LLM request timing log (one pipe-separated line per request)."""
from __future__ import annotations

import logging
from datetime import datetime
from functools import lru_cache

from pms import settings

_HEADER = (
    "# timestamp | model | label | status | duration | "
    "system_chars | user_chars | response_chars | error"
)


@lru_cache(maxsize=1)
def _perf_logger() -> logging.Logger:
    path = settings.LLM_PERF_LOG_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    write_header = not path.exists() or path.stat().st_size == 0

    logger = logging.getLogger("pms.llm.performance")
    logger.setLevel(logging.INFO)
    logger.propagate = False
    handler = logging.FileHandler(path, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)
    if write_header:
        logger.info(_HEADER)
    return logger


def log_llm_request(
    *,
    model: str,
    label: str,
    status: str,
    duration_seconds: float,
    system_chars: int = 0,
    user_chars: int = 0,
    response_chars: int = 0,
    error: str | None = None,
) -> None:
    row = " | ".join([
        datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        model,
        label or "-",
        status,
        f"{duration_seconds:.2f}s",
        str(system_chars),
        str(user_chars),
        str(response_chars),
        (error or "-").replace("\n", " ")[:200],
    ])
    _perf_logger().info(row)
