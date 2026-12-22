"use client";

import { useEffect, useState } from "react";
import { Soldier } from "@/lib/types";
import { fullName } from "@/lib/permissions";
import { getImpersonationOriginal, stopImpersonation } from "@/lib/useAuth";

/** פס כתום בראש כל דף בזמן התחזות. לא מוצג כשאין התחזות. */
export default function ImpersonationBar() {
  const [original, setOriginal] = useState<Soldier | null>(null);
  const [name, setName] = useState("");

  // נקרא אחרי הטעינה: localStorage לא קיים בצד השרת, וקריאה בזמן הרינדור הייתה יוצרת HTML שונה
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage after hydration
    setOriginal(getImpersonationOriginal());
    try {
      const raw = localStorage.getItem("shavtsak_current_user");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage after hydration
      if (raw) setName(fullName(JSON.parse(raw) as Soldier));
    } catch { /* בלי שם */ }
  }, []);

  if (!original) return null;

  return (
    <div className="bg-amber-500 text-amber-950 px-4 flex items-center justify-between gap-3 text-sm font-medium">
      <span>צפייה בתור {name}</span>
      <button
        onClick={() => { stopImpersonation(); window.location.assign("/"); }}
        className="min-h-[44px] underline hover:no-underline cursor-pointer"
      >
        חזרה ל{fullName(original)}
      </button>
    </div>
  );
}
