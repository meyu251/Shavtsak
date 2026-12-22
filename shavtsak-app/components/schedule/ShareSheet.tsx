"use client";

import { useState } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { showToast } from "@/components/Toast";
import { dayLabel, whatsappUrl } from "@/lib/roster";

/** שיתוף השבצ"ק כטקסט. הטקסט נבנה ב-lib/roster (שמות ושעות בלבד) ואפשר לערוך אותו לפני השליחה */
export function ShareSheet({ date, text, missing, onClose }: {
  date: string;
  text: string;
  /** כמה אנשים חסרים ביום. 0 = מלא */
  missing: number;
  onClose: () => void;
}) {
  const [value, setValue] = useState(text);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      showToast("הטקסט הועתק", "success");
    } catch {
      showToast("ההעתקה לא הצליחה. אפשר לסמן את הטקסט ולהעתיק ידנית");
    }
  }

  async function send() {
    // בטלפון: תפריט השיתוף של המכשיר (וואטסאפ, טלגרם...). במחשב: וואטסאפ ווב
    if (navigator.share) {
      try { await navigator.share({ text: value }); return; } catch { /* בוטל או לא נתמך: ממשיכים לקישור */ }
    }
    window.open(whatsappUrl(value), "_blank", "noopener");
  }

  return (
    <Sheet title='שיתוף השבצ"ק' subtitle={dayLabel(date)} onRequestClose={onClose} labelledBy="share-title"
      footer={<>
        <button onClick={copy} className="min-h-11 flex-1 rounded-control border border-line font-semibold cursor-pointer hover:bg-page">העתקת הטקסט</button>
        <button onClick={send} className="min-h-11 flex-1 rounded-control bg-action font-semibold text-white cursor-pointer hover:bg-action-dark">שליחה בוואטסאפ</button>
      </>}>
      <div className="space-y-3 p-4">
        {missing > 0 && (
          <div className="rounded-lg border-r-4 border-gap bg-gap-soft px-3 py-2 text-ink">
            <b className="text-gap">השבצ&quot;ק עוד לא מלא.</b> {missing === 1 ? "חסר אדם אחד, והוא יופיע" : `חסרים ${missing} אנשים, והם יופיעו`} בהודעה.
          </div>
        )}
        <label htmlFor="share-text" className="block text-sm text-muted">אפשר לערוך לפני השליחה</label>
        <textarea id="share-text" dir="rtl" value={value} onChange={e => setValue(e.target.value)}
          className="h-80 w-full resize-none rounded-control border border-field p-3 leading-relaxed" />
      </div>
    </Sheet>
  );
}
