import { useEffect, useState } from "react";
import { todayKey } from "../lib/format";

/** Hidden this long, a tab has been put away rather than glanced away from. */
const AWAY_MS = 2 * 60 * 60 * 1000;

/** Whether the user is in the middle of typing something. */
function isTyping(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
    (el instanceof HTMLInputElement && el.type !== "checkbox" && el.type !== "range");
}

/**
 * Today's date, kept current across midnight and when a sleeping tab wakes.
 *
 * Holds still while a field has focus: a note begun at 23:59 belongs to the
 * session it is about, not to whatever day it is by the next keystroke. A tab
 * that comes back after hours away moves on regardless; the cursor was only
 * left there.
 */
export function useToday(): string {
  const [today, setToday] = useState(todayKey);

  useEffect(() => {
    let timer = 0;
    let hiddenAt = 0;

    function check() {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      const beenAway = hiddenAt > 0 && Date.now() - hiddenAt > AWAY_MS;
      if (document.visibilityState === "visible") hiddenAt = 0;
      if (!isTyping() || beenAway) setToday(todayKey());
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      window.clearTimeout(timer);
      timer = window.setTimeout(check, midnight.getTime() - now.getTime() + 500);
    }
    // After the field's own blur handler, which may still save to the old day.
    const afterBlur = () => window.setTimeout(check, 0);

    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    document.addEventListener("focusout", afterBlur);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("focusout", afterBlur);
    };
  }, []);

  return today;
}
