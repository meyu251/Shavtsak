"""Security rules: who may act on whom, account takeover paths, session revocation."""
import pytest
from sqlalchemy import text
from app import models
from app.database import SessionLocal, engine
from tests.conftest import (COMPANY_CMDR, INDEPENDENT_CMDR, PASSWORD, SECTION1_CMDR, SIGNUP_CODE, SOLDIER_S1, SOLDIER_S2,
                            Api, as_update, soldier_payload)
from tests.test_auth import fake_google, google_login

SENSITIVE = ("personalNumber", "idNumber", "address", "birthDate", "email")


def give(login, soldier_id, *perms):
    cmdr = login(COMPANY_CMDR)
    assert cmdr.put(f"/soldiers/{soldier_id}", json=as_update(cmdr.soldier(soldier_id), extraPermissions=list(perms))).status_code == 200


# ── one unit never reaches another (ARCH-01) ─────────────────────────────────

def test_commander_who_deleted_his_company_sees_only_himself(bootstrap):
    stranger = bootstrap("9990001", "זרה", "company")
    me = stranger.get("/auth/me").json()
    assert stranger.delete(f"/companies/{me['managedCompanyId']}").status_code == 200
    assert set(stranger.soldiers()) == {me["id"]}
    assert stranger.get("/sections").json() == []
    assert stranger.post("/auth/reset-code/create", json={"soldierId": "9"}).status_code == 403
    assert stranger.delete("/soldiers/5").status_code == 403


def test_promoted_company_commander_stays_in_the_company(login):
    cmdr = login(COMPANY_CMDR)
    r = cmdr.put("/soldiers/4", json=as_update(cmdr.soldier("4"), permissionLevel="company_commander"))
    assert r.json()["managedCompanyId"] == "company1"
    assert "9" not in login("1000004").soldiers()


def test_company_commander_cannot_drop_his_company_or_be_the_last_to_leave(login):
    cmdr = login(COMPANY_CMDR)
    me = cmdr.soldier("1")
    assert cmdr.put("/soldiers/1", json=as_update(me, managedCompanyId=None)).status_code == 403
    assert cmdr.put("/soldiers/1", json=as_update(me, permissionLevel="soldier")).status_code == 409


# ── personal details (ARCH-04) ───────────────────────────────────────────────

