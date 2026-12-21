// Time helpers. "hotel_time" comes back in every API response; we normalise
// everything to "minutes since midnight" so comparisons are trivial.

/** Parse a hotel_time value into minutes since midnight. Accepts:
 *  - "HH:MM" / "HH:MM:SS"
 *  - ISO 8601 strings (take the time portion)
 *  - "Npm"/"Nam" style (12h)
 *  Returns null if it cannot be parsed. */
export function parseMinutes(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") return value;
  const s = String(value).trim();
  if (!s) return null;

  // HH:MM(:SS) — the most likely format.
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hm) {
    const h = parseInt(hm[1], 10);
    const m = parseInt(hm[2], 10);
    if (h >= 0 && h < 24 && m >= 0 && m < 60) return h * 60 + m;
    return null;
  }

  // ISO 8601 date-time: 2026-12-21T06:00:00(.000)Z
  const iso = s.match(/T(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (iso) {
    const h = parseInt(iso[1], 10);
    const m = parseInt(iso[2], 10);
    return h * 60 + m;
  }

  // 12h: "2pm", "2:30pm", "10am"
  const ampm = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (ampm) {
    let h = parseInt(ampm[1], 10);
    const m = ampm[2] ? parseInt(ampm[2], 10) : 0;
    const mer = ampm[3].toLowerCase();
    if (mer === "pm" && h !== 12) h += 12;
    if (mer === "am" && h === 12) h = 0;
    if (h >= 0 && h < 24 && m < 60) return h * 60 + m;
    return null;
  }

  return null;
}

/** Format minutes-since-midnight as "HH:MM" for logging. */
export function fmtMinutes(mins: number | null | undefined): string {
  if (mins == null) return "??:??";
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}
