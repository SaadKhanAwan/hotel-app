// Central configuration.
export const CONFIG = {
  // Your API key (also overridable via HOTEL_KEY env var).
  API_KEY: process.env.HOTEL_KEY ?? "YOUR_HOTEL_KEY_HERE",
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
