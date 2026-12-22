"""QA review: permission and account bugs. Tests state the CORRECT behaviour (see test_qa_schedule_bugs.py)."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from jose import jwt

from app.auth import ALGORITHM, SECRET_KEY
from app.main import app
from tests.conftest import (COMPANY_CMDR, SECTION1_CMDR, SOLDIER_S1, INDEPENDENT_CMDR, Api, as_update, soldier_payload)
from tests.test_auth import fake_google, google_login
from tests.test_qa_schedule_bugs import bug

DEMO_SOLDIERS = {str(i) for i in range(1, 10)}


# ── company commander without a company = sees and controls every unit ────────

def _stranger_without_company(bootstrap):
    """Anyone on the internet: create a unit (public endpoint), then delete it."""
    stranger = bootstrap("8800001", "פלוגה זמנית", "company")
    company_id = stranger.get("/auth/me").json()["managedCompanyId"]
    assert stranger.delete(f"/companies/{company_id}").status_code == 200
    return stranger


def test_commander_who_deleted_his_company_does_not_see_other_units(bootstrap):
    assert not DEMO_SOLDIERS & set(_stranger_without_company(bootstrap).soldiers())


def test_commander_who_deleted_his_company_cannot_take_over_other_units(bootstrap):
    stranger = _stranger_without_company(bootstrap)
    assert stranger.post("/auth/reset-code/create", json={"soldierId": "1"}).status_code == 403
    assert stranger.delete("/soldiers/9").status_code == 403


def test_second_company_commander_sees_only_his_company(login):
    cmdr = login(COMPANY_CMDR)
    # soldiers/page.tsx changePermissionLevel sends the soldier back with only permissionLevel changed
    assert cmdr.put("/soldiers/2", json=as_update(cmdr.soldier("2"), permissionLevel="company_commander")).status_code == 200
    assert "9" not in login(SECTION1_CMDR).soldiers()


# ── takeover through the email field ──────────────────────────────────────────

def test_management_soldier_cannot_take_over_the_commander(monkeypatch, client, login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), extraPermissions=["management"]))
    helper = login(SOLDIER_S1)
    helper.put("/soldiers/1", json=as_update(helper.soldier("1"), email="helper@gmail.com"))
    fake_google(monkeypatch, "helper@gmail.com", "g-helper")
    loc = google_login(client)
    if "token=" in loc:
        assert Api(client, loc.split("token=")[1]).get("/auth/me").json()["id"] != "1"


# ── login / sessions / codes ──────────────────────────────────────────────────

def test_passwordless_login_is_closed_by_default(monkeypatch, anon):
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    assert anon.post("/auth/login", json={"soldierId": "1"}).status_code in (401, 403, 404)


def test_passwordless_login_is_closed_in_production(monkeypatch, anon):
    monkeypatch.setenv("ENVIRONMENT", "production")
    assert anon.post("/auth/login", json={"soldierId": "1"}).status_code == 404


def test_reset_code_dies_after_repeated_wrong_guesses(login, anon):
    code = login(COMPANY_CMDR).post("/auth/reset-code/create", json={"soldierId": "5"}).json()["code"]
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(20):
        anon.post("/auth/reset-code/use", json={"identifier": SOLDIER_S1, "code": wrong, "newPassword": "newpass1"})
    r = anon.post("/auth/reset-code/use", json={"identifier": SOLDIER_S1, "code": code, "newPassword": "newpass1"})
    assert r.status_code in (401, 429)


def test_password_reset_logs_out_old_sessions(login, anon):
    old = login(SOLDIER_S1)
    code = login(COMPANY_CMDR).post("/auth/reset-code/create", json={"soldierId": "5"}).json()["code"]
    anon.post("/auth/reset-code/use", json={"identifier": SOLDIER_S1, "code": code, "newPassword": "newpass1"})
    assert old.get("/auth/me").status_code == 401


def test_token_of_a_deleted_soldier_is_a_401(login):
    soldier = login(SOLDIER_S1)
    login(COMPANY_CMDR).delete("/soldiers/5")
    assert soldier.get("/soldiers").status_code == 401


def test_plain_soldier_does_not_receive_private_details(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/6", json=as_update(cmdr.soldier("6"), idNumber="123456789", address="רחוב 1", birthDate="2000-01-01"))
    seen = login(SOLDIER_S1).soldier("6")
    # address is deliberately visible to soldiers (Meir's decision 3, test_qa_decisions.py)
    assert not seen["idNumber"] and not seen["birthDate"] and not seen["personalNumber"]


def test_last_company_commander_cannot_demote_himself(login):
    cmdr = login(COMPANY_CMDR)
    r = cmdr.put("/soldiers/1", json=as_update(cmdr.soldier("1"), permissionLevel="soldier"))
    assert r.status_code in (400, 403, 409)


# ── right today, was not covered ──────────────────────────────────────────────

def test_expired_and_forged_tokens_are_401(client):
    past = datetime.now(timezone.utc) - timedelta(minutes=1)
    future = past + timedelta(hours=1)
    for token in (jwt.encode({"sub": "1", "exp": past}, SECRET_KEY, ALGORITHM),
                  jwt.encode({"sub": "1", "exp": future}, "another-key", ALGORITHM),
                  jwt.encode({"exp": future}, SECRET_KEY, ALGORITHM), "junk"):
        assert Api(client, token).get("/auth/me").status_code == 401


def test_reset_code_works_once_and_new_code_cancels_the_old_one(login, anon):
    cmdr = login(COMPANY_CMDR)
    make = lambda: cmdr.post("/auth/reset-code/create", json={"soldierId": "5"}).json()["code"]  # noqa: E731
    use = lambda c: anon.post("/auth/reset-code/use", json={"identifier": SOLDIER_S1, "code": c, "newPassword": "newpass1"}).status_code  # noqa: E731
    first = make()
    second = make()
    if first != second:
        assert use(first) == 401
    assert use(second) == 200
    assert use(second) == 401


def test_expired_reset_code_is_rejected(login, anon):
    from app.database import SessionLocal
    from app import models
    code = login(COMPANY_CMDR).post("/auth/reset-code/create", json={"soldierId": "5"}).json()["code"]
    with SessionLocal() as db:
        db.query(models.ResetCode).update({"expires_at": datetime.now(timezone.utc) - timedelta(minutes=1)})
        db.commit()
    r = anon.post("/auth/reset-code/use", json={"identifier": SOLDIER_S1, "code": code, "newPassword": "newpass1"})
    assert r.status_code == 401


def test_change_password(login, anon):
    s = login(SOLDIER_S1)
    assert s.post("/auth/password/set", json={"password": "123"}).status_code == 400
    # since patch 0003 changing an existing password needs the current one
    assert s.post("/auth/password/set", json={"password": "brandnew1"}).status_code == 400
    assert s.post("/auth/password/set", json={"password": "brandnew1", "currentPassword": "wrong!"}).status_code in (400, 401, 403)
    assert s.post("/auth/password/set", json={"password": "brandnew1", "currentPassword": "123456"}).status_code == 200
    login(SOLDIER_S1, "brandnew1")
    assert anon.post("/auth/password/login", json={"identifier": SOLDIER_S1, "password": "123456"}).status_code == 401


def test_commander_deletes_own_company_and_sections_become_independent(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.post("/assignments", json={"date": "2026-12-01", "taskId": "1", "soldierIds": ["5"]})
    assert cmdr.delete("/companies/company1").status_code == 200
    assert login(SECTION1_CMDR).get("/auth/me").json()["unitIsAuto"] is True
    assert set(login(SECTION1_CMDR).soldiers()) == {"2", "4", "5", "8"}
    assert login(SECTION1_CMDR).get("/tasks").json() == []


# ── role matrix: every write endpoint × every role ────────────────────────────

C, S, X, I = COMPANY_CMDR, SECTION1_CMDR, SOLDIER_S1, INDEPENDENT_CMDR
TASK = {"name": "t", "startTime": "08:00", "endTime": "12:00"}
MATRIX = [  # (method, path, body, {role: expected})
    ("post", "/soldiers", soldier_payload(), {C: 200, S: 200, X: 403, I: 200}),
    ("delete", "/soldiers/4", None, {C: 200, S: 200, X: 403, I: 403}),
    ("post", "/sections", {"name": "x"}, {C: 200, S: 403, X: 403, I: 403}),
    ("delete", "/sections/section1", None, {C: 200, S: 403, X: 403, I: 403}),
    ("post", "/tasks", TASK, {C: 200, S: 403, X: 403, I: 200}),
    ("put", "/tasks/1", TASK, {C: 200, S: 403, X: 403, I: 403}),
    ("delete", "/tasks/1", None, {C: 200, S: 403, X: 403, I: 403}),
    ("post", "/assignments", {"date": "2026-12-01", "taskId": "1", "soldierIds": ["5"]}, {C: 200, S: 200, X: 403, I: 403}),
    ("post", "/contacts", {"name": "x"}, {C: 200, S: 200, X: 403, I: 200}),
    ("post", "/companies", {"name": "x"}, {C: 403, S: 403, X: 403, I: 403}),
    ("put", "/companies/company1", {"name": "x"}, {C: 200, S: 403, X: 403, I: 403}),
    ("delete", "/companies/company1", None, {C: 200, S: 403, X: 403, I: 403}),
    ("post", "/auth/reset-code/create", {"soldierId": "4"}, {C: 200, S: 200, X: 403, I: 403}),
    ("post", "/auth/impersonate/5", None, {C: 200, S: 403, X: 403, I: 403}),
]


@pytest.mark.parametrize("role,method,path,body,expected",
                         [(r, m, p, b, e) for m, p, b, exp in MATRIX for r, e in exp.items()],
                         ids=[f"{r}-{m}-{p}" for m, p, b, exp in MATRIX for r in exp])
def test_role_matrix(login, role, method, path, body, expected):
    api = login(role)
    r = api.delete(path) if method == "delete" else getattr(api, method)(path, json=body)
    assert r.status_code == expected, r.text


def _open_routes():
    public = {"/", "/health", "/auth/register", "/auth/password/login", "/auth/reset-code/use", "/auth/login",
              "/auth/claim", "/auth/google", "/auth/google/callback", "/auth/bootstrap"}
    for path, ops in app.openapi()["paths"].items():
        for method in ops:
            if path not in public:
                yield method, path


@pytest.mark.parametrize("method,path", list(_open_routes()))
def test_every_other_route_needs_a_login(client, method, path):
    """A new endpoint that forgets Depends(get_current_soldier) fails here automatically."""
    r = client.request(method, path.replace("{", "").replace("}", ""), json={})
    assert r.status_code in (401, 403)


# ── input validation on people ────────────────────────────────────────────────

@pytest.fixture
def raw(seeded):
    return TestClient(app, raise_server_exceptions=False)


_OPEN = pytest.mark.xfail(strict=True, reason="QA-13: not in tonight's plan (soldier field formats are not validated)")


@pytest.mark.parametrize("change", [
    {"firstName": ""}, {"firstName": "  "}, {"firstName": "א" * 5000},
    pytest.param({"rank": "קיסר"}, marks=_OPEN), pytest.param({"phone": "לא טלפון"}, marks=_OPEN),
    pytest.param({"birthDate": "2026-99-99"}, marks=_OPEN), pytest.param({"email": "not-an-email"}, marks=_OPEN),
    pytest.param({"personalNumber": "abc"}, marks=_OPEN),
], ids=lambda c: next(iter(c)) if isinstance(c, dict) else None)
def test_invalid_soldier_is_rejected(login, change):
    assert login(COMPANY_CMDR).post("/soldiers", json=soldier_payload(**change)).status_code == 422


def test_nul_character_is_not_a_server_error(raw):
    r = raw.post("/auth/password/login", json={"identifier": "1\u0000", "password": "x"})
    assert r.status_code < 500


def test_html_in_a_name_is_stored_as_plain_text(login):
    r = login(COMPANY_CMDR).post("/soldiers", json=soldier_payload(firstName="<img src=x onerror=alert(1)>"))
    assert r.json()["firstName"] == "<img src=x onerror=alert(1)>"


# ── gaps found by breaking the code on purpose (nothing failed before these) ──

def test_login_token_expires_within_a_day(client):
    r = client.post("/auth/password/login", json={"identifier": SOLDIER_S1, "password": "123456"})
    exp = jwt.get_unverified_claims(r.json()["access_token"])["exp"]
    assert 0 < exp - datetime.now(timezone.utc).timestamp() <= 24 * 3600 + 60


def test_management_soldier_grants_only_inside_his_section(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), extraPermissions=["management"]))
    helper = login(SOLDIER_S1)
    assert helper.put("/soldiers/8", json=as_update(helper.soldier("8"), extraPermissions=["tasks"])).status_code == 200
    assert helper.put("/soldiers/6", json=as_update(helper.soldier("6"), extraPermissions=["tasks"])).status_code == 403


def test_deactivating_a_soldier_is_saved(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), isActive=False))
    assert cmdr.soldier("5")["isActive"] is False


def test_nobody_can_take_another_soldiers_id_number_as_his_own_login(login, anon):
    """QA-29 / ARCH-26. A soldier may not change his number (403); a commander may not give one
    soldier another soldier's ID as personal number (409); the ID keeps logging in to its owner."""
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/7", json=as_update(cmdr.soldier("7"), idNumber="555555555"))
    s = login(SOLDIER_S1)
    assert s.put("/soldiers/5", json=as_update(s.soldier("5"), personalNumber="555555555")).status_code in (403, 409)
    assert cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), personalNumber="555555555")).status_code == 409
    r = anon.post("/auth/password/login", json={"identifier": "555555555", "password": "123456"})
    assert r.status_code == 200 and r.json()["soldier"]["id"] == "7"