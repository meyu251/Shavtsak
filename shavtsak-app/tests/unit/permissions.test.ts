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
  // QA-25, fixed in stage 5: the UI no longer offers "delete" on yourself (matches the server)
  it("a commander is not offered to delete himself", () => expect(p.canDeleteSoldier(company, company)).toBe(false));
});

it("missingProfileFields lists only empty fields", () => {
  expect(missingProfileFields({ phone: "050", idNumber: " ", email: "a@b", address: "x", birthDate: "2000-01-01" })).toEqual(["תעודת זהות"]);
});

// Decision 4 and ARCH-25, mirrored from the server (tests/test_qa_decisions.py): the UI must only
// offer what the server allows, or the commander sees buttons that end in an error.
describe("management holder and seniors (decision 4, ARCH-25)", () => {
  const manager = make({ id: "m", extraPermissions: ["management"] });
  const sectionCmdr = make({ id: "sc", permissionLevel: "section_commander" });
  const ccInSection = make({ id: "cc1", permissionLevel: "company_commander" }); // promoted, kept in s1
  const peerManager = make({ id: "pm", extraPermissions: ["management"] });

  it("manages a plain soldier of his own section", () => {
    expect(p.canEditSoldier(manager, mate)).toBe(true);
    expect(p.canGrantPermission(manager, mate, "schedule")).toBe(true);
    expect(p.canSeeFullDetails(manager, mate)).toBe(true);
  });
  it("also another management holder of his section (decision 4: everyone but the commander)", () => {
    expect(p.canEditSoldier(manager, peerManager)).toBe(true);
    expect(p.canGrantPermission(manager, peerManager, "management")).toBe(true);
  });
  it("not his section commander and not a company commander", () => {
    for (const target of [sectionCmdr, ccInSection]) {
      expect(p.canEditSoldier(manager, target)).toBe(false);
      expect(p.canGrantPermission(manager, target, "schedule")).toBe(false);
    }
  });
  it("nobody outside his section", () => {
    expect(p.canEditSoldier(manager, other)).toBe(false);
    expect(p.canSeeFullDetails(manager, other)).toBe(false);
  });
  it("never deletes anyone (only commanders delete)", () => expect(p.canDeleteSoldier(manager, mate)).toBe(false));
  it("a section commander cannot act on a company commander inside his section", () => {
    expect(p.canEditSoldier(sectionCmdr, ccInSection)).toBe(false);
    expect(p.canDeleteSoldier(sectionCmdr, ccInSection)).toBe(false);
    expect(p.canGrantPermission(sectionCmdr, ccInSection, "tasks")).toBe(false);
  });
});
