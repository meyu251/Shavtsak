"use client";

import { useEffect, useRef } from "react";

// חזרות בהיסטוריה שהחלון עצמו עשה בסגירה; ה-popstate שלהן לא אמור לסגור חלון אחר
let ownBacks = 0;
let swallowed = false;
let watching = false;
function watchOwnBacks() {
  if (watching) return;
  watching = true;
  // נרשם לפני כל חלון, ולכן רץ ראשון ומסמן אם ה-popstate הזה הוא של סגירה שלנו
  window.addEventListener("popstate", () => {
    swallowed = ownBacks > 0;
    if (swallowed) ownBacks--;
  });
}

/**
 * חלון שנפתח מלמטה בטלפון ובאמצע במחשב. בנוי על <dialog> עם showModal: המיקוד נשאר בפנים
 * ו-Escape מגיע כ-onRequestClose. כפתור "חזור" של הטלפון גם הוא מבקש סגירה.
 * ההורה מחליט אם לסגור באמת (למשל לשאול "לסגור בלי לשמור?").
 */
export function Sheet({ title, subtitle, onRequestClose, children, footer, banner, labelledBy = "sheet-title" }: {
  title: string;
  subtitle?: React.ReactNode;
  onRequestClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** פס מעל הכותרת, למשל הודעה שנשמר */
  banner?: React.ReactNode;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const requestClose = useRef(onRequestClose);
  useEffect(() => { requestClose.current = onRequestClose; });

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (!dlg.open) dlg.showModal();
    watchOwnBacks();
    // "חזור" בטלפון: רשומה בהיסטוריה, וחזרה ממנה מבקשת סגירה
    history.pushState({ shavtsakSheet: true }, "");
    const onPop = () => {
      if (swallowed) return;
      history.pushState({ shavtsakSheet: true }, "");
      requestClose.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (history.state?.shavtsakSheet) { ownBacks++; history.back(); }
      if (dlg.open) dlg.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onCancel={e => { e.preventDefault(); requestClose.current(); }}
      className="m-0 mt-auto w-full max-w-none max-h-[94dvh] rounded-t-sheet bg-card p-0 text-ink backdrop:bg-black/55 open:flex open:flex-col
                 md:m-auto md:max-w-xl md:rounded-sheet"
    >
      {banner}
      <div className="border-b border-line px-4 py-3">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <h2 id={labelledBy} className="text-xl font-bold">{title}</h2>
          <button type="button" onClick={() => requestClose.current()}
            className="min-h-11 rounded-control border border-line px-4 font-semibold cursor-pointer hover:bg-page">
            סגירה
          </button>
        </div>
        {subtitle && <div className="text-sm text-muted">{subtitle}</div>}
      </div>
      <div className="flex-1 overflow-y-auto" tabIndex={0}>{children}</div>
      {footer && <div className="flex gap-2 border-t border-line px-4 pb-4 pt-3">{footer}</div>}
    </dialog>
  );
}
