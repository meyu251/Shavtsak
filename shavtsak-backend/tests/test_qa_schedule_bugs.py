"""QA review: schedule bugs. Each test states the CORRECT behaviour.

xfail(strict=True) = "known bug, still open". When someone fixes the bug the test starts
passing, strict turns that into a failure, and that is the reminder to delete the marker.
"""
import threading

import pytest
from sqlalchemy import text

from app.database import SessionLocal, engine
from app import models
from tests.conftest import (COMPANY_CMDR, SECTION1_CMDR, SECTION2_CMDR, SOLDIER_S1, TASK, Api, as_update)

DAY = "2026-12-01"


def bug(qa_id, why):
    return pytest.mark.xfail(strict=True, reason=f"{qa_id}: {why}")


def assign(api, task="1", soldiers=("5",), date=DAY, slots=()):
    return api.post("/assignments", json={"date": date, "taskId": task, "soldierIds": list(soldiers), "slots": list(slots)})


# ── the assignment that nobody can see ────────────────────────────────────────

def test_task_can_be_staffed_again_after_its_only_soldier_was_deleted(login):
    """QA-03. Contract since patch 0005: the emptied assignment stays visible, so the board
    can edit it (it used to be hidden from GET yet still block POST)."""
    cmdr = login(COMPANY_CMDR)
    assert assign(cmdr, soldiers=["5"]).status_code == 200
    assert cmdr.delete("/soldiers/5").status_code == 200
    [a] = cmdr.get("/assignments?date=" + DAY).json()
    assert a["soldierIds"] == []
    r = cmdr.put(f"/assignments/{a['id']}", json={"soldierIds": ["6"], "slots": [], "version": a["version"]})
    assert r.status_code == 200, r.text
    assert r.json()["soldierIds"] == ["6"]


def test_section_commander_sees_that_a_task_is_already_staffed(login):
    assert assign(login(COMPANY_CMDR), soldiers=["6", "7"]).status_code == 200   # section 2 soldiers
    seen = login(SECTION1_CMDR).get("/assignments").json()
    assert [a["taskId"] for a in seen] == ["1"]


def test_section_commander_is_not_refused_on_a_task_shown_as_empty(login):
    assign(login(COMPANY_CMDR), soldiers=["6"])
    sc = login(SECTION1_CMDR)
    if sc.get("/assignments").json() == []:
        assert assign(sc, soldiers=["5"]).status_code == 200


# ── simultaneous edits ────────────────────────────────────────────────────────

def test_second_commander_does_not_silently_erase_the_first_ones_edit(login):
    cmdr, sc = login(COMPANY_CMDR), login(SECTION1_CMDR)
    a = assign(cmdr, soldiers=["5"]).json()
    # both opened the same screen showing [5]; the commander adds 6, the section commander adds 8
    assert cmdr.put(f"/assignments/{a['id']}", json={"soldierIds": ["5", "6"], "slots": []}).status_code == 200
    r = sc.put(f"/assignments/{a['id']}", json={"soldierIds": ["5", "8"], "slots": []})
    final = set(cmdr.get("/assignments").json()[0]["soldierIds"])
    assert r.status_code == 409 or {"6", "8"} <= final, f"silently lost: {final}"


def test_database_itself_refuses_two_assignments_for_same_task_and_day(seeded):
    db = SessionLocal()
    try:
        db.add(models.Assignment(date=DAY, taskId="1"))
        db.commit()
        db.add(models.Assignment(date=DAY, taskId="1"))
        with pytest.raises(Exception):
            db.commit()
    finally:
        db.rollback()
        db.close()


# ── double booking ────────────────────────────────────────────────────────────

SLOT = lambda h, *s: {"hour": h, "soldierIds": list(s)}  # noqa: E731


def test_same_soldier_same_hour_two_tasks_is_flagged(login):
    cmdr = login(COMPANY_CMDR)
    assert assign(cmdr, "1", ["5"], slots=[SLOT("08:00", "5")]).status_code == 200
    r = assign(cmdr, "4", ["5"], slots=[SLOT("08:00", "5")])
    assert r.status_code == 409 or "warnings" in r.json()


def test_no_rest_between_night_shift_and_next_morning_is_flagged(login):
    cmdr = login(COMPANY_CMDR)
    assign(cmdr, "3", ["5"], date="2026-12-01", slots=[SLOT("06:00", "5")])
    r = assign(cmdr, "1", ["5"], date="2026-12-02", slots=[SLOT("07:00", "5")])
    assert "warnings" in r.json()


def test_same_soldier_listed_twice_is_stored_once(login):
    r = assign(login(COMPANY_CMDR), soldiers=["5", "5"])
    assert r.status_code == 422 or r.json()["soldierIds"] == ["5"]


def test_soldier_in_a_slot_must_also_be_in_the_soldier_list(login):
    r = assign(login(COMPANY_CMDR), soldiers=["5"], slots=[SLOT("08:00", "6")])
    assert r.status_code == 422 or set(r.json()["soldierIds"]) == {"5", "6"}


# ── inactive / moved soldiers ─────────────────────────────────────────────────