def test_soldier_gets_only_contact_details_of_others(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/6", json=as_update(cmdr.soldier("6"), idNumber="312345678", address="חיפה", birthDate="2000-01-01"))
    soldiers = login(SOLDIER_S1).soldiers()
    assert all(soldiers["6"][f] is None for f in SENSITIVE if f != "address")
    # החלטה 3: כתובת גלויה לכל הפלוגה (טרמפים)
    assert soldiers["6"]["address"] == "חיפה"
    assert soldiers["6"]["phone"] and soldiers["6"]["rank"]
    assert soldiers["5"]["personalNumber"] == SOLDIER_S1
    give(login, "5", "extended_data")
    assert login(SOLDIER_S1).soldiers()["6"]["idNumber"] == "312345678"


# ── acting on seniors (ARCH-05) ──────────────────────────────────────────────

def test_management_manages_whole_own_section_except_its_commander(login):
    """החלטה 4: כל חיילי המחלקה שלו, גם בעלי הרשאת ניהול אחרים; לא מפקד המחלקה, לא מחוץ למחלקה."""
    give(login, "5", "management")
    give(login, "8", "management")
    s, cmdr = login(SOLDIER_S1), login(COMPANY_CMDR).soldiers()
    for target in ("1", "2", "6"):
        assert s.put(f"/soldiers/{target}", json=as_update(cmdr[target], phone="1")).status_code == 403
    for target in ("4", "8"):
        assert s.put(f"/soldiers/{target}", json=as_update(cmdr[target], phone="1")).status_code == 200
    assert s.put("/soldiers/4", json=as_update(cmdr["4"], extraPermissions=["schedule"])).status_code == 200
    assert s.put("/soldiers/2", json=as_update(cmdr["2"], extraPermissions=["tasks"])).status_code == 403
    seen = s.soldiers()
    assert seen["8"]["personalNumber"] and seen["2"]["personalNumber"] is None and seen["6"]["personalNumber"] is None
    assert s.delete("/soldiers/4").status_code == 403  # מחיקה נשארת למפקדים


def test_section_commander_cannot_act_on_company_commander_in_his_section(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/4", json=as_update(cmdr.soldier("4"), permissionLevel="company_commander"))
    senior = cmdr.soldier("4")
    assert senior["sectionId"] == "section1"
    sc = login(SECTION1_CMDR)
    assert sc.put("/soldiers/4", json=as_update(senior, phone="1")).status_code == 403
    assert sc.delete("/soldiers/4").status_code == 403
    assert sc.post("/auth/reset-code/create", json={"soldierId": "4"}).status_code == 403


# ── identity and Google ──────────────────────────────────────────────────────

def test_no_passwordless_login(client):
    assert client.post("/auth/login", json={"soldierId": "1"}).status_code == 404


def test_one_number_never_identifies_two_soldiers(login, client):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/6", json=as_update(cmdr.soldier("6"), idNumber="312345678"))
    assert cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), personalNumber="312345678")).status_code == 409
    assert cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), idNumber=SOLDIER_S2)).status_code == 409
    r = client.post("/auth/bootstrap", json={"firstName": "a", "lastName": "b", "rank": "סמל", "personalNumber": "312345678",
                                             "password": PASSWORD, "unitName": "x", "unitType": "section"})
    assert r.status_code == 409


def test_soldier_fills_a_missing_number_but_cannot_change_one(login):
    s = login(SOLDIER_S1)
    assert s.put("/soldiers/5", json=as_update(s.soldier("5"), personalNumber="5550000")).status_code == 403
    assert s.put("/soldiers/5", json=as_update(s.soldier("5"), idNumber="312345670")).status_code == 200


def test_email_set_by_someone_else_does_not_open_an_existing_account(monkeypatch, client, login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), email="other@gmail.com"))
    fake_google(monkeypatch, "other@gmail.com", "g-other")
    assert "step=claim" in google_login(client)


def test_google_requires_state_from_the_same_browser(monkeypatch, client):
    fake_google(monkeypatch, "a@gmail.com", "g-a")
    loc = client.get("/auth/google/callback?code=x&state=guess", follow_redirects=False).headers["location"]
    assert "error=google_error" in loc


def test_claim_needs_signed_token_not_a_user_id(monkeypatch, client):
    fake_google(monkeypatch, "a@gmail.com", "g-a")
    google_login(client)
    with SessionLocal() as db:
        raw = db.query(models.User).filter(models.User.google_sub == "g-a").one().id
    assert client.post("/auth/claim", json={"userId": raw, "personalNumber": SOLDIER_S1, "code": SIGNUP_CODE}).status_code == 400


# ── sessions (ARCH-10) ───────────────────────────────────────────────────────

def test_deactivated_and_deleted_soldiers_are_signed_out(login, client):
    s5, s6, cmdr = login(SOLDIER_S1), login(SOLDIER_S2), login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), isActive=False))
    cmdr.delete("/soldiers/6")
    assert s5.get("/auth/me").status_code == 401 and s6.get("/auth/me").status_code == 401
    assert client.post("/auth/password/login", json={"identifier": SOLDIER_S1, "password": PASSWORD}).status_code == 403



