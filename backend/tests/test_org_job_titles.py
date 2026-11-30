"""GET /api/org/job-titles: the Job Title dropdown lists only titles with an uploaded JD."""
import json

import pytest
from fastapi.testclient import TestClient

from pms import settings
from pms.api import org


def _jd(division, department, unit, title, grade):
    return {"text": "", "metadata": {"source": "JD", "division": division, "department": department,
                                     "unit": unit, "job_title": title, "job_grade": grade}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    kb = tmp_path / "knowledge_base.json"
    kb.write_text(json.dumps([
        _jd("Digital Banking", "Card Banking", "ATM Operations Support", "Digital Banking Officer", "12"),
        _jd("Digital Banking", "Card Banking", "ATM Operations Support", "Digital Banking Officer", "12"),
        _jd("Digital Banking", "Card Banking", "", "Director Card Banking", "17"),
        # Spelled the way source files spell it; the registry maps it to the canonical name.
        _jd("Digital Banking", "Mobile &Internet Banking", "Internet Banking Business", "Junior Officer I", "8"),
        # Department name landed in the unit field: a department-level JD.
        _jd("Digital Banking", "", "Digital Banking Reconciliation and Dispute Management",
            "Manager Digital Banking Reconciliation and Dispute Management", "16"),
        {"text": "", "metadata": {"source": "BSC", "division": "Digital Banking", "kpi": "x"}},
    ]), encoding="utf-8")
    monkeypatch.setattr(settings, "KNOWLEDGE_BASE_FILE", kb)
    org._jd_cache.update(mtime=None, rows=[])
    app = __import__("fastapi").FastAPI()
    app.include_router(org.router, prefix="/api")
    return TestClient(app)


def titles(client, **params):
    response = client.get("/api/org/job-titles", params=params)
    assert response.status_code == 200
    return response.json()["titles"]


def test_unit_lists_its_titles_once_with_grade(client):
    assert titles(client, division="Digital Banking", department="Card Banking",
                  unit="ATM Operations Support") == [{"title": "Digital Banking Officer", "grades": ["12"]}]


def test_department_without_unit_lists_department_level_roles(client):
    assert [t["title"] for t in titles(client, division="Digital Banking", department="Card Banking")] \
        == ["Director Card Banking"]


def test_source_spellings_are_listed_under_registry_names(client):
    got = titles(client, division="Digital Banking", department="Mobile & Internet Banking",
                 unit="Internet Banking")
    assert [t["title"] for t in got] == ["Junior Officer I"]


def test_department_name_in_unit_field_is_department_level(client):
    got = titles(client, division="Digital Banking",
                 department="Digital Banking Reconciliation and Dispute Management")
    assert [t["title"] for t in got] == ["Manager Digital Banking Reconciliation and Dispute Management"]


def test_unknown_unit_has_no_titles(client):
    assert titles(client, division="Digital Banking", department="Card Banking", unit="Nope") == []