def test_inactive_soldier_cannot_be_assigned(login):
    cmdr = login(COMPANY_CMDR)
    assert cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), isActive=False)).status_code == 200
    assert assign(cmdr, soldiers=["5"]).status_code in (400, 409, 422)


def test_duty_stays_editable_after_a_section_leaves_the_company(login):
    cmdr = login(COMPANY_CMDR)
    a = assign(cmdr, soldiers=["5", "6"]).json()
    cmdr.put("/sections/section2", json={"name": "מחלקה 2", "company_id": None})   # 6 leaves
    current = next(x for x in cmdr.get("/assignments").json() if x["id"] == a["id"])
    # the UI re-sends everybody it received plus the new soldier
    r = cmdr.put(f"/assignments/{a['id']}", json={"soldierIds": current["soldierIds"] + ["4"], "slots": []})
    assert r.status_code == 200, r.text


# ── task template changes ─────────────────────────────────────────────────────

def test_changing_task_hours_does_not_leave_hours_outside_the_task(login):
    """QA-07. Contract since patch 0006: changing the hours of a scheduled task archives it with its
    roster and creates a new task; no assignment ever holds hours outside its own task."""
    cmdr = login(COMPANY_CMDR)
    assign(cmdr, "1", ["5"], slots=[SLOT("07:00", "5"), SLOT("08:00", "5")])
    new = cmdr.put("/tasks/1", json={**TASK, "startTime": "12:00", "endTime": "16:00"}).json()
    assert new["id"] != "1"
    tasks = {t["id"]: t for t in cmdr.get("/tasks?includeArchived=true").json()}
    for a in cmdr.get("/assignments").json():
        t = tasks[a["taskId"]]
        for slot in a["slots"]:
            if slot["soldierIds"]:
                assert t["startTime"] <= slot["hour"] < t["endTime"], (t, slot)
    old = [a for a in cmdr.get("/assignments").json() if a["taskId"] == "1"]
    assert old and {s["hour"] for s in old[0]["slots"] if s["soldierIds"]} == {"07:00", "08:00"}


def test_deleting_a_task_keeps_history(login):
    cmdr = login(COMPANY_CMDR)
    assign(cmdr, "1", ["5"], date="2026-01-01")
    r = cmdr.delete("/tasks/1")
    assert r.status_code == 409 or len(cmdr.get("/assignments").json()) == 1


# ── input validation ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("date", ["", "abc", "2026-02-30", "2026-13-01", "01/12/2026"])
def test_invalid_date_is_rejected(login, date):
    assert assign(login(COMPANY_CMDR), date=date).status_code == 422


@pytest.mark.parametrize("change", [
    {"startTime": "25:99"}, {"startTime": ""}, {"endTime": "abc"},
    {"requiredCount": 0}, {"requiredCount": -5}, {"name": ""}, {"name": "   "}, {"name": "א" * 5000},
], ids=["start-25:99", "start-empty", "end-abc", "count-0", "count-negative", "name-empty", "name-spaces", "name-5000-chars"])
def test_invalid_task_is_rejected(login, change):
    assert login(COMPANY_CMDR).post("/tasks", json={**TASK, **change}).status_code == 422


# ── behaviour that is right today: keep it that way ───────────────────────────

def test_overnight_slots_round_trip(login):
    hours = ["23:00"] + [f"{h:02d}:00" for h in range(7)]
    r = assign(login(COMPANY_CMDR), "3", ["5"], slots=[SLOT(h, "5") for h in hours])
    assert {s["hour"] for s in r.json()["slots"]} == set(hours)


def test_over_and_under_staffing_are_allowed(login):
    cmdr = login(COMPANY_CMDR)
    assert assign(cmdr, "5", ["4", "5", "6"]).status_code == 200    # needs 1
    assert assign(cmdr, "1", ["4"]).status_code == 200              # needs 3


def test_updating_an_assignment_leaves_no_orphan_rows(login):
    cmdr = login(COMPANY_CMDR)
    a = assign(cmdr, "1", ["5", "6"], slots=[SLOT("07:00", "5"), SLOT("08:00", "6")]).json()
    cmdr.put(f"/assignments/{a['id']}", json={"soldierIds": ["4"], "slots": [SLOT("09:00", "4")]})
    # since patch 0005 every task hour has a row (empty hours too): task 1 is 07-15 = 8 rows
    with engine.begin() as c:
        assert c.execute(text("SELECT COUNT(*) FROM hour_slots")).scalar() == 8
        assert c.execute(text("SELECT COUNT(*) FROM hour_slot_soldiers")).scalar() == 1
        assert c.execute(text("SELECT COUNT(*) FROM assignment_soldiers")).scalar() == 1
        assert c.execute(text("SELECT COUNT(*) FROM hour_slots h LEFT JOIN assignments a ON a.id = h.assignment_id "
                              "WHERE a.id IS NULL")).scalar() == 0


def test_get_assignments_filters_by_date(login):
    cmdr = login(COMPANY_CMDR)
    assign(cmdr, date="2026-12-01"); assign(cmdr, date="2026-12-02")  # noqa: E702
    assert [a["date"] for a in cmdr.get("/assignments?date=2026-12-02").json()] == ["2026-12-02"]
