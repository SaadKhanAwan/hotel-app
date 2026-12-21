// Thin API client with global rate limiting (≤5 req/s, we target ~4.5).
import { CONFIG } from "./config.js";

const requestTimes: number[] = [];

async function throttle(): Promise<void> {
  const now = Date.now();
  // Drop timestamps older than 1s.
  while (requestTimes.length && now - requestTimes[0] > 1000) requestTimes.shift();
  if (requestTimes.length >= Math.floor(CONFIG.MAX_RPS)) {
    const waitMs = 1000 - (now - requestTimes[0]) + 20;
    if (waitMs > 0) await sleep(waitMs);
  }
  requestTimes.push(Date.now());
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  body: T | null;
  raw: unknown;
  hotel_time: string | null;
}

async function request<T>(method: string, path: string, jsonBody?: unknown): Promise<ApiResult<T>> {
  const isGet = method === "GET";
  let lastRaw: unknown = null;
  let lastStatus = 0;
  const attempts = isGet ? 3 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await throttle();
    const url = CONFIG.BASE_URL + path;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${CONFIG.API_KEY}`,
          "Content-Type": "application/json",
        },
        body: jsonBody !== undefined ? JSON.stringify(jsonBody) : undefined,
      });
    } catch (e) {
      lastRaw = e;
      lastStatus = 0;
      if (attempt < attempts - 1) await sleep(400 * (attempt + 1));
      continue;
    }
    let raw: unknown = null;
    try {
      raw = await res.json();
    } catch {
      raw = null;
    }
    lastRaw = raw;
    lastStatus = res.status;
    const hotel_time = extractHotelTime(raw);
    // Transient server errors (503/504) on reads: retry after a short wait.
    if (isGet && (res.status === 503 || res.status === 504 || res.status === 429) && attempt < attempts - 1) {
      await sleep(400 * (attempt + 1));
      continue;
    }
    return {
      ok: res.ok,
      status: res.status,
      body: raw as T | null,
      raw,
      hotel_time,
    };
  }
  return { ok: false, status: lastStatus, body: null, raw: lastRaw, hotel_time: null };
}

function extractHotelTime(raw: unknown): string | null {
  if (raw && typeof raw === "object" && "hotel_time" in (raw as Record<string, unknown>)) {
    const v = (raw as Record<string, unknown>).hotel_time;
    return v == null ? null : String(v);
  }
  return null;
}

export const api = {
  status: () => request<unknown>("GET", "/status"),
  rooms: () => request<unknown>("GET", "/rooms"),
  bookings: (page?: number) =>
    request<unknown>("GET", page != null ? `/bookings?page=${page}` : "/bookings"),
  events: (after: number) => request<unknown>("GET", `/events?after=${after}`),
  assign: (booking_id: string, room: number) =>
    request<unknown>("POST", "/assign", { booking_id, room }),
  clean: (room: number) => request<unknown>("POST", "/clean", { room }),
  repair: (room: number) => request<unknown>("POST", "/repair", { room }),
  reply: (message_id: string, text: string, topics: string[], escalate: boolean) =>
    request<unknown>("POST", "/reply", { message_id, text, topics, escalate }),
};
