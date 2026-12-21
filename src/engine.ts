// Core hotel engine: holds state and makes all operational decisions.
// Presentation-agnostic: it logs via a Logger and exposes a serialisable
// snapshot + discrete "happenings" for the web UI to animate.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { CONFIG } from "./config.js";
import { api } from "./api.js";
import { parseMinutes, fmtMinutes } from "./time.js";
import {
  Room,
  Booking,
  Message,
  Notice,
  RawEvent,
  RoomType,
  ROOM_TYPE_RANK,
  Happening,
  Snapshot,
} from "./types.js";
import { analyzeMessage, parseComment, replyTextFor, CommentPrefs } from "./classify.js";
import { parseNotice } from "./notice.js";
import { Logger } from "./logger.js";

const STATE_FILE = "run-state.json";

function errMsg(raw: unknown): string {
  if (raw && typeof raw === "object" && "error" in (raw as Record<string, unknown>)) {
    return String((raw as Record<string, unknown>).error);
  }
  return "";
}

function busyUntil(raw: unknown): number | null {
  const m = errMsg(raw).match(/busy until (\d{1,2}:\d{2})/i);
  return m ? parseMinutes(m[1]) : null;
}

export class HotelEngine {
  readonly logger: Logger;
  now: number = CONFIG.DAY_START;
  rooms: Map<number, Room> = new Map();
  bookings: Map<string, Booking> = new Map();
  messages: Map<string, Message> = new Map();
  notices: Notice[] = [];
  lastEventId = 0;
  cursor = 0;

  // My decisions.
  assignments: Map<string, number> = new Map(); // booking_id -> room
  roomBookedBy: Map<number, string> = new Map(); // room -> booking_id

  arrived: Set<string> = new Set();
  cancelled: Set<string> = new Set();
  checkedOut: Set<string> = new Set();
  repliedIds: Set<string> = new Set();
  handledNotices: Set<string> = new Set();

  // Cleaning state.
  dirtySince: Map<number, number> = new Map();
  cleanerBusyUntil: number[] = new Array(CONFIG.NUM_CLEANERS).fill(0);
  cleanerRoom: (number | null)[] = new Array(CONFIG.NUM_CLEANERS).fill(null);

  // Repair state.
  repairBusyUntil = 0;
  repairQueue: { room: number; reportedAt: number }[] = [];
  repairPending: Set<number> = new Set();
  repairRoom: number | null = null;

  // Rooms temporarily blocked from new assignments (e.g. safety inspection).
  blockedUntil: Map<number, number> = new Map();

  // Manual command file support.
  commandFile = "commands.jsonl";
  commandsProcessed = 0;

  // UI: discrete happenings + running counters.
  private happenings: Happening[] = [];
  private happeningSeq = 0;
  private stats = { assigned: 0, replied: 0, cleaned: 0, repaired: 0 };

  constructor(logger: Logger) {
    this.logger = logger;
  }

  private log(msg: string): void {
    this.logger.info(this.now, msg);
  }
  private warn(msg: string): void {
    this.logger.warn(this.now, msg);
  }

  private happening(type: Happening["type"], data: Record<string, unknown>): void {
    this.happenings.push({ id: ++this.happeningSeq, type, at: this.now, data });
    if (this.happenings.length > 1000) this.happenings.splice(0, this.happenings.length - 1000);
  }

  drainHappenings(): Happening[] {
    const out = this.happenings;
    this.happenings = [];
    return out;
  }

  loadState(): void {
    try {
      if (!existsSync(STATE_FILE)) return;
      const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
      if (typeof s.lastEventId === "number") this.lastEventId = s.lastEventId;
      if (typeof s.cursor === "number") this.cursor = s.cursor;
      if (Array.isArray(s.repliedIds)) this.repliedIds = new Set(s.repliedIds);
      // Note: room assignments are intentionally NOT restored — they are rebuilt
      // from live /rooms occupancy (authoritative) on the next sync.
      this.log(`state loaded (lastEventId=${this.lastEventId}, replied=${this.repliedIds.size})`);
    } catch (e) {
      this.log(`state load failed: ${e}`);
    }
  }

