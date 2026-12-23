# CLAUDE.md

Guidance for Claude (Claude Code and claude.ai) working in this repository.
**Start every new session by reading `docs/STATUS.md`**: current state, the owner's decisions, open questions and the next tasks.

## Project

**Shavtsak (שבצ"ק)**: a Hebrew RTL web app for scheduling a military unit's duties (guard posts, patrols, standby).
Monorepo: Next.js frontend (`shavtsak-app/`) + FastAPI backend (`shavtsak-backend/`) + PostgreSQL.

The owner, Meir, is a CS student and a reservist platoon sergeant. He understands the architecture but does not
write this code himself. Explain decisions in plain Hebrew, step by step; ask before anything irreversible.

## Hard rules

- **No real personal data, ever**, in code, tests, seeds, commits, screenshots or issues. Real data was once
  committed and the whole history had to be rewritten. Demo data uses invented names only (see `seed.py`); invented
  phones and personal numbers (1000001…). `*.xlsx` is ignored on purpose.
- The repo is **public**. Never commit `.env`, keys, tokens or connection strings.
- **Never push to `master`** (it auto-deploys: Vercel = frontend, Render = backend). Work on a branch; Meir merges
  after his visual check.
- Bug fix = a failing test first. Every commit leaves backend tests, vitest, lint and build green.
- **Visibility is per screen**, not global (a soldier sees the whole company's roster and phonebook, but only some
  fields, and only his own personal items such as future home-leave). The table "מי רואה מה" in `docs/STATUS.md` is
  the source of truth; any new screen or field must be added there first.
- The server decides permissions. `lib/permissions.ts` only mirrors it for the UI and must stay in sync
  (`tests/unit/permissions.test.ts` checks this).

## Commands

```bash
# Backend (from shavtsak-backend/; Windows: venv\Scripts\activate, Linux/Mac: source venv/bin/activate)
uvicorn app.main:app --reload            # API on :8000 (needs .env, see .env.example)
python -m alembic upgrade head           # after every pull
python seed.py --reset                   # demo data (wipes the DB in DATABASE_URL)
pytest -q                                # needs TEST_DATABASE_URL = an EMPTY test-only Postgres DB (wiped per test)

# Frontend (from shavtsak-app/)
npm run dev                              # :3000, proxies /api/* to API_PROXY_TARGET (default localhost:8000)
npm run lint && npm test && npm run build    # lint, vitest, production build + TypeScript check
npm run e2e                              # Playwright; both servers running; RESETS the backend's (local) DB
```

Windows shortcuts: `update.bat` (pull, deps, migrations, optional demo reset, build), `start.bat` (both servers).
CI (`.github/workflows/ci.yml`) runs backend tests (coverage ≥ 85%), lint + vitest + build, and e2e on every push.

### Environment
- Backend `.env`: `ENVIRONMENT=development` locally. **Without it the server treats itself as production** and
  refuses to start unless `SECRET_KEY` (random, not the dev default), `FRONTEND_URL` and `BACKEND_URL` are set.
  Also `DATABASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- Production: Render needs all of the above with `ENVIRONMENT=production`; Vercel needs `NEXT_PUBLIC_API_URL`.
- Deploy order when a change spans both: frontend → `alembic upgrade head` → backend.

## Architecture

**Request flow:** browser → Next.js (`/api/*` rewrite in `next.config.ts`) → FastAPI. In production
`NEXT_PUBLIC_API_URL` points straight at Render; CORS allows only `FRONTEND_URL` (+ localhost:3000 in dev).
All frontend API calls go through `lib/api.ts`.

**Auth:** JWT (HS256) in `localStorage` (`shavtsak_token`), with `token_version` on `users` so deactivating a soldier
or changing a password ends existing sessions. Password login by personal number; Google OAuth (with `state`).
Developer impersonation (`users.is_developer`) is audited (`audit_log`) and expires after 1 hour.
There is no password-less login endpoint; do not add one.

**Data model (`app/models.py`, source of truth; migrations by Alembic, never `create_all`):**
- `companies` → `sections` → `soldiers`; `users` links a login to a soldier.
- `task_templates`: name, `startTime`/`endTime` ("HH:MM", may cross midnight), `requiredCount` (people needed at any
  moment), `hourly` (split into hours), archived instead of deleted.
- `assignments`: one row per task per date, with `version` (optimistic locking → HTTP 409 on a stale save).
- `assignment_soldiers`: who is on it. `hour_slots` + `hour_slot_soldiers`: who is on each hour.
  Coverage of an hour = number of soldiers in that slot vs `requiredCount`.
- Granularity is one hour. Half hours (x:30) are a planned change (see `docs/STATUS.md`).

**Backend layout:**
| Path | Role |
|---|---|
| `app/config.py` | env vars; production by default |
| `app/permissions.py` | all permission rules (`can_edit_soldier`, `outranks`, `can_schedule`…) |
| `app/isolation.py` | which soldiers/sections a user may see (unit isolation) |
| `app/services/schedule.py` | scheduling rules in one place: section scope, rest/overlap warnings (`MIN_REST_HOURS`), 7-day load, copy day (with dry-run) |
| `app/services/shift_time.py` | times, midnight crossing, Israel timezone |
| `app/routers/*.py` | HTTP only: auth, soldiers, sections, companies, tasks, assignments (+ `/schedule/context`, `/schedule/check`, `/schedule/copy`), contacts |
| `app/audit.py`, `app/ratelimit.py` | audit log; rate limits (login, reset codes, bootstrap) |

**Frontend layout:** all pages are `"use client"`, under `app/` (no `src/`): `/login`, `/` (home), `/schedule`
(daily board), `/my-tasks`, `/tasks`, `/soldiers`, `/phonebook`, `/profile`.
| Path | Role |
|---|---|
| `lib/types.ts` | data shapes (`Rank` union is the source of truth) |
| `lib/api.ts` | the only place that calls the backend |
| `lib/permissions.ts` | UI mirror of server permissions; never read `permissionLevel` directly |
| `lib/roster.ts` | pure display logic: coverage per hour, over-staffing, even split, Hebrew ranges ("15:00 עד 23:00"), WhatsApp text. Does NOT compute warnings or load (the server does) |
| `lib/dates.ts`, `lib/timeUtils.ts` | dates in Israel time, hour lists |
| `lib/useAuth.ts` | session + impersonation helpers |
| `components/schedule/` | `SoldierPicker`, `CopySheet`, `ShareSheet` |
| `components/ui/Sheet.tsx` | bottom sheet/dialog used by the schedule screens |

**Tests:** backend `shavtsak-backend/tests/` (permissions matrix and attack tests, schedule rules, migrations, a
simulated week); frontend unit `shavtsak-app/tests/unit/`; e2e `shavtsak-app/tests/e2e/` (core journeys + acceptance
criteria). Known open bugs are `xfail` with a reason.

## Conventions

- RTL everywhere; `dir="ltr"` only on phone, time, date and ID fields. Hebrew UI copy; time ranges as "X עד Y".
- Tailwind only, no CSS files. `AppHeader` on every page. `cursor-pointer` on interactive elements.
- Mobile first (390px, also check 360px). Touch drag-and-drop: `@dnd-kit` only, not the HTML5 drag API.
- Adding a field to `Soldier`: `models.py` + `schemas.py` + Alembic migration + `types.ts`.
- Pydantic: ORM columns snake_case, JSON camelCase (`Field(validation_alias=...)`).
- When generating a migration on SQLite, drop any `op.create_foreign_key` / `op.drop_constraint` lines.

@shavtsak-app/AGENTS.md
