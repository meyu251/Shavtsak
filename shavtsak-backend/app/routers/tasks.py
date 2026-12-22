from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import List
from app.database import get_db
from app import models, schemas
from app.auth import get_current_soldier
from app.isolation import get_actor_company_id
from app import audit, permissions as perms
import uuid

router = APIRouter(prefix="/tasks", tags=["tasks"])


@router.get("", response_model=List[schemas.TaskOut])
def get_tasks(includeArchived: bool = False, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    company_id = get_actor_company_id(actor, db)
    if company_id is None:
        return []
    q = db.query(models.TaskTemplate).filter(models.TaskTemplate.company_id == company_id)
    if not includeArchived:
        q = q.filter(models.TaskTemplate.archived_at.is_(None))
    return q.order_by(models.TaskTemplate.startTime, models.TaskTemplate.name).all()


@router.post("", response_model=schemas.TaskOut)
def add_task(body: schemas.TaskCreate, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    perms.require(perms.can_manage_tasks(actor), "אין הרשאה לנהל משימות")
    company_id = get_actor_company_id(actor, db)
    if company_id is None:
        raise HTTPException(status_code=403, detail="לא משויך לפלוגה")
    task = models.TaskTemplate(id=str(uuid.uuid4()), company_id=company_id, **body.model_dump())
    db.add(task)
    db.commit()
    db.refresh(task)
    return task


@router.put("/{task_id}", response_model=schemas.TaskOut)
def update_task(task_id: str, body: schemas.TaskUpdate, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    perms.require(perms.can_manage_tasks(actor), "אין הרשאה לנהל משימות")
    task = db.query(models.TaskTemplate).filter(models.TaskTemplate.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="משימה לא נמצאה")
    company_id = get_actor_company_id(actor, db)
    if task.company_id != company_id:
        raise HTTPException(status_code=403, detail="אין הרשאה")
    hours_changed = (body.startTime, body.endTime) != (task.startTime, task.endTime)
    if hours_changed and db.query(models.Assignment).filter(models.Assignment.taskId == task_id).first():
        # שיבוצים קיימים נעשו על השעות הישנות: המשימה הישנה עוברת לארכיון איתם, והחדשה מחליפה אותה
        audit.record(db, actor, "task.replace", task_id, old=[task.startTime, task.endTime], new=[body.startTime, body.endTime])
        task.archived_at = datetime.now(timezone.utc)
        task = models.TaskTemplate(company_id=company_id)
        db.add(task)
    for field, value in body.model_dump().items():
        setattr(task, field, value)
    db.commit()
    db.refresh(task)
    return task


@router.delete("/{task_id}")
def delete_task(task_id: str, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    perms.require(perms.can_manage_tasks(actor), "אין הרשאה לנהל משימות")
    task = db.query(models.TaskTemplate).filter(models.TaskTemplate.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="משימה לא נמצאה")
    company_id = get_actor_company_id(actor, db)
    if task.company_id != company_id:
        raise HTTPException(status_code=403, detail="אין הרשאה")
    kept = db.query(models.Assignment).filter(models.Assignment.taskId == task_id).count()
    if kept:
        task.archived_at = datetime.now(timezone.utc)  # השיבוצים נשמרים
    else:
        db.delete(task)
    audit.record(db, actor, "task.archive" if kept else "task.delete", task_id, name=task.name)
    db.commit()
    return {"ok": True, "archived": bool(kept), "keptAssignments": kept}


@router.post("/{task_id}/restore", response_model=schemas.TaskOut)
def restore_task(task_id: str, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    perms.require(perms.can_manage_tasks(actor), "אין הרשאה לנהל משימות")
    task = db.query(models.TaskTemplate).filter(models.TaskTemplate.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="משימה לא נמצאה")
    perms.require(task.company_id == get_actor_company_id(actor, db), "אין הרשאה")
    task.archived_at = None
    db.commit()
    return task
