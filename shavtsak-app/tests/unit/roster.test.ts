import { describe, expect, it } from "vitest";
import {
  coverage, formatRange, gapText, rosterRows, shiftMinutes, soldierRanges, splitEvenly, statusLabel, taskBlocks,
} from "@/lib/roster";
import type { TaskTemplate } from "@/lib/types";

const task = (startTime: string, endTime: string, requiredCount = 1, name = "משימה", id = "t"): TaskTemplate =>
  ({ id, name, startTime, endTime, requiredCount, location: "", notes: "", hourly: true });
const slot = (hour: string, ...soldierIds: string[]) => ({ hour, soldierIds });
const hoursOf = (slots: { hour: string; soldierIds: string[] }[], id: string) => slots.filter(s => s.soldierIds.includes(id)).length;

describe("ranges in Hebrew", () => {
  it("uses the word עד, not a dash", () => expect(formatRange("15:00", "23:00")).toBe("15:00 עד 23:00"));
  it("23:59 is shown as 24:00", () => expect(formatRange("00:00", "23:59")).toBe("00:00 עד 24:00"));
  it("night shift keeps start then end", () => expect(formatRange("23:00", "07:00")).toBe("23:00 עד 07:00"));
});

describe("shift length and blocks", () => {
  it("night crossing midnight is 8 hours", () => expect(shiftMinutes("23:00", "07:00")).toBe(480));
  it("same start and end is a full day", () => expect(shiftMinutes("07:00", "07:00")).toBe(1440));
  it("23:59 means midnight", () => expect(shiftMinutes("00:00", "23:59")).toBe(1440));
  it("half hours: blocks start at :30 and the last one ends at the task end", () =>
    expect(taskBlocks(task("06:30", "09:00"))).toEqual([
      { hour: "06:30", from: "06:30", to: "07:30" },
      { hour: "07:30", from: "07:30", to: "08:30" },
      { hour: "08:30", from: "08:30", to: "09:00" },
    ]));
  it("a 30 minute duty is one short block", () =>
    expect(taskBlocks(task("08:15", "08:45"))).toEqual([{ hour: "08:15", from: "08:15", to: "08:45" }]));
  it("night blocks run across midnight in shift order", () =>
    expect(taskBlocks(task("22:00", "01:00")).map(b => b.hour)).toEqual(["22:00", "23:00", "00:00"]));
});

describe("coverage", () => {
  it("no assignment: everything missing", () => {
    const c = coverage(task("07:00", "10:00", 2), undefined);
    expect(c.missing).toBe(2);
    expect(c.partial).toBe(false);
    expect(c.gaps).toEqual([{ from: "07:00", to: "10:00", missing: 2 }]);
  });
  it("full", () => {
    const c = coverage(task("07:00", "09:00", 1), [slot("07:00", "a"), slot("08:00", "b")]);
    expect(c.missing).toBe(0);
    expect(c.gaps).toEqual([]);
  });
  it("a hole in the middle of a night post is reported with its hours", () => {
    const t = task("19:00", "07:00", 2);
    const slots = ["19:00","20:00","21:00","22:00","23:00","00:00","01:00","02:00","03:00","04:00","05:00","06:00"]
      .map(h => slot(h, "a", ...(h >= "01:00" && h < "04:00" ? [] : ["b"])));
    const c = coverage(t, slots);
    expect(c.missing).toBe(1);
    expect(c.partial).toBe(true);
    expect(c.gaps).toEqual([{ from: "01:00", to: "04:00", missing: 1 }]);
    expect(gapText(c.gaps[0])).toBe("חסר 1 מ־01:00 עד 04:00");
  });
  it("2/2 in the old screen but most hours empty is not full", () => {
    const c = coverage(task("07:00", "19:00", 2), [slot("07:00", "a"), slot("08:00", "b")]);
    expect(c.missing).toBe(2);
    expect(c.gaps).toEqual([{ from: "07:00", to: "09:00", missing: 1 }, { from: "09:00", to: "19:00", missing: 2 }]);
  });
  it("the same soldier twice in an hour counts once", () =>
    expect(coverage(task("07:00", "08:00", 2), [slot("07:00", "a", "a")]).missing).toBe(1));
  it("slots for hours outside the task are ignored", () =>
    expect(coverage(task("07:00", "08:00", 1), [slot("09:00", "a")]).missing).toBe(1));
  it("labels", () => {
    expect(statusLabel(0)).toBe("מלא");
    expect(statusLabel(1)).toBe("חסר 1");
    expect(statusLabel(3)).toBe("חסרים 3");
  });
});

