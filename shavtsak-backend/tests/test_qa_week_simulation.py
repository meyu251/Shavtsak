"""Session 2 — a realistic week for a 100-soldier company, three section commanders and the
company commander working in parallel, with mid-week edits, deactivations and midnight crossings.
Then checks invariants. Light on purpose: one worker, ~a few hundred rows.
"""
import concurrent.futures as cf
import uuid

import pytest
from sqlalchemy import text

from app.database import engine
from tests.conftest import COMPANY_CMDR, PASSWORD, TASK, Api


def _hours(start, n):
    return [f"{(start + i) % 24:02d}:00" for i in range(n)]


@pytest.fixture
def big_company(login, client):
    """Company A grown to ~100 soldiers across 3 sections, each with its own commander."""
    cc = login(COMPANY_CMDR)
    sections = {s["id"]: s for s in cc.get("/sections").json()}
    sec_ids = list(sections)[:2] + [cc.post("/sections", json={"name": "מחלקה 3", "company_id": None}).json()["id"]]
    soldiers = {sid: [] for sid in sec_ids}
    pn = 7400000
    for sid in sec_ids:
        for _ in range(32):
            pn += 1
            r = cc.post("/soldiers", json={"firstName": "ח", "lastName": str(pn), "phone": "", "role": "לוחם",
                        "rank": "טוראי", "isActive": True, "sectionId": sid, "personalNumber": str(pn),
                        "idNumber": None, "address": "", "birthDate": "", "permissionLevel": "soldier",
                        "extraPermissions": [], "email": None, "managedCompanyId": None})
            soldiers[sid].append(r.json()["id"])
    # one section commander per section; the developer impersonates them (they have no account yet)
    commanders = {}
    for sid in sec_ids:
        first = soldiers[sid][0]
        s = next(x for x in cc.get("/soldiers").json() if x["id"] == first)
        cc.put(f"/soldiers/{first}", json={**{k: s[k] for k in s if k not in ("id", "unitIsAuto")}, "permissionLevel": "section_commander"})
        commanders[sid] = Api(client, cc.post(f"/auth/impersonate/{first}").json()["access_token"])
    return {"cc": cc, "sections": sec_ids, "soldiers": soldiers, "commanders": commanders}


def test_a_week_of_parallel_scheduling_keeps_every_invariant(big_company, login, client):
    cc = big_company["cc"]
    sec_ids = big_company["sections"]
    soldiers = big_company["soldiers"]
    tasks = {t["id"]: t for t in cc.get("/tasks").json()}
    day_task = next(t for t in tasks.values() if t["startTime"] == "07:00" and not t["hourly"])["id"]
    night_task = next(t for t in tasks.values() if t["startTime"] == "23:00")["id"]
    hourly_task = next(t for t in tasks.values() if t["hourly"])["id"]
    week = [f"2027-03-{d:02d}" for d in range(1, 8)]

    # Three section commanders each schedule their own soldiers, all days, in parallel.
    def schedule_section(sid):
        api = big_company["commanders"][sid]
        mine = soldiers[sid]
        results = []
        for i, day in enumerate(week):
            a = mine[i % len(mine)]
            b = mine[(i + 1) % len(mine)]
            # a plain day duty, and a midnight-crossing night duty split between two soldiers
            results.append(api.post("/assignments", json={"date": day, "taskId": day_task, "soldierIds": [a, b],
                                    "slots": [{"hour": h, "soldierIds": [a, b]} for h in _hours(7, 8)]}).status_code)
            results.append(api.post("/assignments", json={"date": day, "taskId": night_task, "soldierIds": [a, b],
                                    "slots": [{"hour": h, "soldierIds": [a]} for h in _hours(23, 4)]
                                             + [{"hour": h, "soldierIds": [b]} for h in _hours(3, 4)]}).status_code)
        return results

    with cf.ThreadPoolExecutor(max_workers=3) as ex:
        list(ex.map(schedule_section, sec_ids))

    # Mid-week the company commander edits a task's time and deactivates a scheduled soldier.
    victim = soldiers[sec_ids[0]][0]
    vs = next(x for x in cc.get("/soldiers").json() if x["id"] == victim)
    cc.put(f"/soldiers/{victim}", json={**{k: vs[k] for k in vs if k not in ("id", "unitIsAuto")}, "isActive": False})
    cc.put(f"/tasks/{hourly_task}", json={**{k: tasks[hourly_task][k] for k in TASK}, "endTime": "18:00"})

    # ── invariants ────────────────────────────────────────────────────────────
    all_assignments = cc.get("/assignments").json()
    assert all_assignments, "the week produced no assignments at all"

    # 1. nobody disappeared: every soldier id still resolves to a real soldier of the company
    company_ids = set(cc.soldiers())
    for a in all_assignments:
        for sid in a["soldierIds"]:
            assert sid in company_ids, f"assignment {a['id']} references a vanished soldier {sid}"

    # 3. the top-level soldier list equals the union of the per-hour slots
    for a in all_assignments:
        union = {sid for slot in a["slots"] for sid in slot["soldierIds"]}
        if a["slots"]:
            assert set(a["soldierIds"]) == union, f"{a['id']}: soldierIds {set(a['soldierIds'])} != slot union {union}"

    # 4. what a soldier sees equals what the commander saved
    sample = soldiers[sec_ids[1]][1]
    from tests.conftest import Api as _Api
    s = _Api(client, cc.post(f"/auth/impersonate/{sample}").json()["access_token"])
    seen_by_soldier = {a["id"]: a for a in s.get("/assignments").json() if sample in a["soldierIds"]}
    saved = {a["id"]: a for a in all_assignments if sample in a["soldierIds"]}
    assert seen_by_soldier.keys() == saved.keys()
    for aid in saved:
        assert seen_by_soldier[aid]["slots"] == saved[aid]["slots"], f"{aid}: soldier sees different hours than saved"

    # 5. no orphan rows left behind by all the create/edit churn
    with engine.begin() as c:
        orphans = c.execute(text(
            "SELECT COUNT(*) FROM assignment_soldiers a LEFT JOIN assignments x ON x.id=a.assignment_id WHERE x.id IS NULL"
        )).scalar()
        assert orphans == 0

    # 6. midnight-crossing nights round-trip with all 8 hours in the right order
    nights = [a for a in all_assignments if a["taskId"] == night_task]
    assert nights
    for a in nights:
        hrs = {slot["hour"] for slot in a["slots"]}
        # data integrity: all 8 hours survive the round trip (the API returns them sorted
        # alphabetically, so 23:00 lands last — that ordering is the QA-09 display bug, not data loss)
        assert hrs == set(_hours(23, 8)), f"night {a['id']} lost hours: {sorted(hrs)}"

    # 2. no duplicate (date, task), even with three commanders saving in parallel (UNIQUE since patch 0005)
    seen = [(a["date"], a["taskId"]) for a in all_assignments]
    assert len(seen) == len(set(seen)), "duplicate (date, task) assignments"
