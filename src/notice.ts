// Notice handling: parse the plain-English deadline and required actions.
import { parseMinutes } from "./time.js";

export interface ParsedNotice {
  deadlineAbsolute: number | null; // minutes since midnight ("at 17:01")
  deadlineRelative: number | null; // minutes from now ("within 30 minutes")
  rooms: number[]; // all room numbers mentioned
  move: boolean;
  clean: boolean;
  repair: boolean;
  evacuate: boolean;
  refund: boolean;
  keepEmptyMinutes: number | null; // "stay that way for one hour"
  raw: string;
}

export function parseDeadline(text: string): { absolute: number | null; relative: number | null } {
  // Absolute: "at 17:01", "by 14:00", "before 14:00", "no later than 14:00".
  const byTime = text.match(
    /(?:by|before|at|no later than|not later than|until)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i,
  );
  if (byTime) {
    const m = parseMinutes(byTime[1]);
    if (m != null) return { absolute: m, relative: null };
  }
  // Relative: "within N minutes/hours", "in N minutes/hours".
  const within = text.match(/within\s+(\d+)\s*(minutes?|hours?)/i);
  if (within) {
    const n = parseInt(within[1], 10);
    return { absolute: null, relative: n * (within[2].toLowerCase().startsWith("h") ? 60 : 1) };
  }
  const inT = text.match(/\bin\s+(\d+)\s*(minutes?|hours?)/i);
  if (inT) {
    const n = parseInt(inT[1], 10);
    return { absolute: null, relative: n * (inT[2].toLowerCase().startsWith("h") ? 60 : 1) };
  }
  return { absolute: null, relative: null };
}

export function parseNotice(text: string): ParsedNotice {
  const t = text.toLowerCase();
  const { absolute, relative } = parseDeadline(text);

  // All explicit room numbers (1xx–4xx).
  const rooms = Array.from(text.matchAll(/\b([1-4]0[1-5])\b/g), (m) => parseInt(m[1], 10));

  // Floor-level instructions: "3rd floor", "3 floor", "floor 3", "floors 2 and 3".
  const floors = new Set<number>();
  for (const m of text.matchAll(/\b([1-4])(?:st|nd|rd|th)?\s*floor\b/gi)) floors.add(parseInt(m[1], 10));
  for (const m of text.matchAll(/\bfloors?\s+([1-4])\b/gi)) floors.add(parseInt(m[1], 10));
  const expandedRooms = new Set(rooms);
  for (const f of floors) {
    for (let r = 1; r <= 5; r++) expandedRooms.add(f * 100 + r);
  }

  // Whole-hotel scope (only when no specific floor/room is named).
  const hasScope = rooms.length > 0 || floors.size > 0;
  const allRooms =
    !hasScope &&
    /(all rooms|every room|whole hotel|entire hotel|all guests|everyone|evacuat)/.test(t);
  const finalRooms = allRooms
    ? Array.from({ length: 20 }, (_, i) => 100 + Math.floor(i / 5) * 100 + (i % 5) + 1)
    : [...expandedRooms];

  const move = /(move|relocate|switch|transfer|empty|vacate|clear|evacuat)/.test(t);
  const clean = /(clean|housekeep|turnover|turn down|tidy|deep.?clean)/.test(t);
  const repair = /(repair|fix|broken|maintenance|plumber|electrician|engineer)/.test(t);
  const evacuate = /(evacuat|fire alarm|\bfire\b|everyone (out|leave)|all guests out)/.test(t);
  const refund = /(refund|money back|compensat|reimburse)/.test(t);

  // "stay that way for one hour" / "for 30 minutes" / "until 18:00".
  let keepEmptyMinutes: number | null = null;
  const keep = t.match(/(?:stay|remain|keep)\s+(?:that way\s+)?(?:empty\s+)?for\s+(one|two|three|four|\d+)\s*(hour|hours|minute|minutes)/);
  if (keep) {
    const num = keep[1].toLowerCase() === "one" ? 1 : keep[1].toLowerCase() === "two" ? 2 : keep[1].toLowerCase() === "three" ? 3 : keep[1].toLowerCase() === "four" ? 4 : parseInt(keep[1], 10);
    keepEmptyMinutes = num * (keep[2].toLowerCase().startsWith("h") ? 60 : 1);
  }

  return { deadlineAbsolute: absolute, deadlineRelative: relative, rooms: finalRooms, move, clean, repair, evacuate, refund, keepEmptyMinutes, raw: text };
}
