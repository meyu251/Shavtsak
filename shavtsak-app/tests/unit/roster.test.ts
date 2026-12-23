import { describe, expect, it } from "vitest";
import {
  coverage, dayLabel, describeWarning, formatRange, gapText, missingSummary, rosterRows, shareText, shiftMinutes,
  soldierRanges, splitEvenly, statusLabel, taskBlocks, whatsappUrl, worstWarning,
  overHours, overText, newOver,
} from "@/lib/roster";
import type { ShiftWarning, TaskTemplate } from "@/lib/types";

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
  it("over-staffing is counted, not hidden", () => {
    const c = coverage(task("07:00", "09:00", 1), [slot("07:00", "a", "b", "c"), slot("08:00", "a")]);
    expect(c.missing).toBe(0);
    expect(c.over).toBe(2);
    expect(statusLabel(c.missing, c.over)).toBe("עודף 2");
  });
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

describe("missingSummary", () => {
  it("one person", () => expect(missingSummary(1, 1)).toBe("חסר אדם אחד במשימה אחת"));
  it("several people in one task", () => expect(missingSummary(3, 1)).toBe("חסרים 3 אנשים במשימה אחת"));
  it("several tasks", () => expect(missingSummary(5, 2)).toBe("חסרים 5 אנשים ב־2 משימות"));
  it("nothing missing", () => expect(missingSummary(0, 0)).toBe("כל המשימות מאוישות"));
});

describe("dayLabel", () => {
  it("weekday and day/month", () => expect(dayLabel("2026-12-23")).toBe("יום ד׳ 23/12"));
  it("Saturday is שבת", () => expect(dayLabel("2026-12-26")).toBe("שבת 26/12"));
});

describe("shareText", () => {
  const soldiers = [
    { id: "1", firstName: "רועי", lastName: "דקל", phone: "050-0000001", personalNumber: "9990001", idNumber: "000000018", address: "רחוב הדוגמה 1" },
    { id: "2", firstName: "נדב", lastName: "אורן", phone: "050-0000002", personalNumber: "9990002" },
    { id: "3", firstName: "תומר", lastName: "הדס", phone: "050-0000003", personalNumber: "9990003" },
  ];
  const morning = { ...task("07:00", "15:00", 2, "סיור בוקר", "m"), hourly: false };
  const night = task("19:00", "07:00", 1, "עמדה צפונית", "n");
  const kitchen = task("06:00", "20:00", 2, "מטבח", "k");
  const date = "2026-12-23";
  const text = shareText(date, [night, kitchen, morning], [
    { taskId: "m", date, soldierIds: ["1", "2"], slots: [] },
    { taskId: "n", date, soldierIds: ["3"], slots: ["19:00","20:00","21:00","22:00","23:00","00:00"].map(h => slot(h, "3")) },
    { taskId: "m", date: "2026-12-24", soldierIds: ["3"], slots: [] },
  ], soldiers);

  it("matches the agreed format", () => expect(text).toBe([
    '*שבצ"ק יום ד׳ 23/12*',
    "*מטבח* 06:00 עד 20:00\n  חסרים 2",
    "*סיור בוקר* 07:00 עד 15:00\n  רועי דקל, נדב אורן",
    "*עמדה צפונית* 19:00 עד 07:00\n  19:00 עד 01:00 תומר הדס\n  חסר 1 מ־01:00 עד 07:00",
  ].join("\n\n")));
  it("never contains phones, personal numbers, ID numbers or addresses", () => {
    for (const s of soldiers) for (const v of [s.phone, s.personalNumber, s.idNumber, s.address]) if (v) expect(text).not.toContain(v);
    expect(text).not.toMatch(/\d{7,}/);
  });
  it("ignores other days", () => expect(text).not.toContain("24/12"));
  it("whatsapp link encodes the text", () => {
    const url = whatsappUrl("שבצ\"ק 15:00 עד 23:00\nשורה");
    expect(url.startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(url.split("text=")[1])).toBe("שבצ\"ק 15:00 עד 23:00\nשורה");
  });
});

