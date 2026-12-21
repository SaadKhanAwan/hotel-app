// Defensive parsers for API responses (the exact shapes vary; be tolerant).
import { Room, Booking, RawEvent, RoomType, typeFromRoomNumber, floorFromRoomNumber } from "./types.js";

function asArray(x: unknown): unknown[] {
  if (Array.isArray(x)) return x;
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    for (const k of ["rooms", "bookings", "events", "items", "data", "results", "list"]) {
      if (Array.isArray(o[k])) return o[k] as unknown[];
    }
    // "data" might itself be an object wrapping an array
    if (o.data && typeof o.data === "object") {
      const inner = asArray(o.data);
      if (inner.length) return inner;
    }
  }
  return [];
}

function num(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function str(v: unknown): string | null {
  if (v == null) return null;
  return String(v);
}

function normType(v: unknown, roomNum: number | null): RoomType {
  const s = str(v)?.toLowerCase() ?? "";
  if (s.includes("single") || s === "s" || s === "1") return "single";
  if (s.includes("double") || s === "d" || s === "2" || s.includes("twin")) return "double";
  if (s.includes("family") || s === "f" || s === "3") return "family";
  // Fall back to room number encoding.
  if (roomNum != null) return typeFromRoomNumber(roomNum);
  return "single";
}

export function parseRooms(raw: unknown): Room[] {
  const out: Room[] = [];
  for (const item of asArray(raw)) {
    const o = (item ?? {}) as Record<string, unknown>;
    const roomNum = num(o.room ?? o.room_number ?? o.number ?? o.id ?? o.room_id);
    if (roomNum == null) continue;
    const type = normType(o.type ?? o.room_type, roomNum);
    const floor = num(o.floor) ?? floorFromRoomNumber(roomNum);
    const occupied_by = str(o.occupied_by ?? o.occupiedBy ?? o.guest) ?? null;
    const clean = o.clean !== false && o.clean !== "false" && o.clean !== 0;
    const cleaner_inside = o.cleaner_inside === true || o.cleaner_inside === "true" || o.cleaner_inside === 1;
    out.push({ room: roomNum, floor, type, occupied_by, clean, cleaner_inside });
  }
  return out;
}

export function parseBookings(raw: unknown): Booking[] {
  const out: Booking[] = [];
  for (const item of asArray(raw)) {
    const o = (item ?? {}) as Record<string, unknown>;
    const booking_id = str(o.booking_id ?? o.id);
    if (!booking_id) continue;
    const roomNum = num(o.room ?? o.assigned_room ?? o.room_number);
    const booking: Booking = {
      booking_id,
      guest: str(o.guest ?? o.name ?? o.guest_name) ?? "Guest",
      room_type: normType(o.room_type ?? o.type, roomNum),
      children: num(o.children) ?? 0,
      step_free: o.step_free === true || o.step_free === "true" || o.step_free === 1,
      nights: num(o.nights) ?? 1,
      status: str(o.status) ?? "",
      room: roomNum,
      comment: str(o.comment ?? o.notes),
      arrival_time: str(o.arrival_time ?? o.arrives_at ?? o.check_in) ?? undefined,
      checkout_due: str(o.checkout_due ?? o.departure ?? o.check_out) ?? undefined,
    };
    out.push(booking);
  }
  return out;
}

export function parseEvents(raw: unknown): { events: RawEvent[]; next: number | null } {
  let events: unknown[] = [];
  let next: number | null = null;
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    events = asArray(raw);
    const nx = o.next ?? o.next_after ?? o.next_event_id ?? o.cursor ?? o.next_id;
    if (typeof nx === "number") next = nx;
    else if (typeof nx === "string" && nx.trim() !== "") {
      const n = Number(nx);
      if (Number.isFinite(n)) next = n;
    }
  }
  const parsed: RawEvent[] = [];
  for (const item of events) {
    const o = (item ?? {}) as Record<string, unknown>;
    // Numeric ordering key is `seq`; `event_id` is an opaque string ("E1").
    let seq: number | null = num(o.seq ?? o.event_seq);
    if (seq == null) {
      const eid = o.event_id ?? o.id;
      if (typeof eid === "string") {
        const m = eid.match(/\d+/);
        if (m) seq = parseInt(m[0], 10);
      } else if (typeof eid === "number") {
        seq = eid;
      }
    }
    if (seq == null) continue;
    const data = (o.data && typeof o.data === "object" ? o.data : o) as Record<string, unknown>;
    parsed.push({
      seq,
      event_id: str(o.event_id ?? o.id),
      type: str(o.type ?? o.event) ?? "",
      occurred_at: str(o.occurred_at ?? o.at ?? o.time) ?? "",
      data,
    });
  }
  // Order by seq (event_id is NOT monotonic).
  parsed.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  return { events: parsed, next };
}
