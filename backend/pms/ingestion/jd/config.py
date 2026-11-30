"""Job Description parsing settings. Division, department and unit come from each JD itself."""

# Many JDs name their unit but leave the Department cell empty. When True, the department is
# taken from the registry: the department that owns the unit named by the JD. It is filled in
# ONLY when the registry gives exactly one answer; otherwise the department stays blank.
INFER_DEPARTMENT_FROM_UNIT = True

# ── Section boundary keywords (lowercase) ────────────────────────────────────
RESP_START_KEYWORDS = [
    "key job duties and responsibilities",
    "key duties and responsibilities",
]

RESP_STOP_KEYWORDS = [
    "key performance indicators",
    "summary of key competency",
    "educational and professional",
    "approvals:",
    "statement/employee acknowledgment",
]

