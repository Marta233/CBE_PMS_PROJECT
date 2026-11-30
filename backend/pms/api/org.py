"""Org dropdown data: the division / department / unit tree and the job titles that have a JD."""
from __future__ import annotations

from fastapi import APIRouter

from pms import settings
from pms.ingestion import knowledge_base
from pms.ingestion.common import registry

router = APIRouter(tags=["org"])

_jd_cache: dict = {"mtime": None, "rows": []}


@router.get("/org")
def org_tree():
    return {"divisions": registry.list_tree()}


def _placed(meta: dict) -> dict:
    """The JD's division / department / unit in registry spelling, so its titles appear
    under the names the dropdowns show. Loaders store names as the file wrote them
    ('Mobile &Internet Banking', 'Director Card Banking')."""
    r = registry.resolve(meta.get("division"), meta.get("department"), meta.get("unit"), trust_unit=True)
    if r.department and not r.problems:
        return {**meta, "division": r.division, "department": r.department, "unit": r.unit}
    # A department-level JD whose department name landed in the unit field.
    dept = registry.canon_department(meta.get("unit"), r.division or None) if not meta.get("department") else None
    if dept:
        return {**meta, "division": r.division or registry.division_of_department(dept) or "",
                "department": dept, "unit": ""}
    return meta


def _jd_rows() -> list[dict]:
    """JD metadata from knowledge_base.json, re-read only when the file changes."""
    path = settings.KNOWLEDGE_BASE_FILE
    mtime = path.stat().st_mtime if path.exists() else None
    if mtime != _jd_cache["mtime"]:
        rows = []
        for doc in knowledge_base.load(path):
            meta = doc.get("metadata") or {}
            if meta.get("source") == "JD" and meta.get("job_title"):
                rows.append(_placed(meta))
        _jd_cache.update(mtime=mtime, rows=rows)
    return _jd_cache["rows"]


@router.get("/org/job-titles")
def job_titles(division: str, department: str = "", unit: str = ""):
    """Titles with an uploaded JD at exactly this level.

    With a unit: the unit's positions. Without one: the department-level positions
    (e.g. the Director), i.e. JDs that name the department but no unit.
    """
    key = registry.loose_key
    titles: dict[str, set] = {}
    for m in _jd_rows():
        if key(m.get("division")) != key(division):
            continue
        if key(m.get("department")) != key(department) or key(m.get("unit")) != key(unit):
            continue
        titles.setdefault(m["job_title"].strip(), set()).add(str(m.get("job_grade") or "").strip())
    return {
        "titles": [
            {"title": t, "grades": sorted(g for g in grades if g)}
            for t, grades in sorted(titles.items(), key=lambda kv: kv[0].lower())
        ]
    }
