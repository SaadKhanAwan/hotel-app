// Logger with an in-memory ring buffer (for the web UI) + file output (for tailing).
import { appendFileSync, writeFileSync } from "node:fs";
import { fmtMinutes } from "./time.js";

export interface LogEntry {
  time: number;
  level: "info" | "warn";
  msg: string;
}

const MAX_BUFFER = 500;

export class Logger {
  private buffer: LogEntry[] = [];
  private file: string | null;
  private subscribers: ((e: LogEntry) => void)[] = [];

  constructor(file: string | null = null, truncate = false) {
    this.file = file;
    if (file && truncate) {
      try {
        writeFileSync(file, "");
      } catch {
        /* ignore */
      }
    }
  }

  info(now: number, msg: string): void {
    this.push(now, "info", msg);
  }

  warn(now: number, msg: string): void {
    this.push(now, "warn", msg);
  }

  private push(time: number, level: "info" | "warn", msg: string): void {
    const entry: LogEntry = { time, level, msg };
    this.buffer.push(entry);
    if (this.buffer.length > MAX_BUFFER) this.buffer.shift();

    const line = `[${fmtMinutes(time)}]${level === "warn" ? " ⚠️ " : " "}${msg}`;
    console.log(line);
    if (this.file) {
      try {
        appendFileSync(this.file, line + "\n");
      } catch {
        /* ignore */
      }
    }
    for (const s of this.subscribers) s(entry);
  }

  onEntry(fn: (e: LogEntry) => void): void {
    this.subscribers.push(fn);
  }

  recent(count = 60): LogEntry[] {
    return this.buffer.slice(-count);
  }
}
