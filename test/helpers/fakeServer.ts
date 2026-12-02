import http from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

export type Handler = (req: RecordedRequest) => { status?: number; json?: unknown; text?: string; delayMs?: number } | undefined;

/** A tiny HTTP server that records requests and answers with a configurable handler. */
export class FakeServer {
  readonly requests: RecordedRequest[] = [];
  handler: Handler = () => ({ status: 404, text: "Not found" });
  private server?: http.Server;
  url = "";

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const u = new URL(req.url ?? "/", "http://localhost");
        const recorded: RecordedRequest = {
          method: req.method ?? "GET",
          path: u.pathname,
          query: Object.fromEntries(u.searchParams.entries()),
          headers: req.headers,
          body: raw ? safeJson(raw) : undefined,
        };
        this.requests.push(recorded);
        const answer = this.handler(recorded) ?? { status: 200, text: "" };
        const send = () => {
          res.statusCode = answer.status ?? 200;
          if (answer.json !== undefined) {
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(answer.json));
          } else {
            res.end(answer.text ?? "");
          }
        };
        if (answer.delayMs) setTimeout(send, answer.delayMs);
        else send();
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", () => resolve()));
    this.url = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections?.();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }

  reset(): void {
    this.requests.length = 0;
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
