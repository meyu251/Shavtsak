import { describe, expect, it, test } from "vitest";
import { buildDisplayRows, generateHours, isUniform, soldierRange } from "@/lib/timeUtils";

const slot = (hour: string, ...soldierIds: string[]) => ({ hour, soldierIds });

describe("generateHours", () => {
  it("day shift", () => expect(generateHours("07:00", "10:00")).toEqual(["07:00", "08:00", "09:00"]));
  it("night shift keeps the real order across midnight", () =>
    expect(generateHours("23:00", "02:00")).toEqual(["23:00", "00:00", "01:00"]));
  it("same start and end = 24 hours", () => expect(generateHours("07:00", "07:00")).toHaveLength(24));
  it("shift that ends at midnight", () => expect(generateHours("22:00", "00:00")).toEqual(["22:00", "23:00"]));

  // QA-11, fixed by patch 0004: minutes are kept, 23:59 means end of day.
  it("00:00–23:59 (the seeded 'תורן' duty) covers the last hour of the day", () =>
    expect(generateHours("00:00", "23:59")).toContain("23:00"));
  it("a 30 minute duty is not a 24 hour duty", () =>
    expect(generateHours("08:00", "08:30").length).toBeLessThanOrEqual(1));
  it("07:30–09:30 does not start at 07:00", () =>
    expect(generateHours("07:30", "09:30")[0]).toBe("07:30"));
});

describe("isUniform", () => {
  const hours = ["08:00", "09:00"];
  it("same people in another order", () =>
    expect(isUniform([slot("08:00", "a", "b"), slot("09:00", "b", "a")], hours)).toBe(true));
  it("different people", () => expect(isUniform([slot("08:00", "a"), slot("09:00", "b")], hours)).toBe(false));
  it("a missing hour counts as empty", () => expect(isUniform([slot("08:00", "a")], hours)).toBe(false));
  it("no hours at all", () => expect(isUniform([], [])).toBe(true));
});

describe("buildDisplayRows", () => {
  it("merges consecutive hours with the same people", () =>
    expect(buildDisplayRows([slot("08:00", "a"), slot("09:00", "a"), slot("10:00", "b")], ["08:00", "09:00", "10:00"], "11:00")).toEqual([
      { from: "08:00", to: "10:00", soldierIds: ["a"] },
      { from: "10:00", to: "11:00", soldierIds: ["b"] },
    ]));
  it("night shift is one row across midnight", () =>
    expect(buildDisplayRows(["23:00", "00:00", "01:00"].map(h => slot(h, "a")), ["23:00", "00:00", "01:00"], "02:00")).toEqual([
      { from: "23:00", to: "02:00", soldierIds: ["a"] },
    ]));
  it("keeps an uncovered gap visible", () =>
    expect(buildDisplayRows([slot("08:00", "a"), slot("10:00", "a")], ["08:00", "09:00", "10:00"], "11:00").map(r => r.soldierIds)).toEqual([["a"], [], ["a"]]));
  it.fails("does not hide hours that are outside the task (QA-07: not planned; the server archives the task instead, so this cannot happen through the API)", () =>
    expect(buildDisplayRows([slot("07:00", "a")], ["12:00", "13:00"], "14:00").some(r => r.soldierIds.includes("a"))).toBe(true));
});

test("rows always cover the whole shift without gaps or overlaps", () => {
  for (let s = 0; s < 24; s++) for (let e = 0; e < 24; e++) {
    const start = `${String(s).padStart(2, "0")}:00`, end = `${String(e).padStart(2, "0")}:00`;
    const hours = generateHours(start, end);
    const rows = buildDisplayRows(hours.map((h, i) => slot(h, i % 3 ? "a" : "b")), hours, end);
    expect(rows[0].from).toBe(start);
    expect(rows.at(-1)!.to).toBe(end);
    for (let i = 1; i < rows.length; i++) expect(rows[i].from).toBe(rows[i - 1].to);
  }
});

describe("soldierRange: what the soldier sees on 'my duties' (QA-09)", () => {
  const night = generateHours("23:00", "07:00");
  it("whole night shift is one range across midnight", () =>
    expect(soldierRange(night.map(h => slot(h, "me")), "me", "23:00", "07:00")).toBe("23:00–07:00"));
  it("two separate blocks are shown as two ranges", () => {
    const hours = generateHours("07:00", "19:00");
    const slots = hours.map(h => slot(h, ...(h === "07:00" || h === "17:00" ? ["me"] : ["other"])));
    expect(soldierRange(slots, "me", "07:00", "19:00")).toBe("07:00–08:00, 17:00–18:00");
  });
  it("half-hour shift keeps its minutes", () =>
    expect(soldierRange(generateHours("06:30", "14:30").map(h => slot(h, "me")), "me", "06:30", "14:30")).toBe("06:30–14:30"));
  it("legacy assignment without hours shows the task hours", () =>
    expect(soldierRange(undefined, "me", "23:00", "07:00")).toBe("23:00–07:00"));
});