  saveState(): void {
    try {
      const s = {
        lastEventId: this.lastEventId,
        cursor: this.cursor,
        repliedIds: [...this.repliedIds],
        assignments: Object.fromEntries(this.assignments),
      };
      writeFileSync(STATE_FILE, JSON.stringify(s));
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------
  // Event application
  // ------------------------------------------------------------------

  applyEvent(e: RawEvent): void {
    if (e.seq != null && e.seq > this.lastEventId) this.lastEventId = e.seq;
    const d = e.data;
    const bid = (d.booking_id as string) ?? (d.id as string) ?? null;
    const roomNum = (d.room as number) ?? (d.room_number as number) ?? null;

    switch (e.type) {
      case "booking.created": {
        if (bid && !this.bookings.has(bid)) {
          this.bookings.set(bid, this.bookingFromData(d, bid));
          const b = this.bookings.get(bid)!;
          this.log(`booking.created ${bid} (${b.guest}) type=${b.room_type} step_free=${b.step_free} comment="${b.comment ?? ""}"`);
        }
        break;
      }
      case "booking.changed": {
        if (bid && this.bookings.has(bid)) {
          const b = this.bookings.get(bid)!;
          Object.assign(b, this.bookingFromData(d, bid));
          this.log(`booking.changed ${bid} ${JSON.stringify(d.change ?? d.changes ?? {})}`);
        } else if (bid) {
          this.bookings.set(bid, this.bookingFromData(d, bid));
        }
        break;
      }
      case "booking.cancelled": {
        if (bid) {
          this.cancelled.add(bid);
          const r = this.assignments.get(bid);
          if (r != null) {
            this.roomBookedBy.delete(r);
            this.assignments.delete(bid);
            this.log(`booking.cancelled ${bid} → freed room ${r}`);
            this.happening("cancel", { booking_id: bid, room: r });
          } else {
            this.log(`booking.cancelled ${bid}`);
          }
        }
        break;
      }
      case "guest.arrived": {
        if (bid) {
          this.arrived.add(bid);
          const b = this.bookings.get(bid);
          const room = this.assignments.get(bid) ?? null;
          this.log(`guest.arrived ${bid}${room ? ` → room ${room}` : ""}`);
          this.happening("arrive", {
            booking_id: bid,
            guest: b?.guest ?? null,
            room,
          });
        }
        break;
      }
      case "guest.checked_out": {
        if (roomNum != null) {
          this.dirtySince.set(roomNum, this.parseEventTime(e) ?? this.now);
          this.log(`guest.checked_out room ${roomNum} → dirty`);
        }
        if (bid) {
          this.checkedOut.add(bid);
          const r = this.assignments.get(bid) ?? roomNum;
          const b = this.bookings.get(bid);
          if (r != null) {
            this.roomBookedBy.delete(r);
            this.assignments.delete(bid);
          }
          this.happening("checkout", { booking_id: bid, guest: b?.guest ?? null, room: r ?? roomNum });
        }
        break;
      }
      case "message.received": {
        const mid = (d.message_id as string) ?? (d.id as string) ?? null;
        if (mid && !this.messages.has(mid)) {
          const text = (d.text as string) ?? "";
          const received = this.parseEventTime(e) ?? this.now;
          const analysis = analyzeMessage(text);
          this.messages.set(mid, {
            message_id: mid,
            booking_id: (d.booking_id as string) ?? null,
            text,
            received_at: received,
            replied: this.repliedIds.has(mid),
            topics: analysis.topics,
            escalate: analysis.escalate,
            managerApproved: analysis.managerApproved,
          });
          const b = this.messages.get(mid)?.booking_id
            ? this.bookings.get(this.messages.get(mid)!.booking_id!)
            : undefined;
          this.log(`message.received ${mid} topics=[${analysis.topics.join(",")}] escalate=${analysis.escalate} "${text.slice(0, 70)}"`);
          this.happening("message", {
            message_id: mid,
            booking_id: this.messages.get(mid)?.booking_id ?? null,
            guest: b?.guest ?? null,
            text,
            topics: analysis.topics,
            escalate: analysis.escalate,
          });
          if (analysis.needsRepair && bid && !this.repliedIds.has(mid)) this.enqueueRepair(bid, received);
        }
        break;
      }
      case "cleaning.finished": {
        if (roomNum != null) {
          this.dirtySince.delete(roomNum);
          this.log(`cleaning.finished ${roomNum}`);
          this.happening("clean_finish", { room: roomNum });
        }
        break;
      }
      case "repair.finished": {
        if (roomNum != null) {
          this.repairPending.delete(roomNum);
          this.repairRoom = null;
          this.repairBusyUntil = 0;
          this.log(`repair.finished ${roomNum}`);
          this.happening("repair_finish", { room: roomNum });
        }
        break;
      }
      case "notice": {
        const text = (d.text as string) ?? "";
        const parsed = parseNotice(text);
        const deadline =
          parsed.deadlineAbsolute ??
          (parsed.deadlineRelative != null ? this.now + parsed.deadlineRelative : null);
        this.notices.push({
          text,
          received_at: this.parseEventTime(e) ?? this.now,
          deadline,
        });
        this.warn(
          `NOTICE: "${text}" → deadline=${fmtMinutes(deadline)} rooms=[${parsed.rooms.join(",")}] move=${parsed.move} clean=${parsed.clean} repair=${parsed.repair} evacuate=${parsed.evacuate}`,
        );
        this.happening("notice", { text, deadline: deadline ?? 0 });
        break;
      }
      default:
        break;
    }
  }

  private parseEventTime(e: RawEvent): number | null {
    return parseMinutes(e.occurred_at);
  }

  private bookingFromData(d: Record<string, unknown>, id: string): Booking {
    return {
      booking_id: id,
      guest: (d.guest as string) ?? (d.name as string) ?? "Guest",
      room_type: (d.room_type as RoomType) ?? "single",
      children: (d.children as number) ?? 0,
      step_free: d.step_free === true || d.step_free === "true",
      nights: (d.nights as number) ?? 1,
      status: (d.status as string) ?? "",
      room: (d.room as number) ?? null,
      comment: (d.comment as string) ?? null,
      arrival_time: (d.arrival_time as string) ?? undefined,
      checkout_due: (d.checkout_due as string) ?? undefined,
    };
  }

  // ------------------------------------------------------------------
  // Sync from polling endpoints
  // ------------------------------------------------------------------

  applyRooms(list: Room[]): void {
    for (const r of list) {
      const prev = this.rooms.get(r.room);
      this.rooms.set(r.room, r);

      // Guest left this room (occupancy transition).
      if (prev && prev.occupied_by && !r.occupied_by && prev.occupied_by !== r.occupied_by) {
        // Only clear my assignment if it still points at this room (not if the
        // guest was deliberately moved elsewhere).
        if (this.assignments.get(prev.occupied_by) === r.room) {
          this.assignments.delete(prev.occupied_by);
        }
        this.roomBookedBy.delete(r.room);
        if (!r.clean) this.dirtySince.set(r.room, this.now);
      }

      // Seed my knowledge from live occupancy (authoritative). Never overwrite a
      // deliberate move to a different room.
      if (r.occupied_by) {
        if (!this.assignments.has(r.occupied_by) || this.assignments.get(r.occupied_by) === r.room) {
          this.assignments.set(r.occupied_by, r.room);
          this.roomBookedBy.set(r.room, r.occupied_by);
        }
        this.arrived.add(r.occupied_by);
      }

      // Dirtiness tracking.
      if (!r.clean && r.occupied_by == null && !r.cleaner_inside) {
        if (!this.dirtySince.has(r.room)) this.dirtySince.set(r.room, this.now);
      } else if (r.clean) {
        this.dirtySince.delete(r.room);
      }

      // Free cleaners whose room is now clean and nobody inside.
      for (let i = 0; i < this.cleanerRoom.length; i++) {
        if (this.cleanerRoom[i] === r.room && r.clean && !r.cleaner_inside) {
          this.cleanerBusyUntil[i] = 0;
          this.cleanerRoom[i] = null;
        }
      }
    }
  }

  applyBookings(list: Booking[]): void {
    for (const b of list) {
      const existing = this.bookings.get(b.booking_id);
      if (existing) {
        // Preserve my authoritative assignment if the (hourly, possibly stale) report has none.
        if (b.room == null && this.assignments.has(b.booking_id)) {
          b.room = this.assignments.get(b.booking_id)!;
        }
        this.bookings.set(b.booking_id, b);
      } else {
        this.bookings.set(b.booking_id, b);
      }
    }
  }

  // ------------------------------------------------------------------
  // Decision helpers
  // ------------------------------------------------------------------

  private activeBookings(): Booking[] {
    const out: Booking[] = [];
    for (const b of this.bookings.values()) {
      const st = b.status.toLowerCase();
      if (this.cancelled.has(b.booking_id) || this.checkedOut.has(b.booking_id)) continue;
      if (st.includes("cancel")) continue;
      if ((st.includes("check") && st.includes("out")) || st.includes("depart") || st === "left") continue;
      out.push(b);
    }
    return out;
  }

  private arrivalMin(b: Booking): number | null {
    return parseMinutes(b.arrival_time);
  }

  private commentPrefs(b: Booking): CommentPrefs {
    return parseComment(b.comment);
  }

  private isSuitable(room: Room, b: Booking, prefs: CommentPrefs): boolean {
    if (room.occupied_by) return false;
    let need = ROOM_TYPE_RANK[b.room_type] ?? 1;
    if (prefs.needBigger) need += 1;
    const have = ROOM_TYPE_RANK[room.type] ?? 1;
    if (have < need) return false; // too small
    if ((b.step_free && !prefs.stepFreeCancelled) || prefs.groundFloor) {
      if (room.floor !== 1) return false;
    }
    if (prefs.floorMin != null && room.floor < prefs.floorMin) return false;
    if (prefs.floorMax != null && room.floor > prefs.floorMax) return false;
    return true;
  }

  private roomScore(room: Room, b: Booking, prefs: CommentPrefs): number {
    let score = 0;
    const need = ROOM_TYPE_RANK[b.room_type] ?? 1;
    const have = ROOM_TYPE_RANK[room.type] ?? 1;
    if (prefs.preferBigger || b.children > 0 || prefs.needBigger) {
      score += (have - need) * 12; // bigger is better
    } else {
      score -= (have - need) * 4; // prefer exact size to conserve
    }
    if (prefs.quiet) score += room.floor * 3;
    // Conserve ground-floor rooms for guests who need them.
    if (!(b.step_free && !prefs.stepFreeCancelled) && !prefs.groundFloor && room.floor === 1) score -= 6;
    if (room.clean) score += 40;
    else score -= 20;
    return score;
  }

  private isRoomFreeForBooking(room: number): boolean {
    const r = this.rooms.get(room);
    if (!r) return false;
    if (r.occupied_by) return false;
    if (this.roomBookedBy.has(room)) return false;
    if ((this.blockedUntil.get(room) ?? 0) > this.now) return false;
    return true;
  }

  private findBestRoom(
    b: Booking,
    opts: { requireClean?: boolean; exclude?: Set<number> } = {},
  ): number | null {
    const prefs = this.commentPrefs(b);
    const candidates: Room[] = [];
    for (const r of this.rooms.values()) {
      if (opts.exclude?.has(r.room)) continue;
      if (!this.isRoomFreeForBooking(r.room)) continue;
      if (!this.isSuitable(r, b, prefs)) continue;
      if (opts.requireClean && !r.clean) continue;
      candidates.push(r);
    }
    if (!candidates.length) return null;

    if (prefs.adjacentKey) {
      const groupRooms: number[] = [];
      for (const [bid, r] of this.assignments) {
        const ob = this.bookings.get(bid);
        if (ob && ob.guest === b.guest) groupRooms.push(r);
      }
      if (groupRooms.length) {
        candidates.sort((a, c) => {
          const aNear = Math.min(...groupRooms.map((g) => Math.abs(a.room - g)));
          const cNear = Math.min(...groupRooms.map((g) => Math.abs(c.room - g)));
          return aNear - cNear;
        });
        return candidates[0].room;
      }
    }
    candidates.sort((a, c) => this.roomScore(c, b, prefs) - this.roomScore(a, b, prefs));
    return candidates[0].room;
  }

  // ------------------------------------------------------------------
  // Actions
  // ------------------------------------------------------------------

  private async assignRoom(b: Booking, depth = 0, exclude: Set<number> = new Set()): Promise<boolean> {
    if (this.assignments.has(b.booking_id)) return true;
    const arrived = this.arrived.has(b.booking_id);
    const aMin = this.arrivalMin(b);
    const soon = arrived || (aMin != null && aMin <= this.now + 60);
    const room = this.findBestRoom(b, { requireClean: soon, exclude });
    if (room == null) {
      if (soon) {
        // No clean suitable room; make sure any suitable dirty room gets cleaned.
        const anyRoom = this.findBestRoom(b, { exclude });
        if (anyRoom != null) this.dirtySince.set(anyRoom, this.now);
      }
      return false;
    }
    const res = await api.assign(b.booking_id, room);
    if (res.ok) {
      this.assignments.set(b.booking_id, room);
      this.roomBookedBy.set(room, b.booking_id);
      this.stats.assigned++;
      this.log(`✅ assign ${b.booking_id} (${b.guest}) → room ${room} (${this.rooms.get(room)?.type ?? "?"})`);
      this.happening("assign", { booking_id: b.booking_id, guest: b.guest, room });
      const rr = this.rooms.get(room);
      if (rr && !rr.clean && rr.occupied_by == null) {
        this.dirtySince.set(room, this.now);
      }
      return true;
    }
    const err = errMsg(res.raw);
    if (res.status === 409 && /could not move/i.test(err) && depth < 4) {
      // Target room occupied in a race — try the next best room.
      exclude.add(room);
      this.warn(`assign ${b.booking_id} → ${room} blocked (occupied), retrying next room`);
      return this.assignRoom(b, depth + 1, exclude);
    }
    this.warn(`assign FAILED ${b.booking_id} → ${room} (HTTP ${res.status}: ${err})`);
    return false;
  }

  private async startClean(room: number, cleanerIdx: number): Promise<void> {
    const rr = this.rooms.get(room);
    if (!rr) return;
    if (rr.occupied_by) {
      this.warn(`refusing to clean occupied room ${room}`);
      return;
    }
    if (rr.cleaner_inside) return;
    const res = await api.clean(room);
    if (res.ok) {
      this.cleanerBusyUntil[cleanerIdx] = this.now + CONFIG.CLEAN_DURATION_MIN;
      this.cleanerRoom[cleanerIdx] = room;
      this.stats.cleaned++;
      this.log(`🧹 clean ${room} (cleaner ${cleanerIdx + 1})`);
      this.happening("clean_start", { room, cleaner: cleanerIdx + 1 });
    } else {
      const bu = busyUntil(res.raw);
      if (bu != null) {
        this.cleanerBusyUntil[cleanerIdx] = bu;
        this.log(`🧹 clean ${room} deferred (cleaner ${cleanerIdx + 1} busy until ${fmtMinutes(bu)})`);
      } else {
        this.warn(`clean FAILED ${room} (HTTP ${res.status}: ${errMsg(res.raw)})`);
      }
    }
  }

  private async startRepair(room: number): Promise<void> {
    if (this.repairBusyUntil > this.now) return;
    const res = await api.repair(room);
    if (res.ok) {
      this.repairBusyUntil = this.now + CONFIG.REPAIR_DURATION_MIN;
      this.repairRoom = room;
      this.repairPending.delete(room);
      this.stats.repaired++;
      this.log(`🔧 repair ${room}`);
      this.happening("repair_start", { room });
    } else {
      const bu = busyUntil(res.raw);
      if (bu != null) {
        this.repairBusyUntil = bu;
        this.log(`🔧 repair ${room} deferred (repair person busy until ${fmtMinutes(bu)})`);
      } else {
        this.warn(`repair FAILED ${room} (HTTP ${res.status}: ${errMsg(res.raw)})`);
      }
    }
  }

  private async moveGuest(bookingId: string): Promise<boolean> {
    const current = this.assignments.get(bookingId);
    if (current == null) return false;
    const b = this.bookings.get(bookingId);
    if (!b) return false;
    const newRoom = this.findBestRoom(b, { exclude: new Set([current]) });
    if (newRoom == null) {
      this.warn(`move ${bookingId}: no suitable free room available`);
      return false;
    }
    const res = await api.assign(bookingId, newRoom);
    if (res.ok) {
      this.roomBookedBy.delete(current);
      this.assignments.set(bookingId, newRoom);
      this.roomBookedBy.set(newRoom, bookingId);
      this.log(`🔄 moved ${bookingId} (${b.guest}) ${current} → ${newRoom}`);
      this.happening("assign", { booking_id: bookingId, guest: b.guest, room: newRoom });
      this.dirtySince.set(current, this.now);
      return true;
    }
    this.warn(`move ${bookingId} FAILED (HTTP ${res.status}: ${errMsg(res.raw)})`);
    return false;
  }

  private enqueueRepair(bookingId: string, at: number): void {
    const b = this.bookings.get(bookingId);
    const room = this.assignments.get(bookingId) ?? b?.room;
    if (room == null) {
      this.warn(`repair requested by ${bookingId} but no room known`);
      return;
    }
    if (this.repairPending.has(room) || this.repairRoom === room) return;
    this.repairPending.add(room);
    this.repairQueue.push({ room, reportedAt: at });
    this.log(`🔧 queued repair for room ${room}`);
  }

  private async replyToMessage(m: Message): Promise<void> {
    if (m.replied || this.repliedIds.has(m.message_id)) return;
    const b = m.booking_id ? this.bookings.get(m.booking_id) : undefined;
    const text = replyTextFor(m.topics, b?.guest ?? null, m.managerApproved);
    const res = await api.reply(m.message_id, text, m.topics, m.escalate);
    if (res.ok) {
      m.replied = true;
      this.repliedIds.add(m.message_id);
      this.stats.replied++;
      this.log(`💬 reply ${m.message_id} topics=[${m.topics.join(",")}] escalate=${m.escalate}`);
      this.happening("reply", { message_id: m.message_id, topics: m.topics, escalate: m.escalate });
      this.saveState();
    } else if (/already has a reply|already replied/i.test(errMsg(res.raw))) {
      // A previous attempt actually succeeded server-side — stop retrying.
      m.replied = true;
      this.repliedIds.add(m.message_id);
      this.log(`💬 reply ${m.message_id} (already answered — marking done)`);
      this.saveState();
    } else {
      this.warn(`reply FAILED ${m.message_id} (HTTP ${res.status}: ${errMsg(res.raw)})`);
    }
  }

  private async handleNotice(n: Notice): Promise<void> {
    if (this.handledNotices.has(n.text)) return;
    const p = parseNotice(n.text);
    this.warn(`🛎  NOTICE (deadline ${fmtMinutes(n.deadline)}): ${n.text}`);

    // Block the affected rooms from new assignments while the constraint lasts.
    if (p.rooms.length && (p.move || p.clean || p.evacuate)) {
      // "until tomorrow" / "rest of the day" -> block for the whole day.
      const wholeDay = /tomorrow|rest of the day|further notice|until (the )?end of (the )?day/.test(n.text);
      const base = wholeDay ? CONFIG.DAY_END : (n.deadline ?? this.now + 120);
      const until = wholeDay ? base : base + (p.keepEmptyMinutes ?? 60);
      for (const room of p.rooms) {
        this.blockedUntil.set(room, Math.max(this.blockedUntil.get(room) ?? 0, until));
      }
      this.log(`  notice: blocked rooms [${p.rooms.join(",")}] until ${fmtMinutes(until)}`);
    }

    if (p.evacuate) {
      const rooms = p.rooms.length ? p.rooms : [...this.rooms.keys()];
      for (const room of rooms) {
        const occ = this.rooms.get(room)?.occupied_by;
        if (occ) await this.moveGuest(occ);
      }
    }

    // Move guests out of the listed rooms (safety inspection etc.).
    if (p.move && p.rooms.length) {
      for (const room of p.rooms) {
        const occ = this.rooms.get(room)?.occupied_by;
        if (occ) {
          this.log(`  notice: moving ${occ} out of room ${room}`);
          await this.moveGuest(occ);
        }
      }
    }

    // Clean the listed rooms (now empty).
    if (p.clean && p.rooms.length) {
      for (const room of p.rooms) {
        if (!this.rooms.get(room)?.occupied_by) {
          this.dirtySince.set(room, this.now);
          this.log(`  notice: queued clean for room ${room}`);
        }
      }
    }

    // Repair the listed rooms.
    if (p.repair && p.rooms.length) {
      for (const room of p.rooms) {
        if (!this.repairPending.has(room)) {
          this.repairQueue.push({ room, reportedAt: this.now });
          this.repairPending.add(room);
          this.log(`  notice: queued repair for room ${room}`);
        }
      }
    }

    this.handledNotices.add(n.text);
  }

  // ------------------------------------------------------------------
  // Manual command file
  // ------------------------------------------------------------------

  private async processCommands(): Promise<void> {
    try {
      if (!existsSync(this.commandFile)) return;
      const lines = readFileSync(this.commandFile, "utf8").split("\n").filter((l) => l.trim());
      for (let i = this.commandsProcessed; i < lines.length; i++) {
        this.commandsProcessed = i + 1;
        const line = lines[i].trim();
        if (!line || line.startsWith("#")) continue;
        let cmd: Record<string, unknown>;
        try {
          cmd = JSON.parse(line);
        } catch {
          this.warn(`command parse error: ${line}`);
          continue;
        }
        this.log(`▶️  manual command: ${line}`);
        switch (cmd.action) {
          case "assign":
            if (cmd.booking_id && typeof cmd.room === "number") {
              await api.assign(String(cmd.booking_id), cmd.room);
              this.assignments.set(String(cmd.booking_id), cmd.room);
              this.roomBookedBy.set(cmd.room, String(cmd.booking_id));
            }
            break;
          case "clean":
            if (typeof cmd.room === "number") await api.clean(cmd.room);
            break;
          case "repair":
            if (typeof cmd.room === "number") await api.repair(cmd.room);
            break;
          case "reply":
            if (cmd.message_id) {
              await api.reply(
                String(cmd.message_id),
                String(cmd.text ?? ""),
                Array.isArray(cmd.topics) ? (cmd.topics as string[]) : [],
                Boolean(cmd.escalate),
              );
            }
            break;
        }
      }
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------
  // Main decision pass
  // ------------------------------------------------------------------

  async decideAndAct(): Promise<void> {
    await this.processCommands();

    // 1. Replies (safety first).
    const unreplied = [...this.messages.values()].filter((m) => !m.replied && !this.repliedIds.has(m.message_id));
    unreplied.sort((a, b) => {
      const aUrg = a.topics.includes("safety") ? 0 : 1;
      const bUrg = b.topics.includes("safety") ? 0 : 1;
      if (aUrg !== bUrg) return aUrg - bUrg;
      return a.received_at - b.received_at;
    });
    for (const m of unreplied) {
      const deadline = m.topics.includes("safety")
        ? m.received_at + CONFIG.REPLY_SAFETY_DEADLINE_MIN
        : m.received_at + CONFIG.REPLY_DEADLINE_MIN;
      if (this.now >= deadline - 1) {
        this.warn(`⏰ message ${m.message_id} deadline approaching, replying now`);
      }
      await this.replyToMessage(m);
    }

    // 2. Notices.
    for (const n of this.notices) {
      if (n.deadline != null && this.now >= n.deadline) {
        this.warn(`⏰ NOTICE DEADLINE REACHED (${fmtMinutes(n.deadline)}) — acting now`);
      }
      await this.handleNotice(n);
    }

    // 3. Assign rooms (most urgent first).
    const active = this.activeBookings();
    const toAssign = active.filter((b) => !this.assignments.has(b.booking_id));
    toAssign.sort((a, b) => {
      const aArr = this.arrived.has(a.booking_id) ? 0 : 1;
      const bArr = this.arrived.has(b.booking_id) ? 0 : 1;
      if (aArr !== bArr) return aArr - bArr;
      const aMin = this.arrivalMin(a) ?? Number.MAX_SAFE_INTEGER;
      const bMin = this.arrivalMin(b) ?? Number.MAX_SAFE_INTEGER;
      return aMin - bMin;
    });
    for (const b of toAssign) {
      const aMin = this.arrivalMin(b);
      const arrived = this.arrived.has(b.booking_id);
      const imminent = aMin == null || aMin <= this.now + 180;
      if (arrived || imminent) {
        await this.assignRoom(b);
      }
    }

    // 4. Repairs.
    this.repairQueue.sort((a, b) => a.reportedAt - b.reportedAt);
    if (this.repairBusyUntil <= this.now && this.repairQueue.length) {
      const next = this.repairQueue.shift()!;
      await this.startRepair(next.room);
    }

    // 5. Cleaning.
    const dirty = [...this.dirtySince.keys()]
      .filter((room) => {
        const r = this.rooms.get(room);
        if (!r) return false;
        if (r.occupied_by) return false;
        if (r.cleaner_inside) return false;
        if (r.clean) return false;
        return true;
      })
      .sort((a, b) => {
        const aNeed = this.roomNeededSoon(a);
        const bNeed = this.roomNeededSoon(b);
        if (aNeed !== bNeed) return aNeed - bNeed;
        return (this.dirtySince.get(a) ?? 0) - (this.dirtySince.get(b) ?? 0);
      });

    for (let i = 0; i < CONFIG.NUM_CLEANERS; i++) {
      if (this.cleanerBusyUntil[i] <= this.now && dirty.length) {
        const room = dirty.shift()!;
        await this.startClean(room, i);
      }
    }

    this.saveState();
  }

  private roomNeededSoon(room: number): number {
    for (const [bid, r] of this.assignments) {
      if (r === room) {
        const b = this.bookings.get(bid);
        if (b) {
          const aMin = this.arrivalMin(b);
          if (this.arrived.has(bid)) return 0;
          if (aMin != null && aMin <= this.now + 90) return 0;
        }
      }
    }
    return 1;
  }

  // ------------------------------------------------------------------
  // Snapshot for the UI
  // ------------------------------------------------------------------

  getSnapshot(): Snapshot {
    const rooms = [...this.rooms.values()]
      .sort((a, b) => a.room - b.room)
      .map((r) => {
        const bid = this.roomBookedBy.get(r.room);
        return {
          room: r.room,
          floor: r.floor,
          type: r.type,
          occupied_by: r.occupied_by,
          guest: r.occupied_by ? (this.bookings.get(r.occupied_by)?.guest ?? r.occupied_by) : null,
          clean: r.clean,
          cleaner_inside: r.cleaner_inside,
          reserved_for: bid ?? null,
        };
      });

    const bookings = [...this.bookings.values()]
      .map((b) => ({
        booking_id: b.booking_id,
        guest: b.guest,
        room_type: b.room_type,
        children: b.children,
        step_free: b.step_free,
        status: b.status,
        room: this.assignments.get(b.booking_id) ?? b.room,
        comment: b.comment,
        arrived: this.arrived.has(b.booking_id),
        arrivalMin: this.arrivalMin(b),
      }))
      .filter((b) => !this.cancelled.has(b.booking_id) && !this.checkedOut.has(b.booking_id));

    const messages = [...this.messages.values()].map((m) => {
      const bk = m.booking_id ? this.bookings.get(m.booking_id) : undefined;
      return {
        message_id: m.message_id,
        booking_id: m.booking_id,
        guest: bk?.guest ?? null,
        room: m.booking_id ? this.assignments.get(m.booking_id) ?? bk?.room ?? null : null,
        text: m.text,
        topics: m.topics,
        escalate: m.escalate,
        replied: m.replied || this.repliedIds.has(m.message_id),
      };
    });

    return {
      time: this.now,
      timeStr: fmtMinutes(this.now),
      finished: false,
      rooms,
      cleaners: this.cleanerRoom.map((r, i) => ({ busyUntil: this.cleanerBusyUntil[i], room: r })),
      repair: { busyUntil: this.repairBusyUntil, room: this.repairRoom },
      bookings,
      messages,
      notices: this.notices.map((n) => ({ text: n.text, deadline: n.deadline })),
      dirtyRooms: [...this.dirtySince.keys()],
      stats: { ...this.stats },
    };
  }
}
