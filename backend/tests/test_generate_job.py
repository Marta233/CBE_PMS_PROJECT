"""Generation job runner and the poll endpoint, without calling the LLM."""
from __future__ import annotations

import json
import threading

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from pms import jobs
from pms.api.generate import router as generate_router
from pms.jobs import JobStatus
from pms.llm.client import LLMTimeoutError, LLMUnavailableError


@pytest.fixture(autouse=True)
def _isolated_jobs():
    jobs._jobs.clear()
    yield
    jobs._jobs.clear()


def _completed_result() -> dict:
    return {
        "employee_profile": {"job_title": "Digital Banking Officer"},
        "objectives": [
            {
                "objective": "Grow active agents",
                "measure": "Active agents",
                "target": "500",
                "weight_percent": 100,
                "category": "Major",
                "tracking_source": "MIS",
                "time_frame": "Quarter",
            }
        ],
        "total_weight": 100,
        "pipeline_meta": {"warnings": []},
    }


def _wait(job_id: str, timeout: float = 5.0) -> dict:
    done = threading.Event()
    for _ in range(int(timeout / 0.02)):
        job = jobs.get_job(job_id)
        if job and job["status"] in (JobStatus.COMPLETED.value, JobStatus.FAILED.value):
            return job
        done.wait(0.02)
    raise AssertionError(f"job {job_id} did not finish")


def test_job_moves_from_queued_to_completed_with_progress():
    release = threading.Event()

    def run(progress):
        progress({"stage": "step1_draft", "message": "drafts", "partial_result": {"x": 1}})
        release.wait(2)
        return _completed_result()

    job_id = jobs.submit(run)
    assert jobs.get_job(job_id)["status"] in (JobStatus.QUEUED.value, JobStatus.RUNNING.value)
    release.set()
    stored = _wait(job_id)
    assert stored["status"] == JobStatus.COMPLETED.value
    assert stored["result"]["total_weight"] == 100
    assert stored["progress"] == {"stage": "step1_draft", "message": "drafts"}
    assert jobs.get_job("missing") is None


def test_failed_job_keeps_error_and_detail():
    def run(progress):
        raise LLMUnavailableError("LLM unavailable")

    stored = _wait(jobs.submit(run))
    assert stored["status"] == JobStatus.FAILED.value
    assert stored["error"] == "LLM unavailable"
    assert stored["detail"]["error"] == "llm_unavailable"


@pytest.mark.parametrize("exc, status, code", [
    (LLMTimeoutError("slow"), 504, "llm_timeout"),
    (LLMUnavailableError("down"), 503, "llm_unavailable"),
    (json.JSONDecodeError("bad", "{", 0), 502, "invalid_json"),
    (ValueError("Step 2 schema invalid: x"), 502, "pipeline_error"),
    (RuntimeError("boom"), 502, "pipeline_error"),
])
def test_classify_failure_maps_every_error(exc, status, code):
    failure = jobs.classify_failure(exc)
    assert failure.status_code == status
    assert failure.detail["error"] == code


def test_classify_failure_keeps_structured_validation_errors():
    detail = {"validation_errors": [{"field": "target"}]}
    failure = jobs.classify_failure(ValueError(json.dumps(detail)))
    assert failure.message == "Validation failed"
    assert failure.detail == detail


def test_poll_endpoint_returns_completed_failed_and_missing_jobs():
    app = FastAPI()
    app.include_router(generate_router, prefix="/api")
    client = TestClient(app)

    completed_id = jobs.submit(lambda progress: _completed_result())
    _wait(completed_id)
    body = client.get(f"/api/jobs/{completed_id}").json()
    assert body["status"] == "completed"
    assert body["result"]["objectives"][0]["objective"] == "Grow active agents"
    assert body["result"]["total_weight"] == 100

    def fail(progress):
        raise json.JSONDecodeError("bad", "{", 0)

    failed_id = jobs.submit(fail)
    _wait(failed_id)
    failed = client.get(f"/api/jobs/{failed_id}").json()
    assert failed["status"] == "failed"
    assert failed["error"].startswith("LLM returned invalid JSON")
    assert failed["detail"]["error"] == "invalid_json"

    missing = client.get("/api/jobs/does-not-exist")
    assert missing.status_code == 404
    assert missing.json()["detail"]["error"] == "job_not_found"
