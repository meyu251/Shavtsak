"use client";

import { useEffect, useState } from "react";
import { CopyResult, Soldier, TaskTemplate } from "@/lib/types";
import { fullName } from "@/lib/permissions";
import { dayLabel, describeWarning } from "@/lib/roster";
import * as api from "@/lib/api";
import { Sheet } from "@/components/ui/Sheet";

const DROP_REASON: Record<string, string> = {
  inactive: "לא פעיל",
  not_allowed: "ממחלקה אחרת",
  rest: "בלי מנוחה או בחפיפה",
};

/**
 * העתקת יום עם תצוגה מקדימה: השרת מחשב מה יועתק (dryRun), מה נשמט ואילו אזהרות ייווצרו.
 * שום דבר לא נשמר לפני האישור. משימה שכבר יש לה שיבוץ ביום היעד לא משתנה.
 */
export function CopySheet({ from, to, tasks, soldiers, onClose, onCopied }: {
  from: string;
  to: string;
  tasks: TaskTemplate[];
  soldiers: Soldier[];
  onClose: () => void;
  onCopied: (count: number) => void;
}) {
  const [skipShortRest, setSkip] = useState(false);
  const [preview, setPreview] = useState<CopyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    api.copyDay(from, to, { dryRun: true, skipShortRest })
      .then(r => { if (live) { setPreview(r); setError(null); } })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : "התצוגה המקדימה לא נטענה"); });
    return () => { live = false; };
  }, [from, to, skipShortRest, attempt]);

  const name = (id: string) => { const s = soldiers.find(x => x.id === id); return s ? fullName(s) : "חייל"; };
  const people = preview ? new Set(preview.planned.flatMap(p => p.soldierIds)).size : 0;
  const restWarnings = preview?.warnings.length ?? 0;

  async function confirm() {
    setSaving(true);
    try {
      const r = await api.copyDay(from, to, { dryRun: false, skipShortRest });
      onCopied(new Set(r.created.flatMap(a => a.soldierIds)).size);
    } catch (err) {
      // 409: מישהו העתיק או שיבץ באותו רגע. מציגים תצוגה מקדימה מעודכנת
      setError(err instanceof Error ? err.message : "ההעתקה לא הצליחה. נסו שוב.");
      setPreview(null);
      setAttempt(a => a + 1);
    } finally {
      setSaving(false);
    }
  }

  const sorted = [...tasks].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const plannedOf = (id: string) => preview?.planned.find(p => p.taskId === id);
  const skippedOf = (id: string) => preview?.skipped.find(s => s.taskId === id);

  return (
    <Sheet title={`העתקה מ${dayLabel(from)}`} labelledBy="copy-title"
      subtitle={`אל ${dayLabel(to)}. שום דבר לא נשמר לפני האישור.`}
      onRequestClose={onClose}
      footer={<button onClick={confirm} disabled={!preview || !people || saving}
        className="min-h-11 flex-1 rounded-control bg-action font-semibold text-white cursor-pointer hover:bg-action-dark disabled:opacity-50">
        {saving ? "מעתיק..." : !preview ? "טוען..." : people ? `העתקת ${people === 1 ? "אדם אחד" : `${people} אנשים`}` : "אין מה להעתיק"}
      </button>}>
      <div className="space-y-2 p-4">
        {error && <div role="alert" className="rounded-lg bg-bad-soft px-3 py-2 font-medium text-bad">{error}</div>}
        {!preview && !error && <div role="status" className="space-y-2">{[0, 1, 2, 3].map(i => <div key={i} className="h-14 rounded-lg bg-page" />)}</div>}
        {preview && (
          <>
            {restWarnings > 0 && (
              <div className="rounded-lg border-r-4 border-bad bg-bad-soft px-3 py-2">
                <b className="text-bad">{restWarnings === 1 ? "שיבוץ אחד ייצור אזהרה" : `${restWarnings} שיבוצים ייצרו אזהרה`}</b> של חפיפה או מנוחה קצרה.
                <ul className="mt-1 text-sm">
                  {preview.warnings.map((w, i) => {
                    const mine = w.second.date === to ? w.second : w.first;
                    const d = describeWarning(w, { taskId: mine.taskId, date: mine.date });
                    return <li key={i}>{name(w.soldierId)}, {mine.taskName}: {d.text}</li>;
                  })}
                </ul>
              </div>
            )}
            {(restWarnings > 0 || skipShortRest) && (
              <label className="flex min-h-11 w-full items-center gap-3 rounded-control border border-line px-3 py-2 font-semibold cursor-pointer hover:bg-page">
                <input type="checkbox" checked={skipShortRest} onChange={() => { setPreview(null); setSkip(v => !v); }}
                  className="h-5 w-5 accent-[var(--color-action)]" />
                <span>
                  להשאיר בחוץ את מי שבלי מנוחה
                  <small className="block text-sm font-normal text-muted">
                    {skipShortRest ? "פעיל: מי שבלי מנוחה או בחפיפה לא יועתק" : "כבוי: כולם יועתקו, גם עם אזהרה"}
                  </small>
                </span>
              </label>
            )}
            {sorted.map(t => {
              const p = plannedOf(t.id), sk = skippedOf(t.id);
              const dropped = preview.dropped.filter(d => d.taskId === t.id);
              if (!p && !sk && !dropped.length) return null;
              return (
                <div key={t.id} className="rounded-lg border border-line bg-card px-3 py-2">
                  <h3 className="font-semibold">{t.name}</h3>
                  <div className="text-sm text-muted">
                    {p ? p.soldierIds.map(name).join(", ")
                      : sk?.reason === "exists" ? "כבר יש שיבוץ, לא ישתנה"
                      : sk?.reason === "archived" ? "המשימה בארכיון"
                      : "אין את מי להעתיק"}
                  </div>
                  {dropped.map(d => (
                    <div key={d.soldierId} className="text-sm text-bad">לא יועתק: {name(d.soldierId)} ({DROP_REASON[d.reason] ?? d.reason})</div>
                  ))}
                </div>
              );
            })}
            {!preview.planned.length && !preview.skipped.length && (
              <p className="py-6 text-center text-muted">ב{dayLabel(from)} לא היו שיבוצים.</p>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
