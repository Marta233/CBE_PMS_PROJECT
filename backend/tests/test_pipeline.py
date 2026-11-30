"""The 3-step pipeline end to end, with a fake LLM that answers by step label."""
from __future__ import annotations

import json

import pytest

from pms.llm import pipeline, step1_cache

QUERY = (
    "Division: Retail & Branch Banking\n"
    "Department: Branch Operations\n"
    "Unit: Teller\n"
    "Job Title: Officer\n"
    "Job Grade: 12"
)
CONTEXT = {
    "query": QUERY,
    "jd_context": "Job Objective: Serve customers",
    "bsc_context": "KPI: Deposit growth",
    "los_context": "",
    "work_plan_context": "",
}
DRAFT_TEXT = [
    "Increase deposit mobilisation from branch customers",
    "Reduce teller transaction errors across daily operations",
    "Improve customer complaint resolution turnaround at the counter",
    "Expand digital channel enrolment among walk-in customers",
    "Strengthen cash handling compliance with branch procedures",
]
APPRAISAL = {f"rating_{n}": f"rating {n} text" for n in range(5, 0, -1)}


def _drafts(n: int) -> list[dict]:
    return [
        {"draft_id": f"draft_{i + 1}", "objective": DRAFT_TEXT[i], "bsc_kpi": f"KPI {i + 1}",
         "bsc_strategic_objective": f"SO {i + 1}", "los_alignment": "N/A"}
        for i in range(n)
    ]


def _step2(n: int) -> list[dict]:
    return [
        {**d, "measure": "Count", "target": "100", "weight_percent": 100 / n,
         "category": "Can Exceed", "tracking_source": "MIS", "time_frame": "Annual"}
        for d in _drafts(n)
    ]


class FakeLLM:
    def __init__(self, n: int, step3_drift: bool = False):
        self.n = n
        self.step3_drift = step3_drift
        self.calls: list[str] = []

    def __call__(self, system, user, *, label, **_):
        self.calls.append(label)
        if label.startswith("step1"):
            return json.dumps({"drafts": _drafts(self.n)})
        if label.startswith("step2"):
            return json.dumps({"objectives": _step2(self.n)})
        objs = [dict(o, appraisal_logic=APPRAISAL) for o in _step2(self.n)]
        if self.step3_drift:
            objs[0]["weight_percent"] = 99      # Step 3 must not change Step 2 values
        return json.dumps({"objectives": objs})


@pytest.fixture(autouse=True)
def _fresh_cache():
    step1_cache.clear()
    yield
    step1_cache.clear()


def test_three_steps_run_in_order_and_report_progress(monkeypatch):
    fake = FakeLLM(4)
    monkeypatch.setattr(pipeline, "chat_json", fake)
    stages: list[str] = []

    out = pipeline.generate_objectives(CONTEXT, 4, progress_callback=lambda u: stages.append(u["stage"]))

    assert [c.split("_retry")[0] for c in fake.calls][:1] == ["step1_draft"]
    assert fake.calls[-2:] == ["step2_metrics", "step3_appraisal"]
    assert stages == ["step1_draft", "step2_metrics"]
    assert len(out["objectives"]) == 4
    assert out["total_weight"] == pytest.approx(100)
    assert all(o["appraisal_logic"] == APPRAISAL for o in out["objectives"])
    assert out["employee_profile"]["unit"] == "Teller"
    assert out["pipeline_meta"]["steps_run"] == ["step1_draft", "step2_metrics", "step3_appraisal"]


def test_second_run_hits_step1_cache(monkeypatch):
    fake = FakeLLM(4)
    monkeypatch.setattr(pipeline, "chat_json", fake)
    pipeline.generate_objectives(CONTEXT, 4)
    fake.calls.clear()

    out = pipeline.generate_objectives(CONTEXT, 4)

    assert not any(c.startswith("step1") for c in fake.calls)
    assert out["pipeline_meta"]["step1_cache_hit"] is True
    assert out["pipeline_meta"]["steps_run"] == ["step2_metrics", "step3_appraisal"]


def test_step3_drift_keeps_step2_values(monkeypatch):
    monkeypatch.setattr(pipeline, "chat_json", FakeLLM(4, step3_drift=True))
    out = pipeline.generate_objectives(CONTEXT, 4)
    assert out["objectives"][0]["weight_percent"] == 25
    assert out["objectives"][0]["appraisal_logic"] == APPRAISAL


def test_seed_is_deterministic_per_employee_and_year():
    a = pipeline.compute_generation_seed("emp-1", 2026)
    assert a == pipeline.compute_generation_seed("emp-1", 2026)
    assert a != pipeline.compute_generation_seed("emp-1", 2027)
