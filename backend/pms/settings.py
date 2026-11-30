"""Runtime settings. Every value can be overridden with an environment variable."""
from __future__ import annotations

import os
from pathlib import Path


def _env(name: str, default: str) -> str:
    return os.getenv(name, default).strip() or default


# ── Storage ──────────────────────────────────────────────────────────────────
DATA_DIR = Path(_env("PMS_DATA_DIR", str(Path(__file__).resolve().parents[1] / "data")))
DOCS_DIR = DATA_DIR / "documents"
UPLOAD_DIR = DATA_DIR / "uploads"
KNOWLEDGE_BASE_FILE = DOCS_DIR / "knowledge_base.json"
FAISS_INDEX_PATH = DATA_DIR / "vectorstore" / "bsc_faiss_index"
LLM_PERF_LOG_PATH = DATA_DIR / "logs" / "llm_performance.log"

# ── Process role ─────────────────────────────────────────────────────────────
# all    — one process serves every route (local development)
# api    — generation, jobs, status (Docker)
# ingest — uploads only, isolated so a crashing parser cannot take generation down
APP_ROLE = _env("PMS_APP_ROLE", "all").lower()

# ── Retrieval ────────────────────────────────────────────────────────────────
EMBEDDING_MODEL = _env("PMS_EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5")

# ── LLM ──────────────────────────────────────────────────────────────────────
# Any OpenAI-compatible server works: Ollama, LM Studio, llama.cpp, MLX, vLLM.
LLM_BASE_URL = _env("PMS_LLM_BASE_URL", "http://localhost:11434/v1").rstrip("/")
LLM_MODEL = _env("PMS_LLM_MODEL", "qwen3:4b")
LLM_API_KEY = _env("PMS_LLM_API_KEY", "not-needed")
LLM_TIMEOUT_SECONDS = float(_env("PMS_LLM_TIMEOUT", "600"))
# Hybrid reasoning models (Qwen3, gpt-oss) think before answering. With thinking on,
# qwen3:4b spent the whole token budget reasoning and returned empty JSON; "none" answers
# in seconds. Set to "" for a model without a reasoning mode if its server rejects the field.
LLM_REASONING_EFFORT = os.getenv("PMS_LLM_REASONING_EFFORT", "none").strip()

# ── Generation jobs ──────────────────────────────────────────────────────────
# One local model serves one request at a time; more workers only queue on the GPU.
GENERATION_WORKERS = max(1, int(_env("PMS_GENERATION_WORKERS", "1")))
JOB_RESULT_TTL = int(_env("PMS_JOB_RESULT_TTL", str(3600)))
STEP1_CACHE_TTL = int(_env("PMS_STEP1_CACHE_TTL", str(24 * 3600)))
STEP1_CACHE_MAX_SIZE = int(_env("PMS_STEP1_CACHE_MAX_SIZE", "128"))

# ── Uploads ──────────────────────────────────────────────────────────────────
MAX_UPLOAD_MB = float(_env("PMS_MAX_UPLOAD_MB", "20"))

# ── CORS ─────────────────────────────────────────────────────────────────────
CORS_ORIGINS = [o.strip() for o in _env("PMS_CORS_ORIGINS", "*").split(",") if o.strip()]


def ensure_dirs() -> None:
    for d in (DOCS_DIR, UPLOAD_DIR, FAISS_INDEX_PATH.parent, LLM_PERF_LOG_PATH.parent):
        d.mkdir(parents=True, exist_ok=True)
