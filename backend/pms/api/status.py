"""GET /api/health and GET /api/status (document counts + index state)."""
from __future__ import annotations

from collections import Counter

from fastapi import APIRouter
from pydantic import BaseModel

from pms import settings
from pms.ingestion import knowledge_base as kb

router = APIRouter(tags=["health"])

SOURCES = ("BSC", "JD", "LOS", "WorkPlan")


class StatusResult(BaseModel):
    status: str
    knowledge_base_docs: int
    document_counts: dict[str, int]
    index_exists: bool


@router.get("/health")
def health():
    return {"status": "ok", "role": settings.APP_ROLE}


@router.get("/status", response_model=StatusResult)
def get_status():
    try:
        docs = kb.load()
        total = len(docs)
    except kb.KnowledgeBaseUnreadable:
        docs, total = [], -1
    counts = Counter(d.get("metadata", {}).get("source", "") for d in docs)
    return StatusResult(
        status="ok",
        knowledge_base_docs=total,
        document_counts={s: counts.get(s, 0) for s in SOURCES},
        index_exists=settings.FAISS_INDEX_PATH.exists(),
    )
