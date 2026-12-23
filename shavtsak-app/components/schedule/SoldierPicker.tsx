"use client";

import { useEffect, useMemo, useState } from "react";
import { Assignment, HourSlot, Section, ShiftWarning, Soldier, TaskTemplate } from "@/lib/types";
import { canScheduleSoldier, fullName } from "@/lib/permissions";
import { generateHours } from "@/lib/timeUtils";
import { coverage, dayLabel, describeWarning, endLabel, formatRange, gapText, newOver, overHours, overText, soldierRanges, splitEvenly, worstWarning } from "@/lib/roster";
import * as api from "@/lib/api";
import { Sheet } from "@/components/ui/Sheet";

type Hours = Record<string, string[]>;

/** שעות לכל חייל, מתוך השיבוץ הקיים (או כל השעות כשאין פירוט) */
function hoursFrom(task: TaskTemplate, a?: Assignment): Hours {
  const out: Hours = {};
  if (!a) return out;
  const all = generateHours(task.startTime, task.endTime);
  if (a.slots?.length) {
    for (const s of a.slots) for (const id of s.soldierIds) (out[id] ??= []).push(s.hour);
  } else {
    for (const id of a.soldierIds) out[id] = [...all];
  }
  return out;
}

function toSlots(task: TaskTemplate, hours: Hours): HourSlot[] {
  return generateHours(task.startTime, task.endTime).map(hour => ({
    hour, soldierIds: Object.keys(hours).filter(id => hours[id].includes(hour)),
  }));
}

function sameHours(a: Hours, b: Hours): boolean {
  const norm = (h: Hours) => JSON.stringify(Object.keys(h).sort().map(k => [k, [...h[k]].sort()]));
  return norm(a) === norm(b);
}

function hoursText(h: number | undefined): string {
  if (h === undefined) return "";
  return `${Number.isInteger(h) ? h : h.toFixed(1)} ש׳`;
}

/**
 * בחירת חיילים למשימה ביום אחד.
 * אזהרות ושעות עומס מגיעות מהשרת: שעות מ-/schedule/context, אזהרות מ-/schedule/check
 * (פעם אחת לכל המועמדים, כדי להציג אזהרה לפני הבחירה, ושוב לטיוטה בפועל).
 */
