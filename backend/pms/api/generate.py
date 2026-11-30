"""
POST /api/generate      — employee form -> queued 3-step objective generation (202 + job id)
GET  /api/jobs/{job_id} — poll a generation job
POST /api/reload-index  — force the retrieval index to reload from disk
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from pms import jobs
from pms.jobs import JobStatus
from pms.llm.client import LLMUnavailableError, check_llm_available
from pms.llm.pipeline import generate_objectives
from pms.llm.sanitize import sanitize_user_field
from pms.retrieval import service as retrieval

logger = logging.getLogger("pms.generate")
router = APIRouter(tags=["generation"])

CONTACT_PMS = "Please reach out to the PMS team to resolve this issue."


# ── Schemas ──────────────────────────────────────────────────────────────────
class GenerateRequest(BaseModel):
    division: str = Field(..., examples=["Digital Banking"])
    department: str = Field(..., examples=["Mobile & Internet Banking"])
    unit: str = Field(..., examples=["Internet Banking Business"])
    job_title: str = Field(..., examples=["Senior Digital Banking Officer"])
    job_grade: str = Field(..., examples=["13"])
    num_objectives: int = Field(default=5, ge=2, le=10)
    employee_id: str | None = Field(
        default=None, description="Optional HR employee ID for deterministic regeneration",
    )
    fiscal_year: int | None = Field(
        default=None, description="Planning fiscal year (defaults to the current calendar year)",
    )
    continue_without_work_plan: bool = Field(
        default=False, description="Proceed when no work plan is stored for this unit",
    )

    def query(self) -> str:
        return "\n".join(
            f"{label}: {sanitize_user_field(value)}"
            for label, value in (
                ("Division", self.division),
                ("Department", self.department),
                ("Unit", self.unit),
                ("Job Title", self.job_title),
                ("Job Grade", self.job_grade),
            )
        )


class AppraisalLogic(BaseModel):
    rating_5: str
    rating_4: str
    rating_3: str
    rating_2: str
    rating_1: str


class Objective(BaseModel):
    objective: str
    measure: str
    target: str
    weight_percent: float
    category: str
    tracking_source: str
    time_frame: str
    source: str = "LLM Generated"
    bsc_kpi: str | None = None
    bsc_strategic_objective: str | None = None
    los_alignment: str | None = None
    appraisal_logic: AppraisalLogic | None = None


class GenerateResponse(BaseModel):
    employee_profile: dict
    objectives: list[Objective]
    total_weight: float
    pipeline_meta: dict | None = None


class JobAcceptedResponse(BaseModel):
    job_id: str
    status: str = JobStatus.QUEUED.value
    poll_url: str
    message: str = "Generation queued. Poll poll_url until status is completed."


class JobStatusResponse(BaseModel):
    job_id: str
    status: str
    result: GenerateResponse | None = None
    partial_result: GenerateResponse | None = None
    progress: dict | None = None
    error: str | None = None
    detail: dict | None = None


# ── Retrieval gates ──────────────────────────────────────────────────────────
def _require_context(req: GenerateRequest, ctx: retrieval.RetrievedContext) -> None:
    """Refuse to generate when the documents the prompts depend on are missing."""
    failed, messages = [], []
    if ctx.result.jd_doc is None:
        failed.append("job_description")
        messages.append(
            f'"{sanitize_user_field(req.job_title)}" does not have a job description '
            f"in the system. {CONTACT_PMS}"
        )
    if not ctx.result.bsc_docs or not ctx.bsc_context.strip():
        failed.append("bsc")
        messages.append(
            "No Balanced Scorecard (BSC) documents were found for your division/department. "
            + CONTACT_PMS
        )
    if failed:
        raise HTTPException(422, detail={
            "error": "retrieval_incomplete",
            "failed": failed,
            "message": " ".join(messages),
            "job_title": sanitize_user_field(req.job_title),
        })
    if not ctx.result.work_plan_docs and not req.continue_without_work_plan:
        raise HTTPException(422, detail={
            "error": "work_plan_missing",
            "continue_allowed": True,
            "message": (
                "Generation would be better if a work plan were attached for this unit. "
                "You can continue without one."
            ),
        })


# ── Routes ───────────────────────────────────────────────────────────────────
@router.post("/generate", status_code=202, response_model=JobAcceptedResponse)
def generate(req: GenerateRequest):
    query = req.query()
    try:
        ctx = retrieval.retrieve(query)
    except retrieval.KnowledgeBaseMissing as exc:
        raise HTTPException(503, detail=str(exc)) from exc
    _require_context(req, ctx)

    try:
        check_llm_available()
    except LLMUnavailableError as exc:
        raise HTTPException(503, detail={"error": "llm_unavailable", "message": str(exc)}) from exc

    context = {"query": query, **ctx.as_pipeline_context()}
    if req.employee_id:
        context["employee_id"] = sanitize_user_field(req.employee_id)
    if req.fiscal_year is not None:
        context["fiscal_year"] = req.fiscal_year

    job_id = jobs.submit(
        lambda progress: generate_objectives(context, req.num_objectives,
                                             progress_callback=progress)
    )
    logger.info("Queued generation job %s for %s", job_id, req.job_title)
    return JobAcceptedResponse(job_id=job_id, poll_url=f"/api/jobs/{job_id}")


def _as_response(data: dict | None) -> GenerateResponse | None:
    if not data:
        return None
    try:
        return GenerateResponse(**data)
    except Exception:
        logger.exception("Stored job result does not match GenerateResponse")
        return None


@router.get("/jobs/{job_id}", response_model=JobStatusResponse)
def get_generation_job(job_id: str):
    job = jobs.get_job(job_id)
    if job is None:
        raise HTTPException(404, detail={"error": "job_not_found", "message": "Job not found."})

    out = JobStatusResponse(
        job_id=job_id,
        status=job.get("status", JobStatus.QUEUED.value),
        partial_result=_as_response(job.get("partial_result")),
        progress=job.get("progress") if isinstance(job.get("progress"), dict) else None,
    )
    if out.status == JobStatus.COMPLETED.value:
        out.result = _as_response(job.get("result"))
        if out.result is None:
            out.status, out.error = JobStatus.FAILED.value, "Response validation failed"
    if out.status == JobStatus.FAILED.value and out.error is None:
        out.error, out.detail = job.get("error"), job.get("detail")
    return out


@router.post("/reload-index")
def reload_index():
    """The index reloads by itself when its files change; this forces it."""
    retrieval.reset()
    return {"status": "ok", "detail": "Retrieval index cleared. The next request reloads it."}
