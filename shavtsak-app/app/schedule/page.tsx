"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import Link from "next/link";
import { Soldier, TaskTemplate, Assignment, Section, DayContext, ShiftWarning } from "@/lib/types";
import { fullName, canAccessSchedule, canAccessTaskManagement } from "@/lib/permissions";
import { useAuth } from "@/lib/useAuth";
import AppHeader from "@/components/AppHeader";
import * as api from "@/lib/api";
import { addDays, getWeekStart, todayStr } from "@/lib/dates";
import { showToast } from "@/components/Toast";
import { Sheet } from "@/components/ui/Sheet";
import { SoldierPicker } from "@/components/schedule/SoldierPicker";
import { ShareSheet } from "@/components/schedule/ShareSheet";
import { CopySheet } from "@/components/schedule/CopySheet";
import {
  coverage, dayLabel, describeWarning, overHours, endLabel, formatRange, gapText, missingSummary, rosterRows, shareText, statusLabel,
} from "@/lib/roster";

const WEEKDAY = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];

function byStart(a: TaskTemplate, b: TaskTemplate) {
  return a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name, "he");
}

/** המשימות שמוצגות ביום: פעילות, ומשימה בארכיון רק ביום שיש לה שיבוץ */
function tasksOn(date: string, all: TaskTemplate[], assignments: Assignment[]) {
  return all.filter(t => !t.archived || assignments.some(a => a.taskId === t.id && a.date === date)).sort(byStart);
}

