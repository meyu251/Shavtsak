/* eslint-disable @typescript-eslint/no-explicit-any */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test as base, expect, type Page, type APIRequestContext } from "@playwright/test";

export { expect };
export const CC = "1000001", SC1 = "1000002", SC2 = "1000003", SOLDIER = "1000005"; // see README
export const PASSWORD = "123456";

export type Api = {
  token: string; soldier: { id: string };
  call: (method: string, url: string, data?: unknown) => Promise<{ status: number; body: any }>;
};

export async function apiAs(request: APIRequestContext, identifier: string): Promise<Api> {
  const r = await request.post("/api/auth/password/login", { data: { identifier, password: PASSWORD } });
  expect(r.ok()).toBeTruthy();
  const { access_token: token, soldier } = await r.json();
  return {
    token, soldier,
    call: async (method, url, data) => {
      const res = await request.fetch(`/api${url}`, { method, data, headers: { Authorization: `Bearer ${token}` } });
      return { status: res.status(), body: await res.json().catch(() => null) };
    },
  };
}

/** Skip the login screen: put the session where the app keeps it. */
export async function enter(page: Page, api: Api, url: string) {
  await page.addInitScript(([t, s]) => {
    if (sessionStorage.getItem("seeded")) return;      // only once, so logout tests stay honest
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("shavtsak_token", t);
    localStorage.setItem("shavtsak_current_user", s);
  }, [api.token, JSON.stringify(api.soldier)]);
  await page.goto(url);
}

export const hours = (from: number, n: number) => Array.from({ length: n }, (_, i) => `${String((from + i) % 24).padStart(2, "0")}:00`);
export const slots = (hs: string[], ...ids: string[]) => hs.map(hour => ({ hour, soldierIds: ids }));

/** Every test starts from the demo data. */
export const test = base.extend<{ fresh: void }>({
  // eslint-disable-next-line no-empty-pattern
  fresh: [async ({}, use) => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("e2e wipes the DB: DATABASE_URL must be local");
    execFileSync("python", ["seed.py", "--reset"], { cwd: path.resolve(__dirname, "../../../shavtsak-backend"), stdio: "ignore" });
    await use();
  }, { auto: true }],
});

/** Local calendar date in Israel, YYYY-MM-DD */
export const ilDate = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
