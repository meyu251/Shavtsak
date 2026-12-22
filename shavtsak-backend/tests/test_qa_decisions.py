"""Night build: regression for ARCH-25 and tests that encode Meir's decisions 3 and 4 (NIGHT.md).
Decision tests that still fail are xfail(strict) with reason "stage 5": the stage that implements them.
"""
import pytest

from tests.conftest import COMPANY_CMDR, SECTION1_CMDR, SOLDIER_S1, as_update

STAGE5 = pytest.mark.xfail(strict=True, reason="stage 5: server implements Meir's decisions 3 and 4")


def _promote_to_company_commander_inside_section1(cmdr, soldier_id="4"):
    """The promotion leaves the soldier in his section (that is how ARCH-25 happened)."""
    s = cmdr.soldier(soldier_id)
    r = cmdr.put(f"/soldiers/{soldier_id}", json=as_update(s, permissionLevel="company_commander", sectionId="section1"))
    assert r.status_code == 200, r.text
    assert cmdr.soldier(soldier_id)["sectionId"] == "section1"


# ── ARCH-25: nobody acts on someone senior, even inside his own section ──────

def test_section_commander_cannot_reset_password_of_a_company_commander_in_his_section(login):
    cmdr = login(COMPANY_CMDR)
    _promote_to_company_commander_inside_section1(cmdr)
    assert login(SECTION1_CMDR).post("/auth/reset-code/create", json={"soldierId": "4"}).status_code == 403


def test_section_commander_cannot_edit_or_delete_a_company_commander_in_his_section(login):
    cmdr = login(COMPANY_CMDR)
    _promote_to_company_commander_inside_section1(cmdr)
    sc = login(SECTION1_CMDR)
    target = cmdr.soldier("4")
    for change in ({"phone": "050-0000099"}, {"email": "x@example.invalid"}, {"personalNumber": "9999999"}):
        assert sc.put("/soldiers/4", json=as_update(target, **change)).status_code == 403, change
    assert sc.delete("/soldiers/4").status_code == 403
    assert sc.put("/soldiers/4", json=as_update(target, extraPermissions=["tasks"])).status_code == 403


def test_section_commander_cannot_act_on_another_section_commander_in_his_section(login):
    cmdr = login(COMPANY_CMDR)
    s = cmdr.soldier("8")
    assert cmdr.put("/soldiers/8", json=as_update(s, permissionLevel="section_commander")).status_code == 200
    sc = login(SECTION1_CMDR)
    assert sc.post("/auth/reset-code/create", json={"soldierId": "8"}).status_code == 403
    assert sc.delete("/soldiers/8").status_code == 403


def test_soldier_with_management_cannot_reset_his_section_commander(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), extraPermissions=["management"]))
    assert login(SOLDIER_S1).post("/auth/reset-code/create", json={"soldierId": "2"}).status_code == 403


# ── decision 3: a soldier sees name, rank, role, phone and address; not ID, birth date, personal number

def _seen_by_plain_soldier(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/6", json=as_update(cmdr.soldier("6"), idNumber="000000018", address="רחוב הבדיקה 1",
                                           birthDate="2000-01-01", phone="050-0000006"))
    return login(SOLDIER_S1).soldier("6")


def test_decision3_soldier_does_not_see_id_birth_date_or_personal_number(login):
    seen = _seen_by_plain_soldier(login)
    assert not seen["idNumber"] and not seen["birthDate"] and not seen["personalNumber"]
    assert seen["phone"] == "050-0000006" and seen["firstName"] and seen["rank"]


@STAGE5
def test_decision3_soldier_sees_the_address_of_others_for_rides(login):
    assert _seen_by_plain_soldier(login)["address"] == "רחוב הבדיקה 1"


# ── decision 4: "management" manages all of his own section except its commander; nobody else

@pytest.fixture
def manager(login):
    cmdr = login(COMPANY_CMDR)
    cmdr.put("/soldiers/5", json=as_update(cmdr.soldier("5"), extraPermissions=["management"]))
    return login(SOLDIER_S1), cmdr


def test_decision4_manager_edits_a_plain_soldier_of_his_section(manager):
    m, cmdr = manager
    assert m.put("/soldiers/8", json=as_update(cmdr.soldier("8"), phone="050-0000008")).status_code == 200


@pytest.mark.parametrize("target", ["2", "1", "6", "9"],
                         ids=["own-section-commander", "company-commander", "other-section", "other-unit"])
def test_decision4_manager_cannot_edit_his_commander_seniors_or_outsiders(manager, login, target):
    m, cmdr = manager
    owner = login("1000009") if target == "9" else cmdr
    assert m.put(f"/soldiers/{target}", json=as_update(owner.soldier(target), phone="050-0000000")).status_code in (403, 404)


def test_decision4_manager_grants_inside_his_section_only(manager):
    m, cmdr = manager
    assert m.put("/soldiers/8", json=as_update(cmdr.soldier("8"), extraPermissions=["schedule"])).status_code == 200
    assert m.put("/soldiers/6", json=as_update(cmdr.soldier("6"), extraPermissions=["schedule"])).status_code == 403


def test_decision4_manager_sees_full_details_of_his_section_only(manager, login):
    m, cmdr = manager
    cmdr.put("/soldiers/8", json=as_update(cmdr.soldier("8"), idNumber="000000026"))
    cmdr.put("/soldiers/6", json=as_update(cmdr.soldier("6"), idNumber="000000034"))
    assert m.soldier("8")["idNumber"] == "000000026"
    assert not m.soldier("6")["idNumber"]


def test_decision4_manager_cannot_reset_password_of_someone_outside_his_section(manager):
    m, _ = manager
    assert m.post("/auth/reset-code/create", json={"soldierId": "6"}).status_code == 403
