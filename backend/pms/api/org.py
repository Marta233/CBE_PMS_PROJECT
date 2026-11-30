"""GET /api/org — division / department / unit tree for dropdowns (from org_registry.json)."""
from fastapi import APIRouter

from pms.ingestion.common import registry

router = APIRouter(tags=["org"])


@router.get("/org")
def org_tree():
    return {"divisions": registry.list_tree()}
