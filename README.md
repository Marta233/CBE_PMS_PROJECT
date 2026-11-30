# CBE PMS — SMART Objective Generator

Drafts SMART performance objectives for an employee from four document types the bank
already has: the Balanced Scorecard (BSC), Job Descriptions (JD), Line of Sight (LOS), and
unit Work Plans. A local LLM runs three steps: draft → measures/weights → appraisal logic.

```
backend/            FastAPI app (Python package `pms`)
  pms/
    main.py         app factory; PMS_APP_ROLE = all | api | ingest
    settings.py     every setting, overridable by PMS_* env vars
    api/            HTTP routes: generate, ingest, status, org
    ingestion/      BSC / JD / LOS / Work Plan parsers, org registry, knowledge base
    retrieval/      embeddings + FAISS + per-employee context retrieval
    llm/            OpenAI-compatible client, 3-step pipeline, prompts, validators
    jobs.py         in-process background generation jobs
  tests/
frontend/           React + Vite + Tailwind SPA (nginx in Docker)
docs/               source policy document
```

## 1. Model server

The model runs outside Docker, directly on the host, so it can use the GPU. Install
[Ollama](https://ollama.com/download), then:

```bash
ollama pull qwen3:4b            # 2.5 GB, good for development
# ollama pull qwen3.6:35b-a3b   # 23 GB, much better output
```

Any OpenAI-compatible server works instead (LM Studio, llama.cpp, vLLM). Point
`PMS_LLM_BASE_URL` at its `/v1` URL and set `PMS_LLM_MODEL`.

## 2a. Run locally (development)

```bash
cd backend
uv venv && uv pip install -r requirements-dev.txt
.venv/bin/uvicorn pms.main:app --reload          # http://localhost:8000/docs

cd ../frontend
npm install && npm run dev                       # http://localhost:5173 (proxies /api)
```

Tests: `cd backend && .venv/bin/pytest`

## 2b. Run with Docker

```bash
cp .env.example .env
docker compose up --build                        # http://localhost:8080
```

`api` serves generation, `ingest` serves uploads (isolated so a crashing parser cannot take
generation down), `frontend` is nginx. They share the `pms-data` volume; `docker compose down -v`
deletes uploaded data.

## Using it

The knowledge base starts empty. Upload BSC, JD, LOS and Work Plan files on the
Data Ingestion page, then generate on Performance Planning. The API reloads the retrieval
index by itself when uploads change it.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PMS_LLM_BASE_URL` | `http://localhost:11434/v1` | OpenAI-compatible endpoint |
| `PMS_LLM_MODEL` | `qwen3:4b` | Model name as the server lists it |
| `PMS_LLM_REASONING_EFFORT` | `none` | Turns off Qwen3 / gpt-oss thinking (with it on, qwen3:4b returns empty JSON). Set empty for models without a reasoning mode |
| `PMS_LLM_TIMEOUT` | `600` | Seconds per LLM call |
| `PMS_DATA_DIR` | `backend/data` | Uploads, knowledge base, index, logs |
| `PMS_APP_ROLE` | `all` | `all`, `api`, or `ingest` |
| `PMS_MAX_UPLOAD_MB` | `20` | Upload size limit |
| `PMS_GENERATION_WORKERS` | `1` | Concurrent generations (one local GPU → 1) |
| `PMS_CORS_ORIGINS` | `*` | Comma-separated allowed origins |



cd backend && .venv/bin/uvicorn pms.main:app --reload     # API at http://localhost:8000/docs
cd frontend && npm run dev                                 # app at http://localhost:5173