"""CBE PMS API.

    uvicorn pms.main:app --reload          # from backend/
    http://localhost:8000/docs

PMS_APP_ROLE picks the routes: all (default), api (generation), ingest (uploads only).
"""
from __future__ import annotations

import logging
import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from pms import settings

os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_VERBOSITY", "error")
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-7s  %(name)s  %(message)s",
    datefmt="%H:%M:%S",
)
for noisy in ("sentence_transformers", "transformers", "huggingface_hub", "httpx", "faiss"):
    logging.getLogger(noisy).setLevel(logging.WARNING)

ROLES = {"all", "api", "ingest"}
if settings.APP_ROLE not in ROLES:
    raise RuntimeError(f"PMS_APP_ROLE must be one of {sorted(ROLES)} (got {settings.APP_ROLE!r})")


def create_app(role: str = settings.APP_ROLE) -> FastAPI:
    from pms.api import org, status

    settings.ensure_dirs()
    app = FastAPI(
        title="CBE PMS API",
        description=f"Commercial Bank of Ethiopia — Performance Management System (role: `{role}`)",
        version="2.1.0",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(org.router, prefix="/api")
    app.include_router(status.router, prefix="/api")
    if role in {"all", "ingest"}:
        from pms.api import ingest
        app.include_router(ingest.router, prefix="/api")
    if role in {"all", "api"}:
        from pms.api import generate
        app.include_router(generate.router, prefix="/api")
    return app


app = create_app()
