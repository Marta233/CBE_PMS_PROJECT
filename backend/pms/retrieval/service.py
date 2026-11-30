"""Retrieval for one employee: JD, BSC, LOS and Work Plan context from the knowledge base.

The extractor (knowledge base + FAISS index + embedding model) is built once per process
and rebuilt automatically when the ingest process rewrites either file.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from threading import Lock

from langchain_core.documents import Document

from pms import settings

from .embedder import PMSVectorStore
from .extractor import ExtractionResult, QueryExtractor, _get_meta, _get_text, load_knowledge_base

logger = logging.getLogger("pms.retrieval")


class KnowledgeBaseMissing(Exception):
    """No documents have been ingested yet."""


@dataclass
class RetrievedContext:
    result: ExtractionResult
    jd_context: str
    bsc_context: str
    los_context: str
    work_plan_context: str

    def as_pipeline_context(self) -> dict[str, str]:
        return {
            "jd_context": self.jd_context,
            "bsc_context": self.bsc_context,
            "los_context": self.los_context,
            "work_plan_context": self.work_plan_context,
        }


_lock = Lock()
_extractor: QueryExtractor | None = None
_built_from: tuple[float, float] | None = None


def _source_stamp() -> tuple[float, float]:
    kb = settings.KNOWLEDGE_BASE_FILE
    index = settings.FAISS_INDEX_PATH / "index.faiss"
    return (
        kb.stat().st_mtime if kb.exists() else 0.0,
        index.stat().st_mtime if index.exists() else 0.0,
    )


def _build() -> QueryExtractor:
    if not settings.KNOWLEDGE_BASE_FILE.exists():
        raise KnowledgeBaseMissing(
            "Knowledge base not found. Ingest at least one BSC, JD, and LOS file first."
        )
    bsc_docs, jd_docs, los_docs, work_plan_docs = load_knowledge_base(settings.KNOWLEDGE_BASE_FILE)
    store = PMSVectorStore(settings.EMBEDDING_MODEL, settings.FAISS_INDEX_PATH)
    if settings.FAISS_INDEX_PATH.exists():
        store.load_vectorstore()
    elif bsc_docs:
        logger.warning("FAISS index missing — building it from the knowledge base")
        store.create_vectorstore(
            [Document(page_content=d.page_content, metadata=d.metadata) for d in bsc_docs]
        )
        store.save_vectorstore()
    return QueryExtractor(
        los_docs=los_docs, jd_docs=jd_docs, bsc_vectorstore=store, work_plan_docs=work_plan_docs,
    )


def get_extractor() -> QueryExtractor:
    global _extractor, _built_from
    with _lock:
        stamp = _source_stamp()
        if _extractor is None or stamp != _built_from:
            if _extractor is not None:
                logger.info("Knowledge base changed on disk — reloading retrieval index")
            _extractor = _build()
            _built_from = stamp
        return _extractor


def reset() -> None:
    global _extractor, _built_from
    with _lock:
        _extractor, _built_from = None, None


def retrieve(query: str, bsc_k: int = 5) -> RetrievedContext:
    result = get_extractor().extract(query, bsc_k=bsc_k)
    work_plan_parts = []
    for doc in result.work_plan_docs:
        unit = _get_meta(doc).get("unit", "")
        body = _get_text(doc)
        work_plan_parts.append(f"Unit: {unit}\n{body}" if unit else body)
    ctx = RetrievedContext(
        result=result,
        jd_context=_get_text(result.jd_doc) if result.jd_doc else "",
        bsc_context="\n\n".join(_get_text(d) for d in result.bsc_docs),
        los_context="\n\n".join(_get_text(d) for d in result.los_docs),
        work_plan_context="\n\n".join(work_plan_parts),
    )
    logger.info(
        "Retrieved division=%s department=%s unit=%s | JD=%s BSC=%d LOS=%d WorkPlan=%d",
        result.detected_division, result.detected_department_name, result.detected_unit,
        "yes" if result.jd_doc else "no",
        len(result.bsc_docs), len(result.los_docs), len(result.work_plan_docs),
    )
    return ctx
