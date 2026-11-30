"""POST /api/ingest — parse one uploaded file and merge its documents into the knowledge base."""
from __future__ import annotations

import logging
import uuid
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from pms import ingestion, settings
from pms.ingestion import knowledge_base as kb
from pms.ingestion.common.upload_guard import (
    UploadRejected,
    check_archive_safety,
    check_signature,
    read_capped,
)

logger = logging.getLogger("pms.ingest")
router = APIRouter(tags=["ingestion"])


class IngestResult(BaseModel):
    filename: str
    doc_type: str
    chunks: int
    status: str
    detail: str = ""
    vectorstore_updated: bool = False


def _process(doc_type: str, file_path: Path) -> tuple[int, int, int, str, bool]:
    """Parse, merge and persist. Blocking work, run off the event loop."""
    new_docs = ingestion.parse(doc_type, file_path)
    if not new_docs:
        raise HTTPException(422, detail="Pipeline produced 0 documents. Check file format.")

    try:
        existing = kb.load()
    except kb.KnowledgeBaseUnreadable as exc:
        # Falling back to [] would overwrite the whole knowledge base with this one upload.
        raise HTTPException(500, detail=(
            f"knowledge_base.json exists but could not be read ({exc}). "
            "Refusing to overwrite it. Fix or restore the file, then retry."
        )) from exc

    merged, removed = kb.merge(existing, new_docs)
    kb.save(merged)
    logger.info("Knowledge base updated — removed=%d added=%d total=%d",
                removed, len(new_docs), len(merged))

    note, rebuilt = "", False
    if doc_type == "BSC":
        try:
            note = kb.rebuild_bsc_index(merged)
            rebuilt = note.startswith("FAISS rebuilt")
        except Exception as exc:
            logger.exception("BSC FAISS rebuild failed")
            note = f"FAISS rebuild failed: {exc}"
    return len(new_docs), removed, len(merged), note, rebuilt


@router.post("/ingest", response_model=IngestResult)
async def ingest_file(
    file: UploadFile = File(...),
    doc_type: ingestion.DocType = Form(...),
):
    suffix = Path(file.filename or "").suffix.lower()
    allowed = ingestion.ACCEPTED_EXTENSIONS[doc_type]
    if suffix not in allowed:
        raise HTTPException(415, detail=f"'{suffix}' not accepted for {doc_type}. Use: {', '.join(allowed)}")

    try:
        data = await read_capped(file)
        check_signature(suffix, data)
        check_archive_safety(suffix, data)
    except UploadRejected as exc:
        raise HTTPException(exc.status_code, detail=exc.message) from exc

    settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    temp_path = settings.UPLOAD_DIR / f"{doc_type}_{uuid.uuid4().hex}{suffix}"
    temp_path.write_bytes(data)
    try:
        added, removed, total, note, rebuilt = await run_in_threadpool(_process, doc_type, temp_path)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Pipeline error [%s]", doc_type)
        raise HTTPException(422, detail=f"Pipeline failed: {exc}") from exc
    finally:
        temp_path.unlink(missing_ok=True)

    detail = f"Removed {removed} old chunks, added {added} new chunks ({total} total in knowledge base)"
    return IngestResult(
        filename=file.filename or temp_path.name,
        doc_type=doc_type,
        chunks=added,
        status="success",
        detail=f"{detail} | {note}" if note else detail,
        vectorstore_updated=rebuilt,
    )
