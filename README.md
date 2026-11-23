# Shavtsak

Hebrew RTL web app for military unit force scheduling.
Full-stack monorepo: Next.js frontend + FastAPI backend.

## Starting the dev environment

Run both servers in parallel (two terminals):

### Backend
```bash
cd shavtsak-backend
venv\Scripts\activate
uvicorn app.main:app --reload
```
Runs on: http://localhost:8000

### Frontend
```bash
cd shavtsak-app
npm run dev
```
Runs on: http://localhost:3000

---

## After pulling / new migration

```bash
cd shavtsak-backend
venv\Scripts\activate
python -m alembic upgrade head
```

## Demo data (fresh database)

Run on an empty PostgreSQL database (set `DATABASE_URL` in `shavtsak-backend/.env`):

```bash
cd shavtsak-backend
venv\Scripts\activate
python -m alembic upgrade head
python seed.py
```

All demo users log in on the regular login screen with password `123456`:

| Personal number | User | Role |
|---|---|---|
| 1000001 | איתן ברוש | Company commander (פלוגה א), has the DEV impersonation panel |
| 1000002 | יואב אלמוג | Section commander, מחלקה 1 |
| 1000003 | עומר ארז | Section commander, מחלקה 2 |
| 1000004–1000008 | | Soldiers |
| 1000009 | מיכל ערבה | Section commander of a separate, independent unit (to check data isolation) |

The DEV button (top of every inner page, for 1000001) lets you switch to any user without logging out.

## Local network (phone testing)

```bash
# Backend
uvicorn app.main:app --reload --host 0.0.0.0

# Frontend (from shavtsak-app/)
npm run dev -- --experimental-https=false
```

## One-time: grant developer access

To enable the impersonation dev panel for your account, run once after first Google login:

```bash
cd shavtsak-backend
venv\Scripts\activate
python -c "
from app.database import SessionLocal
from app import models
db = SessionLocal()
user = db.query(models.User).filter(models.User.email == 'YOUR_EMAIL').first()
user.is_developer = True
db.commit()
print('Done')
db.close()
"
```