describe("splitEvenly", () => {
  it("up to the required count everyone gets every hour", () => {
    const s = splitEvenly(task("07:00", "10:00", 2), ["a", "b"]);
    expect(s).toEqual([slot("07:00", "a", "b"), slot("08:00", "a", "b"), slot("09:00", "a", "b")]);
  });
  it("nobody selected: every hour is empty", () =>
    expect(splitEvenly(task("07:00", "09:00", 1), [])).toEqual([slot("07:00"), slot("08:00")]));
  it("2 per hour, 12 hours, 4 soldiers: 6 hours each and every hour is full", () => {
    const t = task("07:00", "19:00", 2);
    const s = splitEvenly(t, ["a", "b", "c", "d"]);
    for (const id of "abcd") expect(hoursOf(s, id)).toBe(6);
    expect(coverage(t, s).missing).toBe(0);
    expect(soldierRanges(t, s, "a")).toEqual([{ from: "07:00", to: "13:00" }]);
    expect(soldierRanges(t, s, "b")).toEqual([{ from: "13:00", to: "19:00" }]);
  });
  it("uneven: 1 per hour, 8 hours, 3 soldiers get 3, 2, 3 hours with no hour twice", () => {
    const t = task("23:00", "07:00", 1);
    const s = splitEvenly(t, ["a", "b", "c"]);
    expect(["a", "b", "c"].map(id => hoursOf(s, id))).toEqual([3, 2, 3]);
    expect(s.every(x => x.soldierIds.length === 1)).toBe(true);
    expect(soldierRanges(t, s, "a")).toEqual([{ from: "23:00", to: "02:00" }]);
    expect(soldierRanges(t, s, "c")).toEqual([{ from: "04:00", to: "07:00" }]);
  });
  it("a share that wraps gives two ranges and never the same hour twice", () => {
    const t = task("19:00", "07:00", 2);
    const s = splitEvenly(t, ["a", "b", "c"]);
    expect(s.every(x => new Set(x.soldierIds).size === x.soldierIds.length && x.soldierIds.length === 2)).toBe(true);
    // shift order: the evening part first, then the end of the night
    expect(soldierRanges(t, s, "b")).toEqual([{ from: "19:00", to: "23:00" }, { from: "03:00", to: "07:00" }]);
  });
  it("half-hour task keeps its own hour keys", () =>
    expect(splitEvenly(task("06:30", "08:30", 1), ["a", "b"])).toEqual([slot("06:30", "a"), slot("07:30", "b")]));
  it("duplicates in the selection count once", () =>
    expect(splitEvenly(task("07:00", "08:00", 2), ["a", "a"])).toEqual([slot("07:00", "a")]));
});

describe("rows and ranges", () => {
  it("rosterRows merges equal hours across midnight", () =>
    expect(rosterRows(task("23:00", "02:00"), [slot("23:00", "a"), slot("00:00", "a"), slot("01:00", "b")])).toEqual([
      { from: "23:00", to: "01:00", soldierIds: ["a"] },
      { from: "01:00", to: "02:00", soldierIds: ["b"] },
    ]));
  it("soldierRanges with no hours is empty", () => expect(soldierRanges(task("07:00", "09:00"), [], "a")).toEqual([]));
});

