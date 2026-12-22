"""Schedule rules: hours, versions, section scope, warnings, load and copying a day."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import pytest
from alembic import command
from sqlalchemy import text
from app.services import shift_time as st
from tests.conftest import (COMPANY_CMDR, SECTION1_CMDR, SOLDIER_S1, TASK, as_update, engine, reset_schema)
from tests.test_migrations import alembic_cfg

DAY = "2027-01-05"   # יום שלישי


def put(api, task, ids, day=DAY, slots=()):
    r = api.post("/assignments", json={"date": day, "taskId": task, "soldierIds": ids, "slots": list(slots)})
    assert r.status_code == 200, r.text
    return r.json()


def ids(a):
    return set(a["soldierIds"])


# אותם מקרים בדיוק צריכים לעבור גם ב-shavtsak-app/lib/timeUtils.ts
@pytest.mark.parametrize("start,end,count,first,last,last_ends", [
    ("23:00", "07:00", 8, "23:00", "06:00", "2027-01-06T07:00:00"),
    ("00:00", "23:59", 24, "00:00", "23:00", "2027-01-06T00:00:00"),
    ("07:30", "15:30", 8, "07:30", "14:30", "2027-01-05T15:30:00"),
    ("08:15", "08:45", 1, "08:15", "08:15", "2027-01-05T08:45:00"),
    ("22:30", "06:15", 8, "22:30", "05:30", "2027-01-06T06:15:00"),
    ("07:00", "07:00", 24, "07:00", "06:00", "2027-01-06T07:00:00"),
])
def test_task_hours(start, end, count, first, last, last_ends):
    hours = st.task_hours(start, end)
    assert (len(hours), hours[0], hours[-1]) == (count, first, last)
    assert st.slot_interval(DAY, start, end, last)[1].isoformat() == last_ends


# ── concurrency (ARCH-08) ────────────────────────────────────────────────────

def test_two_commanders_creating_at_once_make_one_assignment(login):
    a, b = login(COMPANY_CMDR), login(SECTION1_CMDR)
    for day in range(1, 9):
        gate = Barrier(2)

        def go(api):
            gate.wait()
            return api.post("/assignments", json={"date": f"2027-02-0{day}", "taskId": "1", "soldierIds": ["5"]}).status_code
        with ThreadPoolExecutor(2) as pool:
            assert sorted(pool.map(go, [a, b])) == [200, 409]


def test_saving_over_a_newer_version_is_refused(login):
    cmdr = login(COMPANY_CMDR)
    a = put(cmdr, "1", ["5"])
    url = f"/assignments/{a['id']}"
    assert cmdr.put(url, json={"soldierIds": ["5", "4"], "version": a["version"]}).json()["version"] == a["version"] + 1
    r = cmdr.put(url, json={"soldierIds": ["5", "8"], "version": a["version"]})
    assert r.status_code == 409 and r.json()["code"] == "version_conflict"
    assert ids(r.json()["current"]) == {"5", "4"} and isinstance(r.json()["detail"], str)
    assert cmdr.delete(f"{url}?version={a['version']}").status_code == 409


# ── section commander (ARCH-07) ──────────────────────────────────────────────

def test_section_commander_sees_company_schedule_and_changes_only_his_own(login):
    cmdr, sc = login(COMPANY_CMDR), login(SECTION1_CMDR)
    a = put(cmdr, "1", ["5", "6", "7"])
    url = f"/assignments/{a['id']}"
    assert ids(sc.get(f"/assignments?date={DAY}").json()[0]) == {"5", "6", "7"}
    # שולח רק את חייליו: האחרים שורדים, עם השעות שלהם
    r = sc.put(url, json={"soldierIds": ["8"], "slots": [{"hour": "07:00", "soldierIds": ["8"]}]}).json()
    assert ids(r) == {"8", "6", "7"}
    slots = {s["hour"]: set(s["soldierIds"]) for s in r["slots"]}
    assert slots["07:00"] == {"8", "6", "7"} and slots["14:00"] == {"6", "7"}
    assert sc.put(url, json={"soldierIds": ["8", "3"]}).status_code == 403
    assert sc.delete(url).status_code == 403
    assert sc.post("/assignments", json={"date": DAY, "taskId": "2", "soldierIds": ["6"]}).status_code == 403
    mine = put(sc, "2", ["5"])
    assert sc.delete(f"/assignments/{mine['id']}").status_code == 200


# ── input ────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("body", [
    {"date": "banana", "soldierIds": ["5"]}, {"soldierIds": ["5"], "slots": [{"hour": "99:99", "soldierIds": ["5"]}]},
    {"soldierIds": ["5"], "slots": [{"hour": "20:00", "soldierIds": ["5"]}]},
    {"soldierIds": ["4", "5"], "slots": [{"hour": "08:00", "soldierIds": ["5"]}]},
])
def test_bad_assignments_are_rejected(login, body):
    assert login(COMPANY_CMDR).post("/assignments", json={"date": DAY, "taskId": "1", **body}).status_code == 422


def test_inactive_soldier_cannot_be_added_but_stays_where_he_was(login):
    cmdr = login(COMPANY_CMDR)
    a = put(cmdr, "1", ["5"])
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), isActive=False))
    assert cmdr.post("/assignments", json={"date": DAY, "taskId": "2", "soldierIds": ["5"]}).status_code == 422
    assert cmdr.put(f"/assignments/{a['id']}", json={"soldierIds": ["5", "4"]}).status_code == 200


def test_list_is_derived_from_hours(login):
    a = put(login(COMPANY_CMDR), "1", [], slots=[{"hour": "08:00", "soldierIds": ["5", "5"]}])
    assert a["soldierIds"] == ["5"]


@pytest.mark.parametrize("bad", [{"name": " "}, {"name": "a\x00b"}, {"startTime": "banana"}, {"requiredCount": -5}])
def test_bad_tasks_are_rejected(login, bad):
    assert login(COMPANY_CMDR).post("/tasks", json={**TASK, **bad}).status_code == 422


def test_date_range(login):
    cmdr = login(COMPANY_CMDR)
    for day in ("2027-01-04", "2027-01-05", "2027-01-09"):
        put(cmdr, "1", ["5"], day)
    got = cmdr.get("/assignments?from=2027-01-04&to=2027-01-08").json()
    assert [a["date"] for a in got] == ["2027-01-04", "2027-01-05"]
    assert cmdr.get("/assignments?from=2027-01-04").status_code == 422
    assert cmdr.get("/assignments?from=2026-01-01&to=2027-01-01").status_code == 422


# ── warnings and load ────────────────────────────────────────────────────────

def test_night_shift_then_next_morning_is_a_rest_warning(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "3", ["5"], "2027-01-04")                      # 23:00-07:00
    w = put(cmdr, "1", ["5"], "2027-01-05")["warnings"]      # 07:00-15:00
    assert [(x["type"], x["restHours"], x["first"]["taskId"]) for x in w] == [("rest", 0.0, "3")]
    # גם בכיוון ההפוך: עורכים את היום הקודם
    assert cmdr.post("/schedule/check", json={"date": "2027-01-04", "taskId": "3", "soldierIds": ["5"]}).json()[0]["type"] == "rest"


def task(api, start, end, name="בדיקת מנוחה"):
    r = api.post("/tasks", json={**TASK, "name": name, "startTime": start, "endTime": end})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def test_overlap_and_enough_rest(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "1", ["5", "4"])
    w = put(cmdr, "4", ["5"], slots=[{"hour": "08:00", "soldierIds": ["5"]}])["warnings"]
    assert [(x["soldierId"], x["type"]) for x in w] == [("5", "overlap")]
    assert put(cmdr, "3", ["4"])["warnings"] == []           # 15:00 עד 23:00 = 8 שעות


def test_rest_warning_is_below_four_hours(login):
    """החלטה 6: אזהרה רק כשיש פחות מ-4 שעות בין משימות, כולל מול היום הקודם."""
    from app.services.schedule import MIN_REST_HOURS
    assert MIN_REST_HOURS == 4
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "1", ["5", "4"])                               # 07:00-15:00
    exactly_four, short = task(cmdr, "19:00", "21:00", "ארבע"), task(cmdr, "18:30", "20:00", "שלוש וחצי")
    assert put(cmdr, exactly_four, ["5"])["warnings"] == []
    w = put(cmdr, short, ["4"])["warnings"]
    assert [(x["soldierId"], x["type"], x["restHours"]) for x in w] == [("4", "rest", 3.5)]
    put(cmdr, "3", ["6", "7"], "2027-01-04")                  # 23:00-07:00 ביום הקודם
    ten, eleven = task(cmdr, "10:00", "12:00", "עשר"), task(cmdr, "11:00", "13:00", "אחת עשרה")
    assert [x["type"] for x in put(cmdr, ten, ["6"])["warnings"]] == ["rest"]
    assert put(cmdr, eleven, ["7"])["warnings"] == []
    assert cmdr.get(f"/schedule/context?date={DAY}").json()["minRestHours"] == 4



def test_slots_and_shifts_come_in_time_order(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "3", ["5"])                                    # 23:00-07:00
    put(cmdr, "1", ["5"])                                    # 07:00-15:00
    night = cmdr.get(f"/assignments?date={DAY}").json()
    night = next(a for a in night if a["taskId"] == "3")
    assert [s["hour"] for s in night["slots"]][:2] == ["23:00", "00:00"]
    me = {s["soldierId"]: s for s in cmdr.get(f"/schedule/context?date={DAY}").json()["soldiers"]}["5"]
    assert [s["taskId"] for s in me["shifts"]] == ["1", "3"]

def test_check_saves_nothing(login):
    cmdr = login(COMPANY_CMDR)
    assert cmdr.post("/schedule/check", json={"date": DAY, "taskId": "1", "soldierIds": ["5"]}).json() == []
    assert cmdr.get("/assignments").json() == []


def test_context_counts_seven_days(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "1", ["5"], "2026-12-29")                      # לפני החלון
    put(cmdr, "3", ["5"], "2027-01-01")                      # שישי 23:00 - שבת 07:00
    put(cmdr, "1", ["5"], DAY)
    put(cmdr, "1", ["5"], "2027-01-06")                      # מחר: מופיע, לא נספר
    ctx = cmdr.get(f"/schedule/context?date={DAY}").json()
    me = {s["soldierId"]: s for s in ctx["soldiers"]}["5"]
    # החלטה 7: סכום שעות פשוט, בלי פיצול לילה/שבת ובלי משקל לפי סוג משימה
    assert set(me) == {"soldierId", "hours", "shifts"} and me["hours"] == 16
    assert [s["date"] for s in me["shifts"]] == [DAY, "2027-01-06"]
    assert len(ctx["assignments"]) == 1 and ctx["loadFrom"] == "2026-12-30"
    assert login(SOLDIER_S1).get(f"/schedule/context?date={DAY}").status_code == 403


def test_schedule_queries_do_not_grow_with_history(login):
    from sqlalchemy import event
    cmdr = login(COMPANY_CMDR)
    counts = []
    for days in (range(1, 3), range(3, 15)):
        for d in days:
            put(cmdr, "1", ["5", "6"], f"2027-03-{d:02}")
        n = []
        hook = lambda *a: n.append(1)
        event.listen(engine, "before_cursor_execute", hook)
        cmdr.get("/assignments?from=2027-03-01&to=2027-03-31")
        event.remove(engine, "before_cursor_execute", hook)
        counts.append(len(n))
    assert counts[0] == counts[1] <= 20


# ── changing hours of a scheduled task ───────────────────────────────────────

def test_changing_hours_keeps_existing_assignments_as_they_were(login):
    cmdr = login(COMPANY_CMDR)
    old = next(t for t in cmdr.get("/tasks").json() if t["id"] == "1")
    a = put(cmdr, "1", ["5"])
    renamed = cmdr.put("/tasks/1", json={**old, "name": "סיור מוקדם"}).json()
    assert renamed["id"] == "1"
    new = cmdr.put("/tasks/1", json={**old, "startTime": "18:00", "endTime": "22:00"}).json()
    assert new["id"] != "1" and "1" not in {t["id"] for t in cmdr.get("/tasks").json()}
    assert cmdr.get(f"/assignments?date={DAY}").json()[0]["slots"] == a["slots"]


# ── copy ─────────────────────────────────────────────────────────────────────

def test_copy_day(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "1", ["5", "6"])
    put(cmdr, "2", ["7"])
    put(cmdr, "2", ["8"], "2027-01-06")
    cmdr.put("/soldiers/6", json=as_update(cmdr.soldier("6"), isActive=False))
    r = cmdr.post("/schedule/copy", json={"fromDate": DAY, "toDate": "2027-01-06"}).json()
    assert [(a["taskId"], a["soldierIds"]) for a in r["created"]] == [("1", ["5"])]
    assert r["skipped"] == [{"taskId": "2", "reason": "exists"}]
    assert r["dropped"] == [{"taskId": "1", "soldierId": "6", "reason": "inactive"}]


def test_section_commander_copies_only_his_own(login):
    put(login(COMPANY_CMDR), "1", ["5", "6"])
    r = login(SECTION1_CMDR).post("/schedule/copy", json={"fromDate": DAY, "toDate": "2027-01-06"}).json()
    assert r["created"][0]["soldierIds"] == ["5"] and r["dropped"][0]["reason"] == "not_allowed"



NEXT = "2027-01-06"


def copy(api, **opts):
    r = api.post("/schedule/copy", json={"fromDate": DAY, "toDate": NEXT, **opts})
    assert r.status_code == 200, r.text
    return r.json()


def planned(r):
    return [(p["taskId"], p["soldierIds"]) for p in r["planned"]]


def test_copy_preview_saves_nothing_and_matches_the_real_copy(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "1", ["5", "4"])                               # 07:00-15:00
    put(cmdr, "3", ["5"])                                    # 23:00-07:00, נגמר ב-07:00 ביום היעד
    cmdr.put("/soldiers/4", json=as_update(cmdr.soldier("4"), isActive=False))
    preview = copy(cmdr, dryRun=True)
    assert preview["dryRun"] is True and preview["created"] == []
    assert planned(preview) == [("1", ["5"]), ("3", ["5"])]
    assert preview["dropped"] == [{"taskId": "1", "soldierId": "4", "reason": "inactive"}]
    w = preview["warnings"]
    assert [(x["soldierId"], x["type"], x["first"]["date"], x["second"]["taskId"]) for x in w] == [("5", "rest", DAY, "1")]
    assert cmdr.get(f"/assignments?date={NEXT}").json() == []
    real = copy(cmdr)
    assert real["dryRun"] is False and planned(real) == planned(preview) and real["warnings"] == w
    assert [(a["taskId"], a["soldierIds"]) for a in real["created"]] == planned(preview)


def test_copy_can_leave_out_soldiers_without_enough_rest(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "1", ["5", "4"])
    put(cmdr, "3", ["5"])
    for dry in (True, False):
        r = copy(cmdr, dryRun=dry, skipShortRest=True)
        assert planned(r) == [("1", ["4"]), ("3", ["5"])] and r["warnings"] == []
        assert r["dropped"] == [{"taskId": "1", "soldierId": "5", "reason": "rest"}]
    assert {a["taskId"]: a["soldierIds"] for a in cmdr.get(f"/assignments?date={NEXT}").json()} == {"1": ["4"], "3": ["5"]}



def test_copy_skip_between_two_copied_tasks_drops_the_later_one(login):
    cmdr = login(COMPANY_CMDR)
    put(cmdr, "1", ["5"])                                    # 07:00-15:00
    put(cmdr, "2", ["5"])                                    # 15:00-23:00: אפס מנוחה
    r = copy(cmdr, dryRun=True, skipShortRest=True)
    assert planned(r) == [("1", ["5"])] and r["skipped"] == [{"taskId": "2", "reason": "empty"}]
    assert r["dropped"] == [{"taskId": "2", "soldierId": "5", "reason": "rest"}]

def test_copy_preview_needs_schedule_permission(login):
    assert login(SOLDIER_S1).post("/schedule/copy", json={"fromDate": DAY, "toDate": NEXT, "dryRun": True}).status_code == 403


def test_detached_section_leaves_future_schedule_only(login):
    cmdr = login(COMPANY_CMDR)
    past, future = put(cmdr, "1", ["5", "6"], "2026-01-01"), put(cmdr, "1", ["5", "6"], "2099-01-01")
    cmdr.put("/sections/section2", json={"name": "מחלקה 2", "company_id": None})
    got = {a["id"]: ids(a) for a in cmdr.get("/assignments").json()}
    assert got == {past["id"]: {"5", "6"}, future["id"]: {"5"}}
    assert cmdr.put(f"/assignments/{past['id']}", json={"soldierIds": ["5", "6", "4"]}).status_code == 200


# ── migration of messy data ──────────────────────────────────────────────────

def test_migration_merges_duplicates_and_keeps_everyone():
    reset_schema()
    cfg = alembic_cfg()
    command.upgrade(cfg, "f6a7b8c9d0e1")
    with engine.begin() as c:
        for sql in [
            'INSERT INTO soldiers (id,"firstName","lastName",rank,"personalNumber","idNumber") VALUES (\'s1\',\'a\',\'a\',\'x\',\'\',\'1\'),(\'s2\',\'b\',\'b\',\'x\',\'\',\'2\'),(\'s3\',\'c\',\'c\',\'x\',NULL,\'3\')',
            'INSERT INTO task_templates (id,name,"startTime","endTime") VALUES (\'t1\',\'א\',\'07:30\',\'09:30\'),(\'t2\',\'ב\',\'08:00\',\'10:00\')',
            'INSERT INTO assignments (id,date,"taskId") VALUES (\'a1\',\'2027-01-01\',\'t1\'),(\'a2\',\'2027-01-01\',\'t1\'),(\'b1\',\'2027-01-01\',\'t2\')',
            "INSERT INTO assignment_soldiers VALUES ('x1','a1','s1'),('x2','a2','s2'),('x3','a2','s1')",
            "INSERT INTO hour_slots VALUES ('h1','a1','07:00'),('h2','b1','08:00')",       # a2 בלי פירוט, b1 בלי רשימה
            "INSERT INTO hour_slot_soldiers VALUES ('y1','h1','s1'),('y2','h1','s1'),('y3','h2','s3')",
        ]:
            c.execute(text(sql))
    command.upgrade(cfg, "head")
    with engine.begin() as c:
        rows = c.execute(text('SELECT a."taskId", h.hour, x.soldier_id FROM assignments a JOIN hour_slots h ON h.assignment_id=a.id '
                              'JOIN hour_slot_soldiers x ON x.hour_slot_id=h.id ORDER BY 1,2,3')).fetchall()
        assert [tuple(r) for r in rows] == [("t1", "07:30", "s1"), ("t1", "07:30", "s2"), ("t1", "08:30", "s1"),
                                            ("t1", "08:30", "s2"), ("t2", "08:00", "s3")]
        assert c.execute(text("SELECT count(*) FROM assignments")).scalar() == 2
        assert c.execute(text("SELECT count(*) FROM assignment_soldiers")).scalar() == 3
    command.downgrade(cfg, "f6a7b8c9d0e1")
    command.upgrade(cfg, "head")


def test_migration_stops_on_shared_identifiers():
    reset_schema()
    cfg = alembic_cfg()
    command.upgrade(cfg, "f6a7b8c9d0e1")
    with engine.begin() as c:
        c.execute(text('INSERT INTO soldiers (id,"firstName","lastName",rank,"personalNumber","idNumber") VALUES '
                       "('s1','a','a','x','77',NULL),('s2','b','b','x',NULL,'77')"))
    with pytest.raises(RuntimeError, match="s1/s2"):
        command.upgrade(cfg, "head")
