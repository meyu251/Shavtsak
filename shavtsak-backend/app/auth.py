"""
auth.py — יצירה ואימות של JWT tokens.
JWT = JSON Web Token. זה כמו "תג כניסה" דיגיטלי שהשרת מנפיק.
"""

import os
from datetime import datetime, timedelta, timezone
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from sqlalchemy.orm import Session
from app import models
from app.config import SECRET_KEY
from app.database import get_db

ALGORITHM = "HS256"
EXPIRE_HOURS = int(os.getenv("ACCESS_TOKEN_EXPIRE_HOURS", "24"))

security = HTTPBearer()


def _encode(payload: dict, ttl: timedelta) -> str:
    return jwt.encode({**payload, "exp": datetime.now(timezone.utc) + ttl}, SECRET_KEY, algorithm=ALGORITHM)


def create_token(soldier_id: str, version: int = 0, impersonator: str | None = None) -> str:
    """tv = גרסת החשבון; העלאתה מבטלת את כל התגים הקודמים. imp = המפתח שמתחזה."""
    payload = {"sub": soldier_id, "tv": version}
    if impersonator:
        return _encode({**payload, "imp": impersonator}, timedelta(hours=1))
    return _encode(payload, timedelta(hours=EXPIRE_HOURS))


def create_claim_token(user_id: str) -> str:
    """הוכחה קצרת מועד לכניסת Google שהסתיימה בלי חייל מקושר."""
    return _encode({"claim": user_id}, timedelta(minutes=15))


def read_claim_token(token: str) -> str:
    try:
        return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])["claim"]
    except (JWTError, KeyError):
        raise HTTPException(status_code=400, detail="הקישור לחשבון Google פג תוקף. התחבר מחדש")


def unauthorized(detail: str = "טוקן לא תקין או פג תוקף"):
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail, headers={"WWW-Authenticate": "Bearer"})


def get_current_soldier(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db),
) -> models.Soldier:
    """מאמת את ה-JWT ומחזיר את החייל. כל סיבה לפסילה מחזירה 401, כדי שהמסך יחזור לכניסה."""
    try:
        payload = jwt.decode(credentials.credentials, SECRET_KEY, algorithms=[ALGORITHM])
        soldier_id = payload["sub"]
    except (JWTError, KeyError):
        raise unauthorized()

    soldier = db.query(models.Soldier).filter(models.Soldier.id == soldier_id).first()
    if not soldier or not soldier.isActive:
        raise unauthorized("החשבון לא פעיל")
    user = db.query(models.User).filter(models.User.soldier_id == soldier_id).first()
    if payload.get("tv", 0) != (user.token_version if user else 0):
        raise unauthorized()
    soldier.impersonator = payload.get("imp")  # תכונה זמנית, לא עמודה
    if soldier.impersonator:
        dev = db.query(models.User).filter(models.User.id == soldier.impersonator).first()
        if not dev or not dev.is_developer:
            raise unauthorized()
    return soldier


def forbid_impersonation(actor: models.Soldier):
    if getattr(actor, "impersonator", None):
        raise HTTPException(status_code=403, detail="הפעולה חסומה בזמן התחזות")
