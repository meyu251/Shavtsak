"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { Soldier, TaskTemplate, Assignment, Section, DayContext } from "@/lib/types";
import { fullName, canAccessSchedule } from "@/lib/permissions";
import { useAuth } from "@/lib/useAuth";
import AppHeader from "@/components/AppHeader";
import * as api from "@/lib/api";
import { generateHours, isUniform, buildDisplayRows } from "@/lib/timeUtils";
import { addDays, parseDate, todayStr } from "@/lib/dates";
import { showToast } from "@/components/Toast";
import { SoldierPicker } from "@/components/schedule/SoldierPicker";
import { ShareSheet } from "@/components/schedule/ShareSheet";
import { coverage, shareText } from "@/lib/roster";
import {
  DndContext, closestCenter, DragEndEvent,
  MouseSensor, TouchSensor, useSensor, useSensors,
} from "@dnd-kit/core";
import {
  SortableContext, rectSortingStrategy, useSortable, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

// ── Sortable wrapper for task cards ──────────────────────────────────────────

function SortableCard({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.4 : 1 }}
      {...attributes}
      {...listeners}
    >
      {children}
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function hebrewDate(dateStr: string) {
  return parseDate(dateStr).toLocaleDateString("he-IL", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function SchedulePage() {
  const { currentUser, logout } = useAuth();
  const [date, setDate] = useState(todayStr());
  const [soldiers, setSoldiers] = useState<Soldier[]>([]);
  const [allTasks, setAllTasks] = useState<TaskTemplate[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);

  // Detail view modal
  const [viewingTaskId, setViewingTaskId] = useState<string | null>(null);

  // בחירת חיילים
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [sections, setSections] = useState<Section[]>([]);
  const [context, setContext] = useState<DayContext | null>(null);
  const [sharing, setSharing] = useState(false);

  // Drag-to-reorder (per-user, persisted in localStorage)
  const [taskOrder, setTaskOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
  );

  useEffect(() => {
    Promise.all([api.getSoldiers(), api.getTasks(true), api.getSections()])
      .then(([s, t, sec]) => {
        setSoldiers(s);
        setAllTasks(t);
        setSections(sec);
      })
      .catch(() => showToast('שגיאה בטעינת הנתונים'));
  }, []);

  useEffect(() => {
    let current = true; // מעבר יום מהיר: מתעלמים מתשובה של יום קודם
    const load = () => api.getAssignments(date, date)
      .then(a => { if (current) setAssignments(a); })
      .catch(() => { if (current) showToast('שגיאה בטעינת השיבוצים'); })
      .finally(() => { if (current) setLoading(false); });
    load();
    // חזרה ללשונית אחרי שמפקד אחר שיבץ
    const onFocus = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => { current = false; document.removeEventListener("visibilitychange", onFocus); };
  }, [date]);

  // שעות עומס ואזהרות מהשרת (רק למי שמשבץ; לחייל אין גישה)
  const [contextTick, setContextTick] = useState(0);
  const canLoadContext = !!currentUser && canAccessSchedule(currentUser);
  useEffect(() => {
    if (!canLoadContext) return;
    let live = true;
    api.getDayContext(date).then(c => { if (live) setContext(c); }).catch(() => { if (live) setContext(null); });
    return () => { live = false; };
  }, [date, canLoadContext, contextTick]);
  const loads = useMemo(
    () => Object.fromEntries((context?.date === date ? context.soldiers : []).map(l => [l.soldierId, l.hours])),
    [context, date]
  );

  // משימה בארכיון מוצגת רק ביום שיש לה שיבוץ
  const tasks = useMemo(
    () => allTasks.filter(t => !t.archived || assignments.some(a => a.taskId === t.id && a.date === date)),
    [allTasks, assignments, date]
  );

  // Load/merge saved task order for this user
  useEffect(() => {
    if (!currentUser?.id || tasks.length === 0) return;
    const key = `shavtsak_schedule_order_${currentUser.id}`;
    const raw = localStorage.getItem(key);
    if (raw) {
      try {
        const saved: string[] = JSON.parse(raw);
        const merged = [
          ...saved.filter((id) => tasks.some((t) => t.id === id)),
          ...tasks.filter((t) => !saved.includes(t.id)).map((t) => t.id),
        ];
        // eslint-disable-next-line react-hooks/set-state-in-effect -- reads browser-only state (localStorage/URL) after hydration; doing it during render would mismatch the server HTML
        setTaskOrder(merged);
        return;
      } catch { /* fall through */ }
    }
    setTaskOrder(tasks.map((t) => t.id));
  }, [tasks, currentUser?.id]);

  // Fresh permission data — look up in soldiers array, not stale auth cache
  const currentSoldier = useMemo(
    () => soldiers.find((s) => s.id === currentUser?.id),
    [soldiers, currentUser]
  );
  const canEdit = useMemo(
    () => (currentSoldier ? canAccessSchedule(currentSoldier) : false),
    [currentSoldier]
  );

  const activeSoldiers = useMemo(() => soldiers.filter(s => s.isActive), [soldiers]);

  const dayAssignments = useMemo(
    () => assignments.filter((a) => a.date === date),
    [assignments, date]
  );

  const assignedSoldierIds = useMemo(
    () => new Set(dayAssignments.flatMap((a) => a.soldierIds)),
    [dayAssignments]
  );

  const orderedTasks = useMemo(() => {
    if (!taskOrder.length) return tasks;
    const map = new Map(tasks.map((t) => [t.id, t]));
    return taskOrder.map((id) => map.get(id)).filter(Boolean) as TaskTemplate[];
  }, [tasks, taskOrder]);

  function saveOrder(order: string[]) {
    if (!currentUser?.id) return;
    localStorage.setItem(`shavtsak_schedule_order_${currentUser.id}`, JSON.stringify(order));
    setTaskOrder(order);
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = taskOrder.indexOf(active.id as string);
    const newIndex = taskOrder.indexOf(over.id as string);
    saveOrder(arrayMove(taskOrder, oldIndex, newIndex));
  }

  function getAssignmentForTask(taskId: string) {
    return dayAssignments.find((a) => a.taskId === taskId);
  }

  function getSoldierById(id: string) {
    return soldiers.find((s) => s.id === id);
  }

  // ── Edit handlers ─────────────────────────────────────────────────────────

  function startEditing(task: TaskTemplate) {
    setEditingTaskId(task.id);
  }

  function onPickerSaved(saved: Assignment | null, removedId?: string) {
    const task = tasks.find(t => t.id === editingTaskId);
    if (saved) {
      setAssignments(prev => [...prev.filter(a => a.id !== saved.id), saved]);
      const missing = task ? coverage(task, saved.slots).missing : 0;
      showToast(`${task?.name ?? 'השיבוץ'}: נשמר${missing ? `, עוד חסר ${missing}` : ''}`, 'success');
    } else if (removedId) {
      setAssignments(prev => prev.filter(a => a.id !== removedId));
      showToast(`${task?.name ?? 'השיבוץ'}: השיבוץ הוסר`, 'success');
    }
    setContextTick(t => t + 1);
  }

  function onPickerConflict(current: Assignment) {
    showToast('השיבוץ השתנה בינתיים. מוצגת הגרסה העדכנית, אפשר לערוך שוב');
    setAssignments(prev => [...prev.filter(a => a.id !== current.id && !(a.taskId === current.taskId && a.date === current.date)), current]);
    setContextTick(t => t + 1);
  }

  const currentTask = tasks.find((t) => t.id === editingTaskId);
  const viewingTask = tasks.find((t) => t.id === viewingTaskId);

  if (!currentUser) return null;
  if (loading) return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center">
      <div className="w-8 h-8 border-4 border-purple-400 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  // ── Render: task card (shared between soldier and commander views) ─────────

  function renderTaskCard(task: TaskTemplate) {
    const assignment = getAssignmentForTask(task.id);
    const filled = assignment?.soldierIds.length ?? 0;
    const needed = task.requiredCount;
    const taskHours = generateHours(task.startTime, task.endTime);
    const hasSlots = !!assignment?.slots?.length;
    const uniform = hasSlots && isUniform(assignment!.slots!, taskHours);
    const showBreakdown = task.hourly || (hasSlots && !uniform);

    // Highlight only tasks that include the current soldier (so commanders see highlights
    // only for tasks they're personally assigned to)
    const isAssignedToMe = !!currentSoldier && !!assignment?.soldierIds.includes(currentSoldier.id);
    const borderClass = isAssignedToMe ? "border-green-300" : "border-gray-200";

    return (
      <div
        onClick={() => setViewingTaskId(task.id)}
        className={`bg-white rounded-xl shadow-sm border-2 p-5 cursor-pointer hover:shadow-md transition-shadow ${borderClass}`}
      >
        {/* Header */}
        <div className="flex items-start justify-between mb-3">
          <div>
            <h3 className="text-base font-bold text-gray-800">{task.name}</h3>
            <div className="text-sm text-gray-500 mt-0.5" dir="ltr">
              {task.startTime} – {task.endTime}
            </div>
          </div>
          {canEdit && (
            <span
              className={`text-sm px-2.5 py-1 rounded-full font-bold ${
                isAssignedToMe
                  ? "bg-green-100 text-green-700"
                  : "bg-gray-100 text-gray-500"
              }`}
            >
              {filled}/{needed}
            </span>
          )}
        </div>

        {/* Assignment preview */}
        {!assignment || filled === 0 ? (
          <p className="text-sm text-gray-500 mb-3">לא שובצו חיילים</p>
        ) : showBreakdown && hasSlots ? (
          <div className="mb-3 space-y-0.5">
            {buildDisplayRows(assignment.slots!, taskHours, task.endTime).map((row, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="text-gray-500 text-xs font-mono shrink-0" dir="ltr">
                  {row.from}–{row.to}
                </span>
                <span className="text-gray-700">
                  {row.soldierIds.length > 0
                    ? row.soldierIds
                        .map((id) => getSoldierById(id))
                        .filter(Boolean)
                        .map((s) => fullName(s!))
                        .join(", ")
                    : <span className="text-gray-500">—</span>}
                </span>
              </div>
            ))}
          </div>
        ) : hasSlots && uniform ? (
          <div className="mb-3 text-sm text-gray-700">
            {assignment.soldierIds
              .map((id) => getSoldierById(id))
              .filter(Boolean)
              .map((s) => fullName(s!))
              .join(", ")}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2 mb-3">
            {assignment.soldierIds.map((sid) => {
              const s = getSoldierById(sid);
              return s ? (
                <span key={sid} className="bg-purple-100 text-purple-800 text-xs px-2 py-1 rounded-full">
                  {fullName(s)}
                </span>
              ) : null;
            })}
          </div>
        )}

        {/* Edit button — commanders only; stop propagation so card click doesn't also open detail */}
        {canEdit && (
          <div>
            <button
              onClick={(e) => { e.stopPropagation(); startEditing(task); }}
              className="text-sm min-h-[44px] text-purple-700 hover:text-purple-900 font-medium cursor-pointer"
            >
              {assignment ? "✏️ ערוך שיבוץ" : "➕ שבץ חיילים"}
            </button>
          </div>
        )}
      </div>
    );
  }

  // ── Render: soldier row in detail modal ───────────────────────────────────

  function renderSoldierRow(sid: string) {
    const s = getSoldierById(sid);
    if (!s) return null;
    return (
      <div key={sid} className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold text-gray-800">{fullName(s)}</div>
          <div className="text-xs text-gray-500 flex gap-3 flex-wrap mt-0.5">
            <span>{s.role}</span>
            {s.personalNumber && <span dir="ltr">מ&quot;א {s.personalNumber}</span>}
          </div>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <AppHeader currentUser={currentUser} onLogout={logout} backHref="/" title='📅 שבצ"ק יומי'
        actions={canEdit && tasks.length > 0 ? (
          <button onClick={() => setSharing(true)}
            className="min-h-11 rounded-lg bg-white px-3 text-sm font-semibold text-gray-900 hover:bg-gray-100 cursor-pointer">
            שיתוף
          </button>
        ) : undefined} />

      <main className="max-w-5xl mx-auto px-6 py-8 w-full">
        {/* Date picker */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 mb-6 flex items-center gap-4 flex-wrap">
          <label className="font-medium text-gray-700">תאריך:</label>
          <input
            type="date"
            value={date}
            onChange={(e) => { if (e.target.value) setDate(e.target.value); }}
            className="border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-purple-400"
            dir="ltr"
          />
          <span className="text-gray-600 text-sm">{hebrewDate(date)}</span>
          <div className="mr-auto flex gap-2 text-sm">
            <button
              onClick={() => {
                setDate(addDays(date, -1));
              }}
              className="bg-gray-100 hover:bg-gray-200 px-3 py-1.5 rounded-lg cursor-pointer"
            >
              → יום קודם
            </button>
            <button
              onClick={() => setDate(todayStr())}
              className="bg-purple-100 hover:bg-purple-200 text-purple-700 px-3 py-1.5 rounded-lg font-medium cursor-pointer"
            >
              היום
            </button>
            <button
              onClick={() => {
                setDate(addDays(date, 1));
              }}
              className="bg-gray-100 hover:bg-gray-200 px-3 py-1.5 rounded-lg cursor-pointer"
            >
              יום הבא ←
            </button>
          </div>
        </div>

        {/* Summary */}
        <div className="flex gap-3 mb-6 text-sm flex-wrap">
          <div className="bg-white rounded-lg px-3 py-2 shadow-sm border border-gray-200">
            <span className="font-bold text-purple-600">{assignedSoldierIds.size}</span>
            <span className="text-gray-600 mr-1">/ {activeSoldiers.length} חיילים משובצים</span>
          </div>
          <div className="bg-white rounded-lg px-3 py-2 shadow-sm border border-gray-200">
            <span className="font-bold text-green-600">{dayAssignments.length}</span>
            <span className="text-gray-600 mr-1">/ {tasks.length} משימות מכוסות</span>
          </div>
        </div>

        {/* Tasks grid */}
        {tasks.length === 0 ? (
          <div className="text-center text-gray-500 py-16">
            אין משימות מוגדרות.{" "}
            {canEdit && (
              <Link href="/tasks" className="text-purple-600 underline">
                הגדר משימות כאן
              </Link>
            )}
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={taskOrder} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {orderedTasks.map((task) => (
                  <SortableCard key={task.id} id={task.id}>
                    {renderTaskCard(task)}
                  </SortableCard>
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}

        {/* Unassigned soldiers — commanders only */}
        {canEdit && activeSoldiers.length > 0 && (
          <div className="mt-8 bg-white rounded-xl shadow-sm border border-gray-200 p-5">
            <h3 className="font-semibold text-gray-700 mb-3">
              חיילים פנויים ({activeSoldiers.filter((s) => !assignedSoldierIds.has(s.id)).length})
            </h3>
            <div className="flex flex-wrap gap-2">
              {activeSoldiers
                .filter((s) => !assignedSoldierIds.has(s.id))
                .map((s) => (
                  <span key={s.id} className="bg-gray-100 text-gray-700 text-sm px-3 py-1 rounded-full">
                    {s.rank} {fullName(s)}
                  </span>
                ))}
              {activeSoldiers.every((s) => assignedSoldierIds.has(s.id)) && (
                <span className="text-green-600 font-medium">✅ כל החיילים משובצים</span>
              )}
            </div>
          </div>
        )}
      </main>

      {/* ── Detail Modal ──────────────────────────────────────────────────────── */}
      {viewingTaskId && viewingTask && (() => {
        const assignment = getAssignmentForTask(viewingTaskId);
        const filled = assignment?.soldierIds.length ?? 0;
        const taskHours = generateHours(viewingTask.startTime, viewingTask.endTime);
        const hasSlots = !!assignment?.slots?.length;
        const uniform = hasSlots && isUniform(assignment!.slots!, taskHours);
        const showBreakdown = viewingTask.hourly || (hasSlots && !uniform);

        return (
          <div
            className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
            onClick={() => setViewingTaskId(null)}
          >
            <div
              className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 max-h-[90vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal header */}
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h2 className="text-xl font-bold text-gray-800">{viewingTask.name}</h2>
                  <div className="text-sm text-gray-500 mt-0.5" dir="ltr">
                    {viewingTask.startTime} – {viewingTask.endTime}
                    {viewingTask.location && (
                      <span className="mr-2 text-gray-500">| {viewingTask.location}</span>
                    )}
                  </div>
                </div>
                {canEdit && (
                  <span
                    className={`text-sm px-2.5 py-1 rounded-full font-bold ${
                      (currentSoldier && assignment?.soldierIds.includes(currentSoldier.id))
                        ? "bg-green-100 text-green-700"
                        : "bg-gray-100 text-gray-500"
                    }`}
                  >
                    {filled}/{viewingTask.requiredCount}
                  </span>
                )}
              </div>

              {viewingTask.notes && (
                <p className="text-sm text-gray-600 bg-gray-50 rounded-lg p-3 mb-4">
                  {viewingTask.notes}
                </p>
              )}

              {/* Soldiers list */}
              <div className="overflow-y-auto flex-1">
                {!assignment || filled === 0 ? (
                  <p className="text-center text-gray-500 py-8">לא שובצו חיילים</p>
                ) : showBreakdown && hasSlots ? (
                  // Hourly / split-block breakdown
                  <div className="space-y-3">
                    {buildDisplayRows(assignment.slots!, taskHours, viewingTask.endTime).map(
                      (row, i) => (
                        <div key={i} className="border border-gray-100 rounded-lg overflow-hidden">
                          <div className="bg-gray-50 px-3 py-1.5 text-xs font-mono text-gray-500 border-b border-gray-100" dir="ltr">
                            {row.from} – {row.to}
                          </div>
                          {row.soldierIds.length === 0 ? (
                            <div className="px-3 py-2 text-sm text-gray-500">—</div>
                          ) : (
                            <div className="divide-y divide-gray-50">
                              {row.soldierIds.map((sid) => renderSoldierRow(sid))}
                            </div>
                          )}
                        </div>
                      )
                    )}
                  </div>
                ) : (
                  // Block / uniform — list of soldiers
                  <div className="space-y-2">
                    {assignment.soldierIds.map((sid) => renderSoldierRow(sid))}
                  </div>
                )}
              </div>

              {/* Modal footer */}
              <div className="flex gap-3 mt-4 pt-4 border-t border-gray-100">
                {canEdit && (
                  <button
                    onClick={() => {
                      setViewingTaskId(null);
                      startEditing(viewingTask);
                    }}
                    className="flex-1 bg-purple-600 hover:bg-purple-700 text-white py-2 rounded-lg font-medium cursor-pointer"
                  >
                    {assignment && filled > 0 ? "✏️ ערוך שיבוץ" : "➕ שבץ חיילים"}
                  </button>
                )}
                <button
                  onClick={() => setViewingTaskId(null)}
                  className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 py-2 rounded-lg font-medium cursor-pointer"
                >
                  סגור
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {sharing && (
        <ShareSheet
          date={date}
          text={shareText(date, tasks, dayAssignments, soldiers)}
          missing={tasks.reduce((n, t) => n + coverage(t, getAssignmentForTask(t.id)?.slots).missing, 0)}
          onClose={() => setSharing(false)}
        />
      )}

      {editingTaskId && currentTask && currentSoldier && (
        <SoldierPicker
          key={`${editingTaskId}-${date}`}
          task={currentTask}
          date={date}
          viewer={currentSoldier}
          soldiers={soldiers}
          sections={sections}
          assignment={getAssignmentForTask(currentTask.id)}
          loads={loads}
          onClose={() => setEditingTaskId(null)}
          onSaved={onPickerSaved}
          onConflict={onPickerConflict}
        />
      )}
    </div>
  );
}