def test_reactivated_soldier_can_log_in_again_but_old_sessions_stay_closed(monkeypatch, login, client):
    """החלטה 5: לא פעיל = לא נכנס, בשום דרך. החזרה לפעיל מחזירה את הכניסה; תגים מלפני ההשבתה לא חוזרים."""
    old, cmdr = login(SOLDIER_S1), login(COMPANY_CMDR)
    fake_google(monkeypatch, "nadav@example.test", "g-nadav")
    claim = google_login(client).split("userId=")[1]           # החייל מחבר Google בעצמו, עם הסיסמא שלו
    assert client.post("/auth/claim", json={"userId": claim, "personalNumber": SOLDIER_S1, "password": PASSWORD}).status_code == 200
    assert "token=" in google_login(client)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), isActive=False))
    assert "error=inactive" in google_login(client)
    assert client.post("/auth/password/login", json={"identifier": SOLDIER_S1, "password": PASSWORD}).status_code == 403
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), isActive=True))
    assert old.get("/auth/me").status_code == 401
    assert login(SOLDIER_S1).get("/auth/me").status_code == 200
    assert "token=" in google_login(client)

def test_password_reset_signs_out_old_sessions(login, client):
    old = login(SOLDIER_S1)
    code = login(COMPANY_CMDR).post("/auth/reset-code/create", json={"soldierId": "5"}).json()["code"]
    r = client.post("/auth/reset-code/use", json={"identifier": SOLDIER_S1, "code": code, "newPassword": "newpass1"})
    assert r.status_code == 200 and r.json()["soldier"]["hasPassword"] is True
    assert old.get("/auth/me").status_code == 401
    assert Api(client, r.json()["access_token"]).get("/auth/me").status_code == 200


def test_changing_password_requires_the_current_one(login, client):
    s = login(SOLDIER_S1)
    assert s.post("/auth/password/set", json={"password": "stolen1"}).status_code == 400
    r = s.post("/auth/password/set", json={"password": "newpass1", "currentPassword": PASSWORD})
    assert r.status_code == 200
    assert s.get("/auth/me").status_code == 401
    assert Api(client, r.json()["access_token"]).get("/auth/me").status_code == 200


def test_reset_code_dies_after_five_mistakes(login, client):
    code = login(COMPANY_CMDR).post("/auth/reset-code/create", json={"soldierId": "5"}).json()["code"]
    use = lambda c: client.post("/auth/reset-code/use", json={"identifier": SOLDIER_S1, "code": c, "newPassword": "newpass1"})
    for _ in range(5):
        assert use("wrong!").status_code == 401
    assert use(code).status_code == 401


def test_login_attempts_are_limited(client):
    for _ in range(15):  # כניסות תקינות לא נספרות
        assert client.post("/auth/password/login", json={"identifier": SOLDIER_S1, "password": PASSWORD}).status_code == 200
    codes = [client.post("/auth/password/login", json={"identifier": SOLDIER_S1, "password": "bad"}).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]


def test_impersonation_is_logged_and_limited(login, client):
    r = login(COMPANY_CMDR).post("/auth/impersonate/5").json()
    fake = Api(client, r["access_token"])
    assert fake.get("/auth/me").status_code == 200
    assert fake.post("/auth/password/set", json={"password": "newpass1", "currentPassword": PASSWORD}).status_code == 403
    assert fake.post("/auth/impersonate/6").status_code == 403
    with engine.begin() as c:
        assert c.execute(text("SELECT actor_soldier_id, target_id FROM audit_log WHERE action='impersonate'")).fetchall() == [("1", "5")]


@pytest.mark.parametrize("missing", ["SECRET_KEY", "FRONTEND_URL", "BACKEND_URL"])
def test_server_refuses_to_start_without_secrets_in_production(missing):
    import os
    import subprocess
    import sys
    env = {**os.environ, "SECRET_KEY": "x" * 32, "FRONTEND_URL": "https://a", "BACKEND_URL": "https://b"}
    env.pop("ENVIRONMENT")
    env.pop(missing)
    r = subprocess.run([sys.executable, "-c", "import app.config"], env=env, capture_output=True, text=True)
    assert r.returncode != 0 and missing in r.stderr
