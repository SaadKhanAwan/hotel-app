// Minimal zero-dependency HTTP server: serves the static UI and streams
// live state to it over Server-Sent Events.
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export interface WebServer {
  port: number;
  broadcast: (payload: unknown) => void;
}

export function startServer(opts: {
  port: number;
  publicDir: string;
  getSnapshot: () => unknown;
}): WebServer {
  const clients = new Set<ServerResponse>();

  function send(res: ServerResponse, status: number, contentType: string, body: Buffer | string): void {
    res.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-store" });
    res.end(body);
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse): void {
    let urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
    if (urlPath === "/") urlPath = "/index.html";
    const safe = normalize(urlPath).replace(/^(\.\.[/\\])+/, "");
    const filePath = join(opts.publicDir, safe);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      send(res, 404, "text/plain", "Not found");
      return;
    }
    const ext = extname(filePath).toLowerCase();
    send(res, 200, MIME[ext] ?? "application/octet-stream", readFileSync(filePath));
  }

  const server = createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    try {
      if (url === "/api/state") {
        send(res, 200, "application/json", JSON.stringify(opts.getSnapshot()));
        return;
      }
      if (url === "/api/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write("retry: 1000\n\n");
        res.write(`data: ${JSON.stringify({ snapshot: opts.getSnapshot(), happenings: [] })}\n\n`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      serveStatic(req, res);
    } catch (e) {
      try {
        send(res, 500, "text/plain", String(e));
      } catch {
        /* ignore */
      }
    }
  });

  server.listen(opts.port, () => {
    console.log(`UI available at http://localhost:${opts.port}`);
  });

  return {
    port: opts.port,
    broadcast(payload: unknown) {
      const data = `data: ${JSON.stringify(payload)}\n\n`;
      for (const c of clients) {
        try {
          c.write(data);
        } catch {
          clients.delete(c);
        }
      }
    },
  };
}