describe("describeWarning (wording only, the server computes warnings)", () => {
  const night = { date: "2026-12-22", taskId: "3", taskName: "סיור לילה", start: "2026-12-22T23:00", end: "2026-12-23T07:00" };
  const morning = { date: "2026-12-23", taskId: "1", taskName: "סיור בוקר", start: "2026-12-23T07:00", end: "2026-12-23T15:00" };
  const rest = (h: number): ShiftWarning => ({ soldierId: "5", type: "rest", restHours: h, first: night, second: morning });
  it("editing the later shift describes the earlier one", () =>
    expect(describeWarning(rest(0), { taskId: "1", date: "2026-12-23" })).toEqual({ title: "אין מנוחה", text: "סיור לילה עד 07:00, בלי מנוחה" }));
  it("editing the earlier shift describes the later one; some rest is 'short rest', not 'no rest'", () =>
    expect(describeWarning(rest(2.5), { taskId: "3", date: "2026-12-22" })).toEqual({ title: "מנוחה קצרה", text: "סיור בוקר מ־07:00, 2.5 שעות מנוחה" }));
  it("a shift that ends at the next midnight ends at 24:00, not 00:00", () => {
    const duty = { date: "2026-12-23", taskId: "5", taskName: "תורן", start: "2026-12-23T00:00", end: "2026-12-24T00:00" };
    expect(describeWarning({ soldierId: "5", type: "overlap", restHours: null, first: duty, second: morning }, { taskId: "1", date: "2026-12-23" }).text)
      .toBe("תורן מ־00:00 עד 24:00");
    const next = { date: "2026-12-24", taskId: "1", taskName: "סיור בוקר", start: "2026-12-24T03:00", end: "2026-12-24T11:00" };
    expect(describeWarning({ soldierId: "5", type: "rest", restHours: 3, first: duty, second: next }, { taskId: "1", date: "2026-12-24" }).text)
      .toBe("תורן עד 24:00, 3 שעות מנוחה");
  });
  it("worstWarning prefers an overlap, then the shortest rest", () => {
    const overlap: ShiftWarning = { soldierId: "5", type: "overlap", restHours: null, first: night, second: morning };
    expect(worstWarning([rest(2), overlap, rest(0)])).toBe(overlap);
    expect(worstWarning([rest(2), rest(0.5)])?.restHours).toBe(0.5);
    expect(worstWarning([])).toBeUndefined();
  });
  it("one hour", () => expect(describeWarning(rest(1), { taskId: "1", date: "2026-12-23" }).text).toContain("שעה אחת מנוחה"));
  it("overlap shows the other shift's hours", () =>
    expect(describeWarning({ soldierId: "5", type: "overlap", restHours: null, first: { ...morning, taskId: "9", taskName: 'ש"ג', start: "2026-12-23T06:30", end: "2026-12-23T14:30" }, second: morning }, { taskId: "1", date: "2026-12-23" }))
      .toEqual({ title: "חפיפה", text: 'ש"ג מ־06:30 עד 14:30' }));
});

describe("over-staffing per hour", () => {
  const guard = { startTime: "22:00", endTime: "02:00", requiredCount: 1 };
  const slots = [
    { hour: "22:00", soldierIds: ["a"] },
    { hour: "23:00", soldierIds: ["a", "b"] },
    { hour: "00:00", soldierIds: ["a", "b"] },
    { hour: "01:00", soldierIds: ["b"] },
  ];

  it("lists every over-staffed hour separately, adjacent hours are not merged", () => {
    const over = overHours(guard, coverage(guard, slots));
    expect(over.map(o => o.hour)).toEqual(["23:00", "00:00"]);
    expect(over.map(overText)).toEqual(["23:00 עד 00:00: משובצים 2, נדרש 1", "00:00 עד 01:00: משובצים 2, נדרש 1"]);
  });

  it("a patrol of 3 with 4 in one hour is flagged only for that hour", () => {
    const patrol = { startTime: "07:00", endTime: "10:00", requiredCount: 3 };
    const s = [
      { hour: "07:00", soldierIds: ["a", "b", "c"] },
      { hour: "08:00", soldierIds: ["a", "b", "c", "d"] },
      { hour: "09:00", soldierIds: ["a", "b", "c"] },
    ];
    expect(overHours(patrol, coverage(patrol, s))).toEqual([{ hour: "08:00", from: "08:00", to: "09:00", count: 4, required: 3 }]);
  });

  it("exactly the required number is not over", () => {
    const full = [{ hour: "22:00", soldierIds: ["a"] }, { hour: "23:00", soldierIds: ["b"] }, { hour: "00:00", soldierIds: ["a"] }, { hour: "01:00", soldierIds: ["b"] }];
    expect(overHours(guard, coverage(guard, full))).toEqual([]);
  });

  it("the last block of a task ending at 23:59 reads 24:00", () => {
    const t = { startTime: "22:00", endTime: "23:59", requiredCount: 1 };
    const over = overHours(t, coverage(t, [{ hour: "23:00", soldierIds: ["a", "b"] }]));
    expect(overText(over[0])).toBe("23:00 עד 24:00: משובצים 2, נדרש 1");
  });

  it("asks again only for new or bigger over-staffing, not for what was already saved", () => {
    const before = overHours(guard, coverage(guard, slots));
    expect(newOver(before, before)).toEqual([]);
    const more = slots.map(s => s.hour === "01:00" ? { ...s, soldierIds: ["b", "c"] } : s);
    expect(newOver(before, overHours(guard, coverage(guard, more))).map(o => o.hour)).toEqual(["01:00"]);
    const bigger = slots.map(s => s.hour === "23:00" ? { ...s, soldierIds: ["a", "b", "c"] } : s);
    expect(newOver(before, overHours(guard, coverage(guard, bigger))).map(o => o.hour)).toEqual(["23:00"]);
  });
});
