# Hotel Runner — Autonomous Hotel Operations Agent

A single-process TypeScript agent that runs a small hotel by itself through the
Azzurro Hotels API (`https://ai-interview.azzurrohotels.com/api/hotel/v1`).

It books guests into rooms, keeps rooms clean, schedules repairs, answers guest
messages, and reacts to operational notices — all in real time as a "hotel day"
advances (06:00–22:00 compressed into ~12 minutes in practice).

## How it works

The runner polls three read endpoints and drives four write endpoints in a
single event loop, with a global rate limiter that stays under the API's
5 requests/second cap:

| Endpoint | Purpose |
| --- | --- |
| `GET /status` | Is the day finished? |
| `GET /rooms` | Live room state (occupied, clean, cleaner inside) |
| `GET /bookings` | Booking report (refreshed hourly server-side) |
| `GET /events?after=N` | Real-time event stream (the source of truth) |
| `POST /assign` | Give a booking a room |
| `POST /clean` | Dispatch a cleaner |
| `POST /repair` | Dispatch the repair person |
| `POST /reply` | Answer a guest message (topics + escalate) |

### Decision engine

- **Room assignment** — every active booking is matched to a *free, clean,
  suitable* room. Suitability enforces the two hard rules (a guest can never get
  a room smaller than booked; `step_free` guests must be on floor 1) and reads
  each booking's free-text comment for extra requirements (ground floor,
  high/quiet floor, "bigger room", adjacent rooms for groups). Soft scoring
  conserves scarce rooms — ground-floor and family rooms are held back for the
  guests who actually need them.
- **Cleaning** — rooms become dirty on checkout; the two 30-minute cleaners are
  scheduled by urgency (rooms needed for imminent arrivals first, then oldest
  dirt). Cleaners are never sent into occupied rooms.
- **Repairs** — one 45-minute repair person, queued FIFO by report time, within
  the 2-hour SLA.
- **Messages** — each message is classified into topics (room_problem, noise,
  late_arrival, early_checkin, refund, lost_property, safety, question).
  `escalate` is `true` only for refund requests or safety issues. Safety
  messages are answered within 30 minutes, everything else within 2 hours.
  Refund requests are *never* promised — only escalated to a manager.
- **Notices** — a plain-English deadline is parsed and the required action is
  taken before it expires. A `commands.jsonl` file is polled every loop so a
  human (or LLM) can hand-drive any unexpected notice mid-run.

### Resilience

- Global rate limiter (≈4.5 req/s) with automatic backoff.
- State is persisted to `run-state.json` (event cursor, replied message IDs,
  room assignments) so a crash/restart re-syncs cleanly via a full event replay.
- Defensive parsers tolerate variation in API response shapes.
- Human-readable log written to `hotel.log` for live monitoring.

## Tech stack & why

- **TypeScript on Node.js** (run directly with `tsx`, no build step) — chosen so
  the code can be edited *while the day is running* when the mid-day notice
  arrives, without a recompile.
- **Zero runtime dependencies** — just `fetch`, so there's nothing to break
  mid-run and no network beyond the hotel API itself.

## Running

```bash
npm install
cp .env.example .env   # then edit .env and add your key
npm start
```

1. On the interview page, start a practice or final day.
2. Run `npm start` (or `HOTEL_KEY=… npm start`).
3. Open **http://localhost:8080** for the live animated dashboard.
4. Watch the terminal / `hotel.log`; the day finishes automatically.

> The runner re-syncs on every start (full event replay + live room/booking
> state), so you can restart it mid-day safely.

## Manual intervention (`commands.jsonl`)

The final day includes an unexpected notice around the middle. If the
heuristic notice handler can't cover it, you can hand-drive the API while the
day runs by appending one JSON command per line to `commands.jsonl` (the runner
polls it every loop):

```json
{"action":"assign","booking_id":"B1234","room":304}
{"action":"clean","room":304}
{"action":"repair","room":304}
{"action":"reply","message_id":"M100","text":"…","topics":["refund"],"escalate":true}
```

Each line is processed once, in order. Any notice text is also logged loudly
(with its parsed deadline + rooms) so a human can spot it immediately.

## Self-test

```bash
npm run test   # or: npx tsx scripts/selftest.ts
```

Verifies parsers, comment/message classifiers and notice parsing against real
captured API shapes.

## Real business problem

Small hotels routinely juggle reservations, housekeeping, maintenance and guest
messages across a handful of staff with no dedicated front desk at night. This
agent shows how a single always-on process can coordinate all of those
operational decisions in real time, respecting the hotel's physical constraints
(room types, accessibility, cleaner/repair capacity) and service-level
agreements (reply and repair deadlines), and hand off only the genuinely
escalatable cases (refunds, safety) to a human manager.
