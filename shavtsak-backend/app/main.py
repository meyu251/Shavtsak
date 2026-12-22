"""
main.py — נקודת הכניסה של השרת.
כאן מגדירים את האפליקציה ורושמים את כל ה-routes.
"""

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.orm import Session
from app.config import FRONTEND_URL, IS_DEV
from app.database import get_db
from app.routers import auth, soldiers, sections, tasks, assignments, contacts, companies

app = FastAPI(
    title="שבצק API",
    description="בקאנד לאפליקציית שיבוץ יחידתי",
    version="1.0.0",
    docs_url="/docs" if IS_DEV else None,
    redoc_url=None,
    openapi_url="/openapi.json" if IS_DEV else None,
)

# CORS — מאפשר לפרונטאנד Next.js לדבר עם הבקאנד
# בדיקה מהטלפון עוברת דרך ה-proxy של Next, ולכן אין צורך לפתוח כתובות IP. אין עוגיות, לכן בלי credentials.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_URL] + (["http://localhost:3000"] if IS_DEV else []),
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def security_headers(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    return response


# רישום כל ה-routers
app.include_router(auth.router)
app.include_router(soldiers.router)
app.include_router(sections.router)
app.include_router(companies.router)
app.include_router(tasks.router)
app.include_router(assignments.router)
app.include_router(contacts.router)


@app.get("/")
def root():
    return {"status": "ok", "message": "שבצק API פועל"}


@app.get("/health")
def health(db: Session = Depends(get_db)):
    """לבדיקת הבריאות ב-Render: נכשל אם בסיס הנתונים לא זמין."""
    db.execute(text("SELECT 1"))
    return {"status": "ok"}