export default function SchedulePage() {
  const { currentUser, logout } = useAuth();
  const [date, setDate] = useState(todayStr());
  const [soldiers, setSoldiers] = useState<Soldier[]>([]);
  const [allTasks, setAllTasks] = useState<TaskTemplate[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [week, setWeek] = useState<{ start: string; items: Assignment[] } | null>(null);
  const [context, setContext] = useState<DayContext | null>(null);
  const [baseError, setBaseError] = useState(false);
  const [weekError, setWeekError] = useState(false);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<{ taskId: string; chain: string[] | null } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [allWarnings, setAllWarnings] = useState(false);

  const weekStart = getWeekStart(date);
  const today = todayStr();

  useEffect(() => {
    let live = true;
    Promise.all([api.getSoldiers(), api.getTasks(true), api.getSections()])
      .then(([s, t, sec]) => { if (live) { setSoldiers(s); setAllTasks(t); setSections(sec); setBaseError(false); } })
      .catch(() => { if (live) setBaseError(true); });
    return () => { live = false; };
  }, [reload]);

  // שבוע שלם: לפס הימים (מה חסר בכל יום) ולתצוגת היום
  useEffect(() => {
    let live = true;
    const load = () => api.getAssignments(weekStart, addDays(weekStart, 6))
      .then(items => { if (live) { setWeek({ start: weekStart, items }); setWeekError(false); } })
      .catch(() => { if (live) setWeekError(true); });
    load();
    // חזרה ללשונית אחרי שמפקד אחר שיבץ
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; document.removeEventListener("visibilitychange", onVisible); };
  }, [weekStart, reload]);

  const viewer = useMemo(() => soldiers.find(s => s.id === currentUser?.id) ?? currentUser ?? null, [soldiers, currentUser]);
  const canEdit = !!viewer && canAccessSchedule(viewer);

  // שעות עומס ואזהרות: רק מהשרת, ורק למי שמשבץ
  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    api.getDayContext(date).then(c => { if (live) setContext(c); }).catch(() => { if (live) setContext(null); });
    return () => { live = false; };
  }, [date, canEdit, reload]);

  const refresh = useCallback(() => setReload(r => r + 1), []);
  const weekItems = useMemo(() => (week?.start === weekStart ? week.items : null), [week, weekStart]);
  const dayItems = useMemo(() => weekItems?.filter(a => a.date === date) ?? [], [weekItems, date]);
  const tasks = useMemo(() => tasksOn(date, allTasks, dayItems), [date, allTasks, dayItems]);
  const assignmentOf = (taskId: string) => dayItems.find(a => a.taskId === taskId);
  const missingOf = (t: TaskTemplate, items: Assignment[]) => coverage(t, items.find(a => a.taskId === t.id)?.slots).missing;
  const name = (id: string) => { const s = soldiers.find(x => x.id === id); return s ? fullName(s) : ""; };
  const loads = useMemo(
    () => Object.fromEntries((context?.date === date ? context.soldiers : []).map(l => [l.soldierId, l.hours])),
    [context, date]
  );

  const dayStatus = useMemo(() => {
    const out: Record<string, number | "empty" | null> = {};
    for (let i = 0; i < 7; i++) {
      const d = addDays(weekStart, i);
      if (!weekItems || d < today || !allTasks.length) { out[d] = null; continue; }
      const items = weekItems.filter(a => a.date === d);
      const ts = tasksOn(d, allTasks, items);
      out[d] = items.length ? ts.reduce((n, t) => n + missingOf(t, items), 0) : "empty";
    }
    return out;
  }, [weekItems, weekStart, allTasks, today]);

  const missingTasks = tasks.filter(t => missingOf(t, dayItems) > 0);
  const fullTasks = tasks.filter(t => missingOf(t, dayItems) === 0);
  const missingPeople = missingTasks.reduce((n, t) => n + missingOf(t, dayItems), 0);
  const warnings: ShiftWarning[] = canEdit && context?.date === date ? context.warnings : [];

  function onPickerSaved(saved: Assignment | null, removedId?: string) {
    const task = allTasks.find(t => t.id === editing?.taskId);
    setWeek(w => w && {
      ...w,
      items: saved ? [...w.items.filter(a => a.id !== saved.id), saved] : w.items.filter(a => a.id !== removedId),
    });
    if (saved) {
      const missing = task ? coverage(task, saved.slots).missing : 0;
      showToast(`${task?.name ?? "השיבוץ"}: נשמר${missing ? `, עוד ${statusLabel(missing)}` : ""}`, "success");
    } else if (removedId) {
      showToast(`${task?.name ?? "השיבוץ"}: השיבוץ הוסר`, "success");
    }
    api.getDayContext(date).then(setContext).catch(() => {});
  }

  function onPickerConflict(current: Assignment) {
    showToast("השיבוץ השתנה בינתיים. מוצגת הגרסה העדכנית, אפשר לערוך שוב");
    setWeek(w => w && { ...w, items: [...w.items.filter(a => !(a.taskId === current.taskId && a.date === current.date)), current] });
    api.getDayContext(date).then(setContext).catch(() => {});
  }

  /** "השלמת החסרים": המשימה החסרה הבאה לפי שעה שעוד לא נפתחה בסבב הזה */
  function nextGap(chain: string[]) {
    return missingTasks.find(t => !chain.includes(t.id));
  }

  function startFill() {
    const first = missingTasks[0] ?? tasks[0];
    if (first) setEditing({ taskId: first.id, chain: [] });
  }

  if (!currentUser) return null;

  const loading = !weekItems && !weekError && !baseError;
  const failed = baseError || (weekError && !weekItems);
  const editingTask = editing ? allTasks.find(t => t.id === editing.taskId) : undefined;
  const viewingTask = viewing ? allTasks.find(t => t.id === viewing) : undefined;

  const row = (t: TaskTemplate) => {
    const a = assignmentOf(t.id);
    const c = coverage(t, a?.slots);
    const overList = overHours(t, c);
    const mine = !!viewer && !!a?.soldierIds.includes(viewer.id);
    const rows = rosterRows(t, a?.slots).filter(r => r.soldierIds.length);
    const whole = rows.length === 1 && rows[0].from === t.startTime && rows[0].to === t.endTime;
    return (
      <li key={t.id}>
        <button type="button" onClick={() => (canEdit ? setEditing({ taskId: t.id, chain: null }) : setViewing(t.id))}
          className={`grid w-full grid-cols-[52px_1fr_auto] items-start gap-x-2.5 rounded-control border bg-card p-3 text-right cursor-pointer hover:border-field ${mine ? "border-action" : "border-transparent"}`}>
          <span className="text-[15px] font-bold leading-tight tabular-nums">{t.startTime}<small className="block font-medium text-muted">{endLabel(t.endTime)}</small></span>
          <span className="min-w-0">
            <span className="block font-semibold">{t.name}{mine && <span className="mr-2 rounded bg-action-soft px-1.5 text-sm font-semibold text-action">אני</span>}{t.archived && <span className="mr-2 text-sm text-muted">(בארכיון)</span>}</span>
            <span className="block text-[15px] text-muted">
              {!rows.length ? "עוד לא שובץ אף אחד"
                : c.partial ? c.gaps.map(gapText).join(", ")
                : whole ? rows[0].soldierIds.map(name).join(", ")
                : rows.map((r, i) => (
                  <span key={i} className="block"><span className="tabular-nums">{formatRange(r.from, r.to)}</span> {r.soldierIds.map(name).join(", ")}</span>
                ))}
            </span>
            {canEdit && overList.length > 0 && (
              <span className="mt-0.5 block text-sm font-semibold text-gap tabular-nums">
                {overList.slice(0, 3).map(o => <span key={o.hour} className="block">עודף {o.count - o.required} מ־{formatRange(o.from, o.to)}</span>)}
                {overList.length > 3 && <span className="block">ועוד {overList.length - 3} שעות עם עודף</span>}
              </span>
            )}
          </span>
          {canEdit ? (
            <span className={`whitespace-nowrap rounded-md px-2 py-0.5 text-sm font-bold ${
              c.missing ? "bg-gap-soft text-gap" : c.over ? "border border-gap text-gap" : "bg-action-soft text-action"}`}
              title={!c.missing && c.over ? `שובצו יותר מהנדרש (${t.requiredCount})` : undefined}>{statusLabel(c.missing, c.over)}</span>
          ) : <span />}
        </button>
      </li>
    );
  };

  const warningLine = (w: ShiftWarning, i: number) => {
    const here = w.second.date === date ? w.second : w.first;
    const d = describeWarning(w, { taskId: here.taskId, date: here.date });
    return (
      <div key={i} className="rounded-lg border-r-4 border-bad bg-bad-soft px-3 py-2 text-[15px]">
        <b className="text-bad">{d.title}:</b> {name(w.soldierId)}, {here.taskName}. {d.text}.
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-page text-ink flex flex-col">
      <AppHeader currentUser={currentUser} onLogout={logout} backHref="/" title='📅 שבצ"ק יומי'
        actions={canEdit && dayItems.length > 0 ? (<>
          <button onClick={() => setCopying(true)} disabled={!tasks.some(t => !assignmentOf(t.id))}
            className="min-h-11 whitespace-nowrap rounded-lg border border-gray-500 px-3 text-sm font-semibold text-white hover:bg-gray-800 cursor-pointer disabled:opacity-40">
            העתקה מיום קודם
          </button>
          <button onClick={() => setSharing(true)}
            className="min-h-11 rounded-lg bg-white px-3 text-sm font-semibold text-gray-900 hover:bg-gray-100 cursor-pointer">
            שיתוף
          </button>
        </>) : undefined} />

      {/* פס השבוע */}
      <nav aria-label="בחירת יום" className="sticky top-0 z-10 border-b border-line bg-card px-2 pb-2 pt-1 md:px-4">
        <div className="mx-auto flex max-w-3xl items-center gap-1">
          <button onClick={() => setDate(addDays(weekStart, -7))} aria-label="שבוע קודם"
            className="min-h-11 min-w-11 rounded-control text-xl cursor-pointer hover:bg-page">→</button>
          <div className="grid flex-1 grid-cols-7 gap-0.5">
            {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((d, i) => {
              const st = dayStatus[d];
              const label = st === null || st === undefined ? "" : st === "empty" ? "ריק" : st === 0 ? "מלא" : `חסר ${st}`;
              const on = d === date;
              return (
                <button key={d} onClick={() => setDate(d)} aria-current={on ? "date" : undefined}
                  aria-label={`${dayLabel(d)}${label ? `, ${st === "empty" ? "ריק" : st === 0 ? "מלא" : `חסרים ${st}`}` : ""}`}
                  className={`min-h-[60px] rounded-control text-[13px] leading-tight cursor-pointer ${on ? "bg-ink text-white" : "hover:bg-page text-muted"}`}>
                  {WEEKDAY[i]}<b className={`block text-[17px] ${on ? "text-white" : "text-ink"}`}>{Number(d.slice(8))}</b>
                  <i className={`block min-h-4 text-xs font-bold leading-tight not-italic ${on ? "text-white" : st === 0 ? "text-action" : st === "empty" ? "text-muted" : "text-gap"}`}>{canEdit ? label : ""}</i>
                </button>
              );
            })}
          </div>
          <button onClick={() => setDate(addDays(weekStart, 7))} aria-label="שבוע הבא"
            className="min-h-11 min-w-11 rounded-control text-xl cursor-pointer hover:bg-page">←</button>
        </div>
        {(date !== today || weekStart !== getWeekStart(today)) && (
          <div className="mx-auto max-w-3xl text-center">
            <button onClick={() => setDate(today)} className="min-h-11 px-3 text-sm font-semibold text-action cursor-pointer">חזרה להיום</button>
          </div>
        )}
      </nav>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pb-28 pt-3">
        <h2 className="mb-2 text-sm font-semibold text-muted">{dayLabel(date)}</h2>
        {failed ? (
          <div role="alert" className="px-4 py-12 text-center">
            <h3 className="text-lg font-bold">לא הצלחנו לטעון</h3>
            <p className="mb-4 mt-1 text-muted">כנראה אין חיבור. השיבוצים עצמם לא השתנו.</p>
            <button onClick={refresh} className="min-h-11 rounded-control bg-action px-5 font-semibold text-white cursor-pointer">ניסיון נוסף</button>
          </div>
        ) : loading ? (
          <div role="status" aria-label="טוען" className="space-y-2">{[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="h-16 animate-pulse rounded-control bg-card" />)}</div>
        ) : !tasks.length ? (
          <div className="px-4 py-12 text-center">
            <h3 className="text-lg font-bold">עוד לא הוגדרו משימות</h3>
            {viewer && canAccessTaskManagement(viewer) && (
              <Link href="/tasks" className="mt-3 inline-flex min-h-11 items-center rounded-control bg-action px-5 font-semibold text-white">הוספת משימה</Link>
            )}
          </div>
        ) : !dayItems.length ? (
          canEdit ? (
            <div className="px-4 py-10 text-center">
              <h3 className="text-lg font-bold">היום הזה עוד ריק</h3>
              <p className="mb-4 mt-1 text-muted">{tasks.length} משימות, {missingPeople} אנשים.</p>
              <button onClick={() => setCopying(true)} className="min-h-11 w-full max-w-sm rounded-control bg-action font-semibold text-white cursor-pointer hover:bg-action-dark">
                העתקה מ{dayLabel(addDays(date, -1))}
              </button>
              <button onClick={startFill} className="mt-2 min-h-11 w-full max-w-sm rounded-control border border-line bg-card font-semibold cursor-pointer">
                שיבוץ לפי סדר השעות
              </button>
              <h3 className="mb-1.5 mt-6 text-right text-sm font-bold text-muted">או משימה מסוימת</h3>
              <ul className="space-y-2 text-right">{tasks.map(row)}</ul>
            </div>
          ) : (
            <div className="px-4 py-12 text-center">
              <h3 className="text-lg font-bold">השבצ&quot;ק ליום הזה עוד לא מוכן</h3>
              <p className="mt-1 text-muted">כשהמפקד ישבץ, הוא יופיע כאן.</p>
            </div>
          )
        ) : (
          !canEdit ? (
            // חייל: כל המשימות לפי שעה, בלי מונים של מה חסר
            <ul className="space-y-2">{tasks.map(row)}</ul>
          ) : <>
            <p className="mb-2 text-lg font-bold">
              {missingSummary(missingPeople, missingTasks.length)}
            </p>
            {warnings.length > 0 && (
              <div className="mb-2 space-y-1.5">
                {(allWarnings ? warnings : warnings.slice(0, 1)).map(warningLine)}
                {warnings.length > 1 && (
                  <button onClick={() => setAllWarnings(v => !v)} aria-expanded={allWarnings}
                    className="min-h-11 px-1 text-sm font-semibold text-action cursor-pointer">
                    {allWarnings ? "הצגת אזהרה אחת" : warnings.length === 2 ? "עוד אזהרה אחת" : `עוד ${warnings.length - 1} אזהרות`}
                  </button>
                )}
              </div>
            )}
            {missingTasks.length > 0 && (<>
              <h3 className="mb-1.5 mt-3 text-sm font-bold text-muted">להשלמה</h3>
              <ul className="space-y-2">{missingTasks.map(row)}</ul>
            </>)}
            {fullTasks.length > 0 && (<>
              <h3 className="mb-1.5 mt-4 text-sm font-bold text-muted">מלאות</h3>
              <ul className="space-y-2">{fullTasks.map(row)}</ul>
            </>)}
          </>
        )}
      </main>

      {canEdit && !failed && !loading && dayItems.length > 0 && missingPeople > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-card px-4 pb-4 pt-3">
          <button onClick={startFill} className="mx-auto block min-h-12 w-full max-w-3xl rounded-control bg-action font-semibold text-white cursor-pointer hover:bg-action-dark">
            השלמת החסרים ({missingPeople})
          </button>
        </div>
      )}

      {editing && editingTask && viewer && (
        <SoldierPicker
          key={`${editing.taskId}-${date}`}
          task={editingTask}
          date={date}
          viewer={viewer}
          soldiers={soldiers}
          sections={sections}
          assignment={assignmentOf(editingTask.id)}
          loads={loads}
          onClose={() => setEditing(null)}
          onSaved={onPickerSaved}
          onConflict={onPickerConflict}
          nextLabel={!!editing.chain && !!nextGap([...editing.chain, editing.taskId])}
          onNext={editing.chain ? () => {
            const chain = [...editing.chain!, editing.taskId];
            const next = nextGap(chain);
            setEditing(next ? { taskId: next.id, chain } : null);
          } : undefined}
        />
      )}

      {viewingTask && (
        <Sheet title={viewingTask.name} labelledBy="view-title" onRequestClose={() => setViewing(null)}
          subtitle={<>{dayLabel(date)}, {formatRange(viewingTask.startTime, viewingTask.endTime)}{viewingTask.location ? `, ${viewingTask.location}` : ""}</>}>
          <div className="space-y-3 p-4">
            {viewingTask.notes && <p className="rounded-lg bg-page p-3 text-[15px]">{viewingTask.notes}</p>}
            {(() => {
              const rows = rosterRows(viewingTask, assignmentOf(viewingTask.id)?.slots).filter(r => r.soldierIds.length);
              if (!rows.length) return <p className="py-6 text-center text-muted">עוד לא שובץ אף אחד</p>;
              return rows.map((r, i) => (
                <div key={i}>
                  {rows.length > 1 && <div className="mb-1 text-sm font-bold text-muted tabular-nums">{formatRange(r.from, r.to)}</div>}
                  <ul className="divide-y divide-line rounded-lg border border-line">
                    {r.soldierIds.map(id => {
                      const s = soldiers.find(x => x.id === id);
                      return (
                        <li key={id} className="flex min-h-14 items-center justify-between gap-3 px-3">
                          <span><b className="font-semibold">{s ? fullName(s) : "חייל"}{id === viewer?.id && " (את/ה)"}</b><small className="block text-sm text-muted">{s?.role}</small></span>
                          {s?.phone && id !== viewer?.id && (
                            <a href={`tel:${s.phone}`} className="inline-flex min-h-11 items-center rounded-control border border-line px-4 font-semibold">חיוג</a>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ));
            })()}
          </div>
        </Sheet>
      )}

      {sharing && (
        <ShareSheet date={date} text={shareText(date, tasks, dayItems, soldiers)} missing={missingPeople} onClose={() => setSharing(false)} />
      )}

      {copying && (
        <CopySheet from={addDays(date, -1)} to={date} tasks={allTasks} soldiers={soldiers}
          onClose={() => setCopying(false)}
          onCopied={n => {
            setCopying(false);
            showToast(n ? `השיבוצים הועתקו (${n === 1 ? "אדם אחד" : `${n} אנשים`})` : "לא הועתק אף אחד", "success");
            refresh();
          }} />
      )}
    </div>
  );
}
