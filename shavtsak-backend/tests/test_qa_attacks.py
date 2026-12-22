"""Session 2 — active attacks. Each test plays an attacker with a specific role and proves
the server stops them (or marks an open hole xfail). Companion to the architecture role matrix:
the matrix is the static truth table; these are the live break-in attempts, kept as regression tests.
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
import base64, json as _json
from jose import jwt

from app.auth import ALGORITHM, SECRET_KEY
from app.main import app
from tests.conftest import (COMPANY_CMDR, SECTION1_CMDR, SECTION2_CMDR, SOLDIER_S1, SOLDIER_S2,
                            INDEPENDENT_CMDR, PASSWORD, Api, as_update, soldier_payload, TASK)
from tests.test_auth import fake_google, google_login
from tests.test_qa_schedule_bugs import bug


def _b64(d):
    return base64.urlsafe_b64encode(_json.dumps(d).encode()).rstrip(b"=").decode()


def _alg_none_token():
    return f'{_b64({"alg": "none", "typ": "JWT"})}.{_b64({"sub": "1", "exp": 9999999999})}.'


def token_for(sub, key=SECRET_KEY, alg=ALGORITHM, hours=24, **extra):
    return jwt.encode({"sub": sub, "exp": datetime.now(timezone.utc) + timedelta(hours=hours), **extra}, key, algorithm=alg)


# ── forged / broken tokens ────────────────────────────────────────────────────

@pytest.mark.parametrize("name,token", [
    ("alg=none, no signature", _alg_none_token()),
    ("signed with a guessed dev key", token_for("1", key="dev-secret-key")),
    ("signed with HS512 instead of HS256", token_for("1", alg="HS512")),
    ("empty token", ""),
    ("not a jwt at all", "Bearer-ish garbage"),
    ("valid shape, unknown soldier", token_for("no-such-id")),
])
def test_forged_tokens_are_refused(client, name, token):
    assert Api(client, token).get("/auth/me").status_code in (401, 404), name


def test_expired_token_is_refused(client):
    assert Api(client, token_for("1", hours=-1)).get("/auth/me").status_code == 401


# ── cross-unit: the independent unit's commander attacks company A, every id ──

CROSS_WRITES = [
    ("put", "/soldiers/5", lambda a: as_update(a.soldier_from(COMPANY_CMDR, "5"), phone="0")),
    ("delete", "/soldiers/5", None),
    ("put", "/tasks/1", lambda a: TASK),
    ("delete", "/tasks/1", None),
    ("delete", "/sections/section1", None),
    ("put", "/companies/company1", lambda a: {"name": "hacked"}),
    ("delete", "/companies/company1", None),
    ("post", "/auth/reset-code/create", lambda a: {"soldierId": "5"}),
    ("post", "/auth/impersonate/5", None),
    ("post", "/sections/section1/join", lambda a: {"code": "DEMO2026"}),
]


@pytest.mark.parametrize("method,path,body", CROSS_WRITES, ids=[f"{m}:{p}" for m, p, _ in CROSS_WRITES])
def test_outsider_cannot_write_into_company_a(login, method, path, body):
    attacker = login(INDEPENDENT_CMDR)
    attacker.soldier_from = lambda who, sid: login(who).soldier(sid)
    b = body(attacker) if body else None
    r = attacker.delete(path) if method == "delete" else getattr(attacker, method)(path, json=b)
    assert r.status_code in (403, 404), f"{method} {path} → {r.status_code}"


def test_outsider_cannot_read_company_a(login):
    attacker = login(INDEPENDENT_CMDR)
    assert "1" not in attacker.soldiers()
    assert attacker.get("/tasks").json() == [] or all(t["id"] == "6" for t in attacker.get("/tasks").json())
    assert attacker.get("/contacts").json() == []


def test_assignment_of_company_a_is_invisible_and_unwritable_to_outsider(login):
    a = login(COMPANY_CMDR).post("/assignments", json={"date": "2026-12-01", "taskId": "1", "soldierIds": ["5"]}).json()
    attacker = login(INDEPENDENT_CMDR)
    assert attacker.get("/assignments").json() == []
    assert attacker.put(f"/assignments/{a['id']}", json={"soldierIds": ["9"], "slots": []}).status_code in (403, 404)
    assert attacker.delete(f"/assignments/{a['id']}").status_code in (403, 404)


# ── a soldier reaching above himself ──────────────────────────────────────────

def test_soldier_cannot_escalate_himself_through_the_raw_api(login):
    s = login(SOLDIER_S1)
    me = s.soldier("5")
    for change in (dict(permissionLevel="company_commander"), dict(permissionLevel="section_commander"),
                   dict(extraPermissions=["management"]), dict(managedCompanyId="company1"),
                   dict(sectionId="section2"), dict(isActive=False)):
        assert s.put("/soldiers/5", json=as_update(me, **change)).status_code == 403, change
    assert s.soldier("5")["permissionLevel"] == "soldier"


def test_section_commander_cannot_touch_a_peer_commanders_section(login):
    sc = login(SECTION1_CMDR)
    assert sc.put("/soldiers/6", json=as_update(login(COMPANY_CMDR).soldier("6"), phone="0")).status_code == 403
    assert sc.delete("/soldiers/6").status_code == 403
    assert sc.post("/soldiers", json=soldier_payload(sectionId="section2")).json()["sectionId"] == "section1"


def test_section_commander_cannot_promote_anyone(login):
    sc = login(SECTION1_CMDR)
    assert sc.put("/soldiers/5", json=as_update(sc.soldier("5"), permissionLevel="company_commander")).status_code == 403
    assert sc.put("/soldiers/5", json=as_update(sc.soldier("5"), permissionLevel="section_commander")).status_code == 403


def test_management_holder_cannot_grant_outside_his_section(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), extraPermissions=["management"]))
    helper = login(SOLDIER_S1)
    assert helper.put("/soldiers/6", json=as_update(helper.soldier("6"), extraPermissions=["tasks"])).status_code == 403


def test_management_holder_cannot_grant_himself_more(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), extraPermissions=["management"]))
    helper = login(SOLDIER_S1)
    assert helper.put("/soldiers/5", json=as_update(helper.soldier("5"), extraPermissions=["management", "tasks"])).status_code == 403


# ── /auth/claim with someone else's userId ────────────────────────────────────

def test_claim_cannot_hijack_a_soldier_who_has_a_password(monkeypatch, client):
    fake_google(monkeypatch, "attacker@gmail.com", "g-att")
    user_id = google_login(client).split("userId=")[1]
    # SOLDIER_S1 already has a password (demo). Claiming without it must fail.
    assert client.post("/auth/claim", json={"userId": user_id, "personalNumber": SOLDIER_S1}).status_code == 409
    assert client.post("/auth/claim", json={"userId": user_id, "personalNumber": SOLDIER_S1, "password": "guess"}).status_code == 401


def test_claim_needs_the_unit_code_for_a_passwordless_soldier(login, client, monkeypatch):
    login(COMPANY_CMDR).post("/soldiers", json=soldier_payload(personalNumber="7300001"))
    fake_google(monkeypatch, "x@gmail.com", "g-x")
    user_id = google_login(client).split("userId=")[1]
    assert client.post("/auth/claim", json={"userId": user_id, "personalNumber": "7300001"}).status_code == 403


def test_impersonation_requires_developer_flag(login):
    assert login(SECTION1_CMDR).post("/auth/impersonate/1").status_code == 403
    assert login(SOLDIER_S1).post("/auth/impersonate/1").status_code == 403


@bug("QA-30", "not planned: decision 8 keeps cross-unit developer impersonation (demo data only, audited, 1h expiry)")
def test_developer_can_only_impersonate_inside_his_own_unit(login):
    # the demo commander is the developer; INDEPENDENT_CMDR (id 9) is another unit
    assert login(COMPANY_CMDR).post("/auth/impersonate/9").status_code == 403


# ── mass creation through the open bootstrap endpoint ─────────────────────────

def test_bootstrap_is_rate_limited(client):
    created = 0
    for i in range(40):
        r = client.post("/auth/bootstrap", json={"firstName": "x", "lastName": "y", "rank": "סמל",
                        "personalNumber": f"96000{i:02d}", "password": PASSWORD,
                        "unitName": f"u{i}", "unitType": "company"})
        if r.status_code == 429:
            break
        created += 1
    assert created < 40


# ── parameters the UI never sends ─────────────────────────────────────────────

def test_cannot_backdoor_an_extra_company_commander_on_create(login):
    """UI only sends permissionLevel through the level dropdown; the raw field is still guarded."""
    sc = login(SECTION1_CMDR)
    r = sc.post("/soldiers", json=soldier_payload(permissionLevel="company_commander", managedCompanyId="company1"))
    assert r.status_code == 403


def test_unknown_extra_permission_is_rejected(login):
    assert login(COMPANY_CMDR).post("/soldiers", json=soldier_payload(extraPermissions=["root"])).status_code == 403


def test_assigning_a_task_of_another_unit_is_refused(login):
    assert login(COMPANY_CMDR).post("/assignments", json={"date": "2026-12-01", "taskId": "6", "soldierIds": ["5"]}).status_code in (403, 404)


@pytest.fixture
def raw(seeded):
    return TestClient(app, raise_server_exceptions=False)


def test_huge_body_does_not_crash_the_server(raw, login):
    tok = login(COMPANY_CMDR).token
    r = raw.post("/soldiers", json=soldier_payload(address="A" * 2_000_000), headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code < 500
