"""knowledge_base.json persistence and the BSC FAISS index built from it."""
from __future__ import annotations

import json
import logging
import math
import shutil
from pathlib import Path
from typing import Any

from pms import settings

logger = logging.getLogger("pms.ingest")


class KnowledgeBaseUnreadable(Exception):
    """knowledge_base.json exists but cannot be parsed; refuse to overwrite it."""


def _json_safe(obj: Any) -> Any:
    """Make pandas / numpy values JSON-serialisable (NaN and inf become null)."""
    if isinstance(obj, dict):
        return {k: _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_json_safe(v) for v in obj]
    if isinstance(obj, float):
        return None if math.isnan(obj) or math.isinf(obj) else obj
    if isinstance(obj, (str, int, bool)) or obj is None:
        return obj
    if hasattr(obj, "item"):           # numpy scalar
        return _json_safe(obj.item())
    if hasattr(obj, "tolist"):         # numpy array
        return _json_safe(obj.tolist())
    if hasattr(obj, "isoformat"):      # pandas / datetime timestamp
        return obj.isoformat()
    return str(obj)


def load(path: Path = settings.KNOWLEDGE_BASE_FILE) -> list[dict]:
    if not path.exists() or path.stat().st_size == 0:
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise KnowledgeBaseUnreadable(str(exc)) from exc
    if not isinstance(data, list):
        raise KnowledgeBaseUnreadable("top-level JSON is not a list")
    return data


def save(docs: list[dict], path: Path = settings.KNOWLEDGE_BASE_FILE) -> None:
    """Write fully to a temp file, keep a .bak of the previous version, then swap in."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(_json_safe(docs), indent=2, ensure_ascii=False), encoding="utf-8")
    if path.exists():
        shutil.copy2(path, path.with_suffix(".json.bak"))
    tmp.replace(path)


def dedup_key(doc: dict) -> tuple:
    """Identity used when a re-upload replaces older chunks.

    BSC, JD, and LOS replace by (source, division).
    Work plans replace by (source, department, fiscal year, unit).
    """
    meta = doc.get("metadata", {})
    source = meta.get("source")
    if source == "WorkPlan":
        return (source, meta.get("department"), meta.get("fiscal_year"), meta.get("unit"))
    return (source, meta.get("division"))


def merge(existing: list, new_docs: list) -> tuple[list, int]:
    """Drop chunks the upload replaces, then append the new documents.

    A work plan stored with a blank department can never match a query, and its
    key differs from the corrected plan. Re-uploading the same fiscal year and
    unit replaces that stale chunk too.
    """
    new_keys = {dedup_key(doc) for doc in new_docs if isinstance(doc, dict)}
    new_wp_slots = {
        (doc["metadata"].get("fiscal_year"), doc["metadata"].get("unit"))
        for doc in new_docs
        if isinstance(doc, dict) and doc.get("metadata", {}).get("source") == "WorkPlan"
    }

    def _is_stale_blank_wp(doc: dict) -> bool:
        meta = doc.get("metadata", {})
        return (
            meta.get("source") == "WorkPlan"
            and not str(meta.get("department") or "").strip()
            and (meta.get("fiscal_year"), meta.get("unit")) in new_wp_slots
        )

    kept = [doc for doc in existing
            if dedup_key(doc) not in new_keys and not _is_stale_blank_wp(doc)]
    return kept + new_docs, len(existing) - len(kept)


def _swap_in(staging: Path, live: Path) -> None:
    """Replace `live` with `staging`; the old index is removed only after the swap."""
    backup = live.with_name(live.name + ".bak")
    shutil.rmtree(backup, ignore_errors=True)
    if live.exists():
        live.rename(backup)
    try:
        staging.rename(live)
    except Exception:
        if backup.exists() and not live.exists():
            backup.rename(live)
        raise
    shutil.rmtree(backup, ignore_errors=True)


def rebuild_bsc_index(docs: list[dict], index_path: Path = settings.FAISS_INDEX_PATH) -> str:
    """Rebuild the BSC FAISS index in a staging dir and swap it in only after it saved."""
    from langchain_core.documents import Document

    from pms.retrieval.embedder import PMSVectorStore

    bsc = [
        Document(page_content=d["text"], metadata=d.get("metadata", {}))
        for d in docs
        if isinstance(d, dict) and d.get("metadata", {}).get("source") == "BSC"
    ]
    if not bsc:
        return "No BSC documents in the knowledge base — FAISS index not built"

    staging = index_path.with_name(index_path.name + ".staging")
    shutil.rmtree(staging, ignore_errors=True)
    index_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        store = PMSVectorStore(embedding_model=settings.EMBEDDING_MODEL, index_path=staging)
        store.create_vectorstore(bsc)
        store.save_vectorstore()
        vectors = store.vectorstore.index.ntotal
        _swap_in(staging, index_path)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    msg = f"FAISS rebuilt with {vectors} BSC vectors"
    logger.info(msg)
    return msg
