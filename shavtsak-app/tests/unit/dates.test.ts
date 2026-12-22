import { describe, expect, it, vi, afterEach } from "vitest";
import { addDays, getWeekStart, parseDate, todayStr } from "@/lib/dates";

// vitest.config.ts pins TZ=Asia/Jerusalem, so these run the same on any machine.
afterEach(() => { vi.useRealTimers(); });

describe("dates (QA-14)", () => {
  it("at 01:00 Israel time 'today' is the Israeli date, not the UTC one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T23:00:00Z")); // 01:00 on 10.12 in Israel
    expect(todayStr()).toBe("2026-12-10");
  });
  it("'previous day' across the end of daylight saving does not skip a day", () =>
    expect(addDays("2026-10-25", -1)).toBe("2026-10-24"));
  it("'next day' across the start of daylight saving", () => expect(addDays("2027-03-26", 1)).toBe("2027-03-27"));
  it("month and year boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });
  it("week starts on Sunday", () => {
    expect(getWeekStart("2026-12-23")).toBe("2026-12-20");
    expect(getWeekStart("2026-12-20")).toBe("2026-12-20");
  });
  it("parseDate is local midnight", () => expect(parseDate("2026-12-23").getHours()).toBe(0));
});
