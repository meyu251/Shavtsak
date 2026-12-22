"""audit.py — רישום פעולות רגישות. השורה נשמרת באותה טרנזקציה של הפעולה עצמה."""
import json
from sqlalchemy.orm import Session
from app import models


def record(db: Session, actor: models.Soldier | None, action: str, target_id: str | None = None, **detail):
    db.add(models.AuditLog(
        actor_soldier_id=actor.id if actor else None,
        impersonator_user_id=getattr(actor, "impersonator", None),
        action=action, target_id=target_id,
        detail=json.dumps(detail, ensure_ascii=False) if detail else None,
    ))
