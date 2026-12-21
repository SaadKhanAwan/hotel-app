// Central configuration.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// Tiny .env loader (no dependencies): reads KEY=VALUE lines from .env if present.
function loadDotEnv(): void {
  try {
    const envPath = join(process.cwd(), ".env");
    if (!existsSync(envPath)) return;
    for (const line of readFileSync(envPath, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    /* ignore */
  }
}
loadDotEnv();

const API_KEY = process.env.HOTEL_KEY;
if (!API_KEY) {
  console.error(
    "\nMissing HOTEL_KEY.\n" +
      "Set it in a .env file (HOTEL_KEY=your_key) or run with:\n" +
      "  HOTEL_KEY=your_key npm start\n",
  );
  process.exit(1);
}

export const CONFIG = {
  API_KEY,
  BASE_URL: "https://ai-interview.azzurrohotels.com/api/hotel/v1",

  // Rate limit: 5 requests/second. We stay a bit under it.
  MAX_RPS: 4.5,

  // Main loop cadence (ms).
  LOOP_INTERVAL_MS: 1200,

  // How often (in loop iterations) to do full /rooms + /bookings refresh.
  ROOMS_REFRESH_EVERY: 1,
  BOOKINGS_REFRESH_EVERY: 6,

  // Hotel day window (minutes since midnight).
  DAY_START: 6 * 60,
  DAY_END: 22 * 60,

  // Timings in hotel-minutes.
  GUEST_WAIT_MIN: 30,
  CLEAN_DURATION_MIN: 30,
  CLEAN_DEADLINE_MIN: 4 * 60,
  REPAIR_DURATION_MIN: 45,
  REPAIR_DEADLINE_MIN: 2 * 60,
  REPLY_DEADLINE_MIN: 2 * 60,
  REPLY_SAFETY_DEADLINE_MIN: 30,
  NUM_CLEANERS: 2,
};
