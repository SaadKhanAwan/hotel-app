// Entry point: initial sync, web UI, then the main polling/decision loop.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HotelEngine } from "./engine.js";
import { api, sleep } from "./api.js";
import { CONFIG } from "./config.js";
import { parseRooms, parseBookings, parseEvents } from "./parse.js";
import { parseMinutes } from "./time.js";
import { Logger } from "./logger.js";
import { startServer } from "./server.js";

function updateNow(engine: HotelEngine, hotel_time: string | null): void {
  const m = parseMinutes(hotel_time);
  if (m != null) engine.now = m;
}

/** Fetch all pages of the bookings report. */
async function fetchAllBookings(engine: HotelEngine): Promise<void> {
  let all = parseBookings(null);
  let page = 1;
  let pages = 1;
  for (;;) {
    const res = await api.bookings(page);
    updateNow(engine, res.hotel_time);
    const raw = (res.raw ?? {}) as Record<string, unknown>;
    all = all.concat(parseBookings(raw));
    pages = typeof raw.pages === "number" ? raw.pages : 1;
    if (page >= pages) break;
    page++;
  }
  engine.applyBookings(all);
}

async function initialSync(engine: HotelEngine): Promise<void> {
  const roomsRes = await api.rooms();
  updateNow(engine, roomsRes.hotel_time);
  engine.applyRooms(parseRooms(roomsRes.raw));

  await fetchAllBookings(engine);

  // Replay all events from the beginning to rebuild state (idempotent).
  let after = 0;
  let guard = 0;
  while (guard++ < 500) {
    const evRes = await api.events(after);
    updateNow(engine, evRes.hotel_time);
    const { events, next } = parseEvents(evRes.raw);
    for (const e of events) engine.applyEvent(e);
    // Stop when the cursor stops advancing (the API returns next=0 when there
    // are no events yet, and next=lastSeq once we've consumed everything).
    if (next == null || events.length === 0 || next <= after) break;
    after = next;
  }
  engine.cursor = after;
}

async function main(): Promise<void> {
  console.log("=== Azzurro Hotel autonomous runner ===");
  try {
    writeFileSync("hotel.log", "");
  } catch {
    /* ignore */
  }
  const logger = new Logger("hotel.log");
  const engine = new HotelEngine(logger);
  engine.loadState();

  // Start the UI server.
  const ui = startServer({
    port: Number(process.env.PORT ?? 8080),
    publicDir: join(process.cwd(), "public"),
    getSnapshot: () => engine.getSnapshot(),
  });

  await initialSync(engine);
  logger.info(engine.now, `initial sync done: ${engine.rooms.size} rooms, ${engine.bookings.size} bookings, cursor=${engine.cursor}`);

  let i = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const status = await api.status();
    updateNow(engine, status.hotel_time);
    if (status.ok && status.raw && typeof status.raw === "object") {
      const s = status.raw as Record<string, unknown>;
      if (
        s.finished === true ||
        s.finished === "true" ||
        s.day_finished === true ||
        s.status === "finished"
      ) {
        console.log("\n=== DAY FINISHED ===");
        console.log(JSON.stringify(s, null, 2));
        ui.broadcast({ snapshot: engine.getSnapshot(), happenings: [], logs: [], finished: true });
        break;
      }
    }

    // Events (real-time).
    const evRes = await api.events(engine.cursor);
    updateNow(engine, evRes.hotel_time);
    const { events, next } = parseEvents(evRes.raw);
    for (const e of events) engine.applyEvent(e);
    engine.cursor = next ?? engine.lastEventId;

    // Rooms.
    const roomsRes = await api.rooms();
    updateNow(engine, roomsRes.hotel_time);
    engine.applyRooms(parseRooms(roomsRes.raw));

    // Bookings (hourly-refreshed, paginated).
    if (i % CONFIG.BOOKINGS_REFRESH_EVERY === 0) {
      await fetchAllBookings(engine);
    }

    await engine.decideAndAct();

    ui.broadcast({
      snapshot: engine.getSnapshot(),
      happenings: engine.drainHappenings(),
      logs: logger.recent(50),
      finished: false,
    });

    i++;
    await sleep(CONFIG.LOOP_INTERVAL_MS);
  }

  engine.saveState();
  console.log("Runner stopped.");
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
