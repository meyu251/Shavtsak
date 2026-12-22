import { describe, expect, it } from "vitest";
import * as p from "@/lib/permissions";
import { missingProfileFields } from "@/lib/profile";
import type { Soldier } from "@/lib/types";

const make = (over: Partial<Soldier>): Soldier => ({
  id: "x", firstName: "א", lastName: "ב", phone: "", role: "", rank: "טוראי", isActive: true,
  sectionId: "s1", permissionLevel: "soldier", extraPermissions: [], ...over,
});
const company = make({ id: "c", permissionLevel: "company_commander", sectionId: null });
const section = make({ id: "s", permissionLevel: "section_commander" });
const independent = make({ id: "i", permissionLevel: "section_commander", unitIsAuto: true });
const plain = make({ id: "p" });
const extra = (e: Soldier["extraPermissions"][number]) => make({ id: e, extraPermissions: [e] });
const mate = make({ id: "mate" });
const other = make({ id: "other", sectionId: "s2" });
const loose = make({ id: "loose", sectionId: null });

// one row per role: [who, manage people, schedule, tasks]
describe.each([
  ["company commander", company, true, true, true],
  ["section commander", section, true, true, false],
  ["independent section commander", independent, true, true, true],
  ["soldier", plain, false, false, false],
  ["soldier + management", extra("management"), true, false, false],
  ["soldier + schedule", extra("schedule"), false, true, false],
  ["soldier + tasks", extra("tasks"), false, false, true],
  ["soldier + extended_data", extra("extended_data"), false, false, false],
] as const)("page access: %s", (_n, who, people, schedule, tasks) => {
  it("people", () => expect(p.canAccessSoldierManagement(who)).toBe(people));
  it("schedule", () => expect(p.canAccessSchedule(who)).toBe(schedule));
  it("tasks", () => expect(p.canAccessTaskManagement(who)).toBe(tasks));
});

describe("section commander is limited to own section", () => {
  for (const fn of [p.canSeeFullDetails, p.canEditSoldier, p.canDeleteSoldier] as const) {
    it(fn.name, () => {
      expect(fn(section, mate)).toBe(true);
      expect(fn(section, other)).toBe(false);
      expect(fn(make({ permissionLevel: "section_commander", sectionId: null }), loose)).toBe(false);
    });
  }
});

describe("granting permissions", () => {
  it("nobody grants to himself", () => expect(p.canGrantPermission(company, company, "tasks")).toBe(false));
  it("section commander: own section only", () => {
    expect(p.canGrantPermission(section, mate, "tasks")).toBe(true);
    expect(p.canGrantPermission(section, other, "tasks")).toBe(false);
  });
  it("plain soldier never", () => expect(p.canGrantPermission(plain, mate, "tasks")).toBe(false));
  it("only a company commander changes the level", () => {
    expect(p.canChangePermissionLevel(company)).toBe(true);
    expect(p.canChangePermissionLevel(section)).toBe(false);
  });
  // QA-25: UI offers "delete" on yourself, the server refuses (permissions.py can_delete_soldier)
  it.fails("a commander is not offered to delete himself", () => expect(p.canDeleteSoldier(company, company)).toBe(false));
});

it("missingProfileFields lists only empty fields", () => {
  expect(missingProfileFields({ phone: "050", idNumber: " ", email: "a@b", address: "x", birthDate: "2000-01-01" })).toEqual(["תעודת זהות"]);
});