export function SoldierPicker({ task, date, viewer, soldiers, sections, assignment, loads, onClose, onSaved, onConflict, onNext, nextLabel }: {
  task: TaskTemplate;
  date: string;
  viewer: Soldier;
  soldiers: Soldier[];
  sections: Section[];
  assignment?: Assignment;
  /** שעות ב-7 ימים לכל חייל, מהשרת */
  loads: Record<string, number>;
  onClose: () => void;
  /** null = השיבוץ נמחק */
  onSaved: (saved: Assignment | null, removedId?: string) => void;
  onConflict: (current: Assignment) => void;
  /** "שמירה והבאה" בהשלמת חסרים */
  onNext?: () => void;
  nextLabel?: boolean;
}) {
  const allHours = useMemo(() => generateHours(task.startTime, task.endTime), [task]);
  const initial = useMemo(() => hoursFrom(task, assignment), [task, assignment]);
  const [hours, setHours] = useState<Hours>(initial);
  const [manual, setManual] = useState(() => !task.hourly || Object.keys(initial).length > 0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const [probeResult, setProbe] = useState<Record<string, ShiftWarning[]> | null>(null);
  const [draftResult, setDraftWarnings] = useState<ShiftWarning[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmOver, setConfirmOver] = useState(false);

  const byId = useMemo(() => new Map(soldiers.map(s => [s.id, s])), [soldiers]);
  // חיילים שכבר בשיבוץ ושהצופה לא רשאי לשנות (מחלקה אחרת): נשמרים בשרת גם אם לא נשלחים
  const locked = useMemo(
    () => Object.keys(initial).filter(id => { const s = byId.get(id); return !s || !canScheduleSoldier(viewer, s); }),
    [initial, byId, viewer]
  );
  const candidates = useMemo(
    () => soldiers.filter(s => s.isActive && canScheduleSoldier(viewer, s) && !locked.includes(s.id)),
    [soldiers, viewer, locked]
  );
  const mine = useMemo(() => {
    const h: Hours = {};
    for (const [id, v] of Object.entries(hours)) if (!locked.includes(id)) h[id] = v;
    return h;
  }, [hours, locked]);
  const selected = Object.keys(mine);
  const slots = useMemo(() => toSlots(task, hours), [task, hours]);
  const cov = coverage(task, slots);
  // עודף: יותר אנשים מהנדרש בשעה מסוימת. מותר (למשל שניים בעמדה בלילה), אבל מסמנים ושואלים לפני שמירה
  const over = overHours(task, cov);
  const savedOver = useMemo(() => overHours(task, coverage(task, toSlots(task, initial))), [task, initial]);
  const addedOver = newOver(savedOver, over);
  const dirty = !sameHours(hours, initial);
  const probe = candidates.length ? probeResult : {};
  const draftWarnings = selected.length ? draftResult : [];
  const about = { taskId: task.id, date };

  // אזהרות לכל מועמד אם ישובץ לכל המשימה. השרת מחשב; כאן רק מציגים
  useEffect(() => {
    let live = true;
    const ids = candidates.map(s => s.id);
    if (!ids.length) return;
    api.checkAssignment({ date, taskId: task.id, soldierIds: ids, slots: allHours.map(hour => ({ hour, soldierIds: ids })) })
      .then(ws => {
        if (!live) return;
        const m: Record<string, ShiftWarning[]> = {};
        for (const w of ws) (m[w.soldierId] ??= []).push(w);
        setProbe(m);
      })
      .catch(() => { if (live) setProbe({}); });
    return () => { live = false; };
  }, [candidates, date, task.id, allHours]);

  // אזהרות לטיוטה כפי שהיא (שעות חלקיות משנות את התמונה)
  const draftKey = JSON.stringify(slots);
  useEffect(() => {
    if (!selected.length) return;
    let live = true;
    const t = setTimeout(() => {
      api.checkAssignment({ date, taskId: task.id, soldierIds: selected, slots: toSlots(task, mine) })
        .then(ws => { if (live) setDraftWarnings(ws); })
        .catch(() => {});
    }, 300);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- draftKey מייצג את הטיוטה
  }, [draftKey, date, task.id]);

  // סדר קבוע מרגע שהאזהרות הגיעו: בלי אזהרה, פחות שעות, מפקדים בסוף
  const order = useMemo(() => {
    if (!probe) return candidates;
    const rank = (s: Soldier) => (probe[s.id]?.length ? 1 : 0);
    return [...candidates].sort((a, b) =>
      rank(a) - rank(b)
      || Number(a.permissionLevel !== "soldier") - Number(b.permissionLevel !== "soldier")
      || (loads[a.id] ?? 0) - (loads[b.id] ?? 0)
      || fullName(a).localeCompare(fullName(b), "he"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- לא לסדר מחדש תוך כדי בחירה
  }, [probe, candidates]);

  const sectionName = (id: string | null) => sections.find(s => s.id === id)?.name ?? "ללא מחלקה";
  const ownSections = [...new Set(candidates.map(s => s.sectionId).filter(Boolean))] as string[];
  // סינון לפי תפקיד: רק תפקידים של חיילים (לא "מפקד פלוגה"), שיש בהם לפחות שניים
  const roleCount = new Map<string, number>();
  for (const s of candidates) if (s.permissionLevel === "soldier" && s.role && s.role !== "לוחם") roleCount.set(s.role, (roleCount.get(s.role) ?? 0) + 1);
  const roles = [...roleCount].filter(([, n]) => n > 1).map(([r]) => r).slice(0, 4);
  const chips: { v: string; label: string }[] = [
    { v: "all", label: "כולם" },
    ...(ownSections.length > 1 ? ownSections.map(id => ({ v: `s:${id}`, label: sectionName(id) })) : []),
    ...roles.map(r => ({ v: `r:${r}`, label: r })),
  ];
  const matches = (s: Soldier) =>
    (filter === "all" || (filter.startsWith("s:") && (s.sectionId ?? "") === filter.slice(2)) || (filter.startsWith("r:") && s.role === filter.slice(2)))
    && (!query.trim() || fullName(s).includes(query.trim()));
  const listed = order.filter(matches);
  const fits = listed.filter(s => !probe?.[s.id]?.length || initial[s.id]);
  const unfit = listed.filter(s => probe?.[s.id]?.length && !initial[s.id]);

  function apply(next: Hours, keepManual = manual) {
    if (task.hourly && !keepManual) {
      const own = Object.keys(next).filter(id => !locked.includes(id));
      const need = Math.max(1, task.requiredCount - locked.length);
      const split = splitEvenly({ ...task, requiredCount: need }, own);
      const h: Hours = {};
      for (const id of locked) h[id] = hours[id];
      for (const id of own) h[id] = split.filter(s => s.soldierIds.includes(id)).map(s => s.hour);
      setHours(h);
    } else setHours(next);
  }

  function add(id: string) {
    apply({ ...hours, [id]: task.hourly && manual ? [] : [...allHours] });
    if (task.hourly && manual) setEditing(id);
  }

  function toggle(id: string) {
    setError(null);
    if (hours[id]) {
      const next = { ...hours };
      delete next[id];
      apply(next);
      return;
    }
    if (probe?.[id]?.length && !initial[id]) { setAsk(id); return; }
    add(id);
  }

  function toggleHour(id: string, hour: string) {
    const cur = hours[id] ?? [];
    setManual(true);
    setHours({ ...hours, [id]: cur.includes(hour) ? cur.filter(h => h !== hour) : [...cur, hour] });
  }

  // "בחירת N הראשונים": רק מי שפנוי ובלי אזהרה, ולא יותר ממה שחסר
  const firstFree = fits.filter(s => !hours[s.id] && !probe?.[s.id]?.length).slice(0, cov.missing).map(s => s.id);

  function pickFirst() {
    const ids = firstFree;
    if (!ids.length) return;
    const next = { ...hours };
    for (const id of ids) next[id] = [...allHours];
    apply(next);
  }

  async function save(overOk = false) {
    const empty = selected.filter(id => !mine[id].length);
    if (empty.length) {
      setError(`לא נבחרו שעות: ${empty.map(id => fullName(byId.get(id)!)).join(", ")}. צריך לסמן שעות או להסיר את הסימון.`);
      return;
    }
    if (!dirty) { if (onNext) onNext(); else onClose(); return; }
    if (addedOver.length && !overOk) { setConfirmOver(true); return; }
    setConfirmOver(false);
    setSaving(true);
    setError(null);
    try {
      const body = { soldierIds: selected, slots: toSlots(task, mine) };
      if (assignment) {
        if (!selected.length && !locked.length) {
          await api.deleteAssignment(assignment.id, assignment.version);
          onSaved(null, assignment.id);
        } else {
          onSaved(await api.updateAssignment(assignment.id, { ...body, version: assignment.version }));
        }
      } else if (selected.length) {
        onSaved(await api.createAssignment({ date, taskId: task.id, ...body }));
      } else {
        onSaved(null);
      }
      if (onNext) onNext(); else onClose();
    } catch (err) {
      if (err instanceof api.ApiError && err.current) {
        onConflict(err.current);
        onClose();
        return;
      }
      setError(err instanceof Error ? err.message : "השיבוץ לא נשמר. נסו שוב.");
    } finally {
      setSaving(false);
    }
  }

  function requestClose() {
    if (dirty && !confirmClose) setConfirmClose(true);
    else onClose();
  }

  const warnFor = (id: string) => draftWarnings.filter(w => w.soldierId === id);
  const saveText = (() => {
    const lead = nextLabel ? (dirty ? "שמירה והבאה" : "דילוג") : "שמירה";
    const extra = cov.over ? `, עודף ${cov.over}` : "";
    if (task.hourly) return `${lead}, ${cov.missing ? (cov.missing === 1 ? "חסר 1" : `חסרים ${cov.missing}`) : "כל השעות מלאות"}${extra}`;
    return `${lead}, ${selected.length + locked.length} מתוך ${task.requiredCount}${extra}`;
  })();

  if (confirmOver) {
    return (
      <Sheet title="יותר אנשים מהנדרש" subtitle={`${task.name}: נדרש ${task.requiredCount} בכל שעה.`} onRequestClose={() => setConfirmOver(false)}
        footer={<>
          <button onClick={() => save(true)} disabled={saving} className="min-h-11 flex-1 rounded-control border border-line font-semibold cursor-pointer disabled:opacity-60">{saving ? "שומר..." : "לשמור בכל זאת"}</button>
          <button onClick={() => setConfirmOver(false)} className="min-h-11 flex-1 rounded-control bg-action text-white font-semibold cursor-pointer hover:bg-action-dark">חזרה לעריכה</button>
        </>}>
        <div className="p-4">
          <p className="text-muted">בשעות האלה משובצים יותר אנשים ממה שהמשימה דורשת:</p>
          <ul className="mt-2 space-y-1 tabular-nums">{addedOver.map(o => <li key={o.hour} className="font-semibold text-gap">{overText(o)}</li>)}</ul>
          {error && <p role="alert" className="mt-3 text-bad font-medium">{error}</p>}
        </div>
      </Sheet>
    );
  }

  if (confirmClose) {
    return (
      <Sheet title="לסגור בלי לשמור?" subtitle={`השינויים ב${task.name} לא נשמרו.`} onRequestClose={() => setConfirmClose(false)}
        footer={<>
          <button onClick={onClose} className="min-h-11 flex-1 rounded-control border border-line font-semibold cursor-pointer">סגירה בלי שמירה</button>
          <button onClick={() => setConfirmClose(false)} className="min-h-11 flex-1 rounded-control bg-action text-white font-semibold cursor-pointer hover:bg-action-dark">חזרה לעריכה</button>
        </>}>
        <div className="p-4 text-muted">אפשר לחזור ולשמור, או לסגור ולוותר על השינויים.</div>
      </Sheet>
    );
  }

  const row = (s: Soldier, unfitRow: boolean) => {
    const on = !!hours[s.id];
    // כמה אזהרות לאותו חייל: מציגים את החמורה (חפיפה לפני מנוחה), ובאישור את כולן
    const pres = [...(probe?.[s.id] ?? [])].sort((x, y) => (x === worstWarning([x, y]) ? -1 : 1));
    const pre = pres[0];
    const now = worstWarning(warnFor(s.id));
    const sub = !on && pre ? describeWarning(pre, about).text
      : on && now ? `שובץ למרות האזהרה: ${describeWarning(now, about).text}`
      : `${s.role || "—"}, ${sectionName(s.sectionId)}`;
    const ranges = on && task.hourly ? soldierRanges(task, slots, s.id).map(r => formatRange(r.from, r.to)).join(", ") : "";
    return (
      <div key={s.id} className={on ? "bg-action-soft/60" : ""}>
        <button type="button" role="checkbox" aria-checked={on} onClick={() => toggle(s.id)}
          className="grid w-full min-h-[58px] grid-cols-[28px_1fr_auto] items-center gap-3 border-b border-[#e6eae7] px-4 py-1.5 text-right cursor-pointer">
          <span aria-hidden className={`grid h-[26px] w-[26px] place-items-center rounded-[7px] border-2 font-extrabold text-white ${
            on ? "border-action bg-action" : unfitRow ? "border-dashed border-field" : "border-field"}`}>{on ? "✓" : ""}</span>
          <span className="min-w-0">
            <b className="block font-semibold">{fullName(s)}</b>
            <small className={`block text-sm ${(!on && pre) || (on && now) ? "text-bad" : "text-muted"}`}>{sub}</small>
          </span>
          <span className="text-left text-sm text-muted"><b className="block text-base text-ink">{hoursText(loads[s.id] ?? 0)}</b>ב־7 ימים</span>
        </button>
        {ask === s.id && pre && (
          <div role="alert" className="border-b border-[#f0c9c5] bg-bad-soft px-4 py-2.5">
            {pres.map((w, i) => (
              <div key={i}><b>{describeWarning(w, about).title}.</b> {describeWarning(w, about).text}.</div>
            ))}
            <div className="mt-2 flex gap-2">
              <button onClick={() => { setAsk(null); add(s.id); }}
                className="min-h-11 flex-1 rounded-control border border-line bg-card font-semibold cursor-pointer">לשבץ בכל זאת</button>
              <button onClick={() => setAsk(null)} className="min-h-11 flex-1 rounded-control bg-action text-white font-semibold cursor-pointer">לא לשבץ</button>
            </div>
          </div>
        )}
        {on && task.hourly && (
          <div className="border-b border-[#e6eae7] px-4 pb-2">
            <button type="button" aria-expanded={editing === s.id} onClick={() => setEditing(editing === s.id ? null : s.id)}
              className="min-h-11 rounded-control border border-line bg-card px-3 tabular-nums cursor-pointer">
              {ranges || "לא נבחרו שעות"} · שינוי שעות
            </button>
            {editing === s.id && (
              <div className="mt-2 flex flex-wrap gap-1.5" aria-label={`שעות של ${fullName(s)}`}>
                {allHours.map(h => (
                  <button key={h} type="button" aria-pressed={hours[s.id].includes(h)} onClick={() => toggleHour(s.id, h)}
                    className={`min-h-11 min-w-[60px] rounded-control border px-2 tabular-nums cursor-pointer ${
                      hours[s.id].includes(h) ? "border-action bg-action text-white" : "border-line bg-card"}`}>{h}</button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <Sheet
      title={task.name}
      subtitle={<>{dayLabel(date)}, <span className="tabular-nums">{formatRange(task.startTime, task.endTime)}</span>{task.location ? `, ${task.location}` : ""}</>}
      onRequestClose={requestClose}
      footer={<button onClick={() => save()} disabled={saving}
        className="min-h-11 flex-1 rounded-control bg-action font-semibold text-white cursor-pointer hover:bg-action-dark disabled:opacity-60">
        {saving ? "שומר..." : saveText}</button>}
    >
      <div className="border-b border-line px-4 pb-3 pt-2">
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="חיפוש לפי שם" aria-label="חיפוש לפי שם"
          className="min-h-11 w-full rounded-control border border-field px-3" />
        {chips.length > 1 && (
          <div className="mt-2 flex gap-1.5 overflow-x-auto">
            {chips.map(c => (
              <button key={c.v} type="button" aria-pressed={filter === c.v} onClick={() => setFilter(c.v)}
                className={`min-h-11 whitespace-nowrap rounded-full border px-3.5 text-sm font-semibold cursor-pointer ${
                  filter === c.v ? "border-action bg-action-soft text-action" : "border-line bg-card"}`}>{c.label}</button>
            ))}
          </div>
        )}
      </div>

      {error && <div role="alert" className="border-b border-[#f0c9c5] bg-bad-soft px-4 py-2.5 text-bad font-medium">{error}</div>}

      {over.length > 0 && (
        <div role="status" className="border-b border-[#f1d9a8] bg-gap-soft px-4 py-2.5 text-gap">
          <b className="block font-semibold">יותר אנשים מהנדרש ({task.requiredCount} בכל שעה)</b>
          <ul className="mt-0.5 text-sm tabular-nums">{over.map(o => <li key={o.hour}>{overText(o)}</li>)}</ul>
        </div>
      )}

      {task.hourly && (selected.length > 0 || locked.length > 0) && (
        <div className="border-b border-line px-4 py-2">
          <div className="flex items-center justify-between text-sm font-bold text-muted">
            <span>חלוקת השעות</span>
            {manual
              ? <button type="button" onClick={() => { setManual(false); setEditing(null); apply(hours, false); }} className="min-h-11 px-2 text-action cursor-pointer">חלוקה שווה</button>
              : <span>חולק שווה בשווה</span>}
          </div>
          <div className="mt-1 flex h-7 gap-px overflow-hidden rounded-md" role="img"
            aria-label={cov.missing ? cov.gaps.map(gapText).join(", ") : "כל השעות מאוישות"}>
            {cov.blocks.map(b => (
              <i key={b.hour} className={`grid flex-1 place-items-center text-xs font-bold not-italic ${
                b.missing ? "bg-gap-soft text-gap" : b.count > task.requiredCount ? "bg-gap text-white" : "bg-action text-white"}`}>{b.count}</i>
            ))}
          </div>
          <div className="flex justify-between text-sm text-muted tabular-nums"><span>{task.startTime}</span><span>אנשים בכל שעה</span><span>{endLabel(task.endTime)}</span></div>
        </div>
      )}

      {locked.length > 0 && (
        <>
          <div className="px-4 pt-3 text-sm font-bold text-muted">ממחלקות אחרות</div>
          {locked.map(id => {
            const s = byId.get(id);
            return (
              <div key={id} className="grid min-h-[58px] grid-cols-[28px_1fr] items-center gap-3 border-b border-[#e6eae7] px-4">
                <span aria-hidden>🔒</span>
                <span><b className="block font-semibold">{s ? fullName(s) : "חייל"}</b>
                  <small className="block text-sm text-muted">{s ? sectionName(s.sectionId) : ""}. רק המפקד שלו משנה</small></span>
              </div>
            );
          })}
        </>
      )}

      {fits.length > 0 && (
        <>
          <div className="flex items-center justify-between px-4 pt-3 text-sm font-bold text-muted">
            <span>פנויים, מי שעשה הכי מעט ראשון</span>
            {firstFree.length > 0 && !task.hourly && (
              <button type="button" onClick={pickFirst} className="min-h-11 px-2 text-action cursor-pointer">
                {firstFree.length === 1 ? "בחירת הראשון" : `בחירת ${firstFree.length} הראשונים`}
              </button>
            )}
          </div>
          {fits.map(s => row(s, false))}
        </>
      )}
      {unfit.length > 0 && (
        <>
          <div className="px-4 pt-3 text-sm font-bold text-muted">לא מתאימים לשעות האלה</div>
          {unfit.map(s => row(s, true))}
        </>
      )}
      {!listed.length && (
        <div className="px-4 py-10 text-center">
          <h3 className="font-bold">לא נמצאו חיילים</h3>
          <p className="text-muted">אפשר לשנות את החיפוש או את הסינון.</p>
        </div>
      )}
    </Sheet>
  );
}
