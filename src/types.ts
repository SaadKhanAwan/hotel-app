// Shared types.

export type RoomType = "single" | "double" | "family";

export interface Room {
  room: number;
  floor: number;
  type: RoomType;
  occupied_by: string | null;
  clean: boolean;
  cleaner_inside: boolean;
}

export interface Booking {
  booking_id: string;
  guest: string;
  room_type: RoomType;
  children: number;
  step_free: boolean;
  nights: number;
  status: string;
  room: number | null;
  comment: string | null;
  arrival_time?: string;
  checkout_due?: string;
}

export interface Message {
  message_id: string;
  booking_id: string | null;
  text: string;
  received_at: number; // hotel minutes
  replied: boolean;
  topics: string[];
  escalate: boolean;
  managerApproved: boolean;
}

export interface Notice {
  text: string;
  received_at: number;
  deadline: number | null;
}

export type EventType =
  | "booking.created"
  | "booking.changed"
  | "booking.cancelled"
  | "guest.arrived"
  | "guest.checked_out"
  | "message.received"
  | "cleaning.finished"
  | "repair.finished"
  | "notice";

export interface RawEvent {
  seq: number | null;
  event_id: string | null;
  type: string;
  occurred_at: string;
  data: Record<string, unknown>;
}

export const ROOM_TYPE_RANK: Record<RoomType, number> = {
  single: 1,
  double: 2,
  family: 3,
};

/** Derive room type from the room number's last digit (source of truth). */
export function typeFromRoomNumber(room: number): RoomType {
  const last = room % 10;
  if (last === 1 || last === 2) return "single";
  if (last === 3 || last === 4) return "double";
  return "family";
}

export function floorFromRoomNumber(room: number): number {
  return Math.floor(room / 100);
}

// ---- UI / snapshot types ----

export type HappeningType =
  | "assign"
  | "clean_start"
  | "clean_finish"
  | "repair_start"
  | "repair_finish"
  | "arrive"
  | "checkout"
  | "message"
  | "reply"
  | "notice"
  | "cancel";

export interface Happening {
  id: number;
  type: HappeningType;
  at: number; // hotel minutes
  data: Record<string, unknown>;
}

export interface Snapshot {
  time: number;
  timeStr: string;
  finished: boolean;
  rooms: Array<{
    room: number;
    floor: number;
    type: RoomType;
    occupied_by: string | null;
    guest: string | null;
    clean: boolean;
    cleaner_inside: boolean;
    reserved_for: string | null;
  }>;
  cleaners: Array<{ busyUntil: number; room: number | null }>;
  repair: { busyUntil: number; room: number | null };
  bookings: Array<{
    booking_id: string;
    guest: string;
    room_type: RoomType;
    children: number;
    step_free: boolean;
    status: string;
    room: number | null;
    comment: string | null;
    arrived: boolean;
    arrivalMin: number | null;
  }>;
  messages: Array<{
    message_id: string;
    booking_id: string | null;
    guest: string | null;
    room: number | null;
    text: string;
    topics: string[];
    escalate: boolean;
    replied: boolean;
  }>;
  notices: Array<{ text: string; deadline: number | null }>;
  dirtyRooms: number[];
  stats: { assigned: number; replied: number; cleaned: number; repaired: number };
}
