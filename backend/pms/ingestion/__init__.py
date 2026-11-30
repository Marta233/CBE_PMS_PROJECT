"""Document ingestion: parse an uploaded BSC / JD / LOS / Work Plan file into
{text, metadata} documents, then merge them into the knowledge base."""
from __future__ import annotations

from pathlib import Path
from typing import Literal

DocType = Literal["BSC", "JD", "LOS", "WP"]

# Extensions each document type accepts.
ACCEPTED_EXTENSIONS: dict[str, tuple[str, ...]] = {
    "BSC": (".xlsx", ".xls", ".csv", ".pdf"),
    "JD": (".pdf", ".docx", ".doc", ".txt"),
    "LOS": (".xlsx", ".xls", ".csv", ".pdf"),
    "WP": (".docx", ".doc"),
}


def parse(doc_type: str, file_path: Path) -> list[dict]:
    """Run the loader for `doc_type` on one file."""
    if doc_type == "BSC":
        from .bsc import run
    elif doc_type == "JD":
        from .jd import run
    elif doc_type == "LOS":
        from .los import run
    elif doc_type == "WP":
        from .work_plan import run
    else:
        raise ValueError(f"Unknown doc_type: {doc_type}")
    return run(Path(file_path))
