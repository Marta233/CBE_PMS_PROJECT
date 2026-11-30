"""Background generation jobs.

A local model answers one request at a time, so a small in-process thread pool is the
whole queue: POST /api/generate submits, GET /api/jobs/{id} polls. Jobs live in memory
and expire after PMS_JOB_RESULT_TTL seconds; a restart drops them.
"""
from __future__ import annotations

import json
import logging
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from enum import Enum
from threading import Lock
from typing import Any, Callable

from pms import settings
from pms.llm.client import LLMTimeoutError, LLMUnavailableError

logger = logging.getLogger("pms.jobs")


class JobStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"


class PipelineFailure(Exception):
    """A generation failure translated into an API error code and HTTP status."""

    def __init__(self, status_code: int, message: str, detail: dict[str, Any]):
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.detail = detail


def classify_failure(exc: Exception) -> PipelineFailure:
    """Map any pipeline exception to (HTTP status, message, detail). Used by sync and async paths."""
    if isinstance(exc, LLMTimeoutError):
        return PipelineFailure(504, str(exc), {"error": "llm_timeout", "message": str(exc)})
    if isinstance(exc, LLMUnavailableError):
        return PipelineFailure(503, str(exc), {"error": "llm_unavailable", "message": str(exc)})
    if isinstance(exc, json.JSONDecodeError):
        msg = f"LLM returned invalid JSON after retries: {exc}"
        return PipelineFailure(502, msg, {"error": "invalid_json", "message": msg})
    if isinstance(exc, ValueError):
        try:
            parsed = json.loads(str(exc))
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, dict):
            return PipelineFailure(502, "Validation failed", parsed)
        return PipelineFailure(502, str(exc), {"error": "pipeline_error", "message": str(exc)})
    logger.exception("Unexpected generation failure")
    msg = f"Pipeline error: {exc}"
    return PipelineFailure(502, msg, {"error": "pipeline_error", "message": msg})


_jobs: dict[str, dict[str, Any]] = {}
_lock = Lock()
_executor = ThreadPoolExecutor(max_workers=settings.GENERATION_WORKERS, thread_name_prefix="gen")


def _expire_old() -> None:
    cutoff = time.time() - settings.JOB_RESULT_TTL
    for job_id in [j for j, job in _jobs.items() if job["updated_at"] < cutoff]:
        del _jobs[job_id]


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        return dict(job) if job else None


def update_job(job_id: str, **fields: Any) -> None:
    with _lock:
        job = _jobs.setdefault(job_id, {"job_id": job_id, "created_at": time.time()})
        job.update(fields, updated_at=time.time())


def submit(run: Callable[[Callable[[dict], None]], dict]) -> str:
    """Queue `run(progress_callback) -> result` and return the new job id."""
    job_id = uuid.uuid4().hex
    with _lock:
        _expire_old()
    update_job(job_id, status=JobStatus.QUEUED.value)

    def _progress(update: dict) -> None:
        update_job(
            job_id,
            status=JobStatus.RUNNING.value,
            progress={"stage": update.get("stage"), "message": update.get("message")},
            partial_result=update.get("partial_result"),
        )

    def _work() -> None:
        update_job(job_id, status=JobStatus.RUNNING.value)
        try:
            update_job(job_id, status=JobStatus.COMPLETED.value, result=run(_progress))
        except Exception as exc:
            failure = classify_failure(exc)
            update_job(job_id, status=JobStatus.FAILED.value,
                       error=failure.message, detail=failure.detail)

    _executor.submit(_work)
    return job_id
