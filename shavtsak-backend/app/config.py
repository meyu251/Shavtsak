"""config.py — משתני סביבה. ברירת המחדל היא production: אם חסר סוד, השרת מסרב לעלות."""
import os
from dotenv import load_dotenv

load_dotenv()

IS_DEV = os.getenv("ENVIRONMENT", "production") == "development"


def required(name: str, dev_default: str) -> str:
    value = os.getenv(name)
    if value:
        return value
    if IS_DEV:
        return dev_default
    raise RuntimeError(f"חסר משתנה הסביבה {name}. בפיתוח מקומי הוסף ENVIRONMENT=development לקובץ .env")


SECRET_KEY = required("SECRET_KEY", "dev-secret-key")
if not IS_DEV and SECRET_KEY == "dev-secret-key":
    raise RuntimeError("SECRET_KEY הוא ערך הפיתוח הידוע. הגדר ערך אקראי")
FRONTEND_URL = required("FRONTEND_URL", "http://localhost:3000").rstrip("/")
BACKEND_URL = required("BACKEND_URL", "http://localhost:8000").rstrip("/")
