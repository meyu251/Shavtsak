"""
ratelimit.py — הגבלת קצב בזיכרון. מספיק לשרת אחד; עם כמה תהליכים כל אחד סופר לעצמו.
יחידה שלמה יכולה לצאת מאותה כתובת רשת, לכן המכסות לפי כתובת גבוהות והעיקר הוא המכסה לפי חשבון.
ב-Render צריך FORWARDED_ALLOW_IPS=* כדי ש-client_ip יהיה של המשתמש ולא של ה-proxy.
"""
import time
from collections import defaultdict, deque
from threading import Lock
from fastapi import HTTPException, Request

_hits: dict[str, deque] = defaultdict(deque)
_lock = Lock()


def reset():
    _hits.clear()


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "?"


def limit(key: str, count: int, seconds: int, record: bool = True):
    """record=False רק בודק; לשימוש כשסופרים כישלונות בלבד (ראה hit)."""
    now = time.monotonic()
    with _lock:
        if len(_hits) > 10_000:
            for k in [k for k, q in _hits.items() if not q or q[-1] < now - 3600]:
                del _hits[k]
        q = _hits[key]
        while q and q[0] <= now - seconds:
            q.popleft()
        if len(q) >= count:
            raise HTTPException(status_code=429, detail="יותר מדי ניסיונות. נסה שוב בעוד כמה דקות",
                                headers={"Retry-After": str(seconds)})
        if record:
            q.append(now)


def hit(key: str):
    with _lock:
        _hits[key].append(time.monotonic())
