"""Work Plan ingestion — run(file_path) -> list of {text, metadata} documents."""
from pathlib import Path
from typing import Any, Dict, List

from .config import QUARTER_LABELS, QUARTER_NUMBERS
from .loader import WorkPlanLoader

_LOADER_CONFIG = {
    "QUARTER_LABELS": QUARTER_LABELS,
    "QUARTER_NUMBERS": QUARTER_NUMBERS,
}


def run(file_path: Path) -> List[Dict[str, Any]]:
    """
    Parse one Work Plan docx into embedding-ready YEARLY objective
    documents (one per Division Objective + Unit, spanning Q1-Q4).
    Matches bsc/jd/los's run(file_path) -> list[dict] contract exactly,
    so ingest.py's dispatch table treats WP identically to the other
    three sources.
    """
    ext = Path(file_path).suffix.lower()
    if ext not in (".docx", ".doc"):
        raise ValueError(f"Unsupported Work Plan file type '{ext}' — expected .docx")

    loader = WorkPlanLoader(Path(file_path), config=_LOADER_CONFIG)
    loader.load().clean()
    return loader.to_documents()