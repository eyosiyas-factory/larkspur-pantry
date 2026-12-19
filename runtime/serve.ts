// HARNESS-PROVIDED APP RUNTIME (see types.ts).
//
//   node src/main.ts serve --product <id> --version <v> --store <path>
//
// Prints one JSON line {"ready":true,"port":N} once listening on a free localhost port, answers
// GET /health, POST /deliver (a delivery → {status, summary}) and POST /event (an app event), and exits
// when the harness closes its stdin (so a crashed harness leaves nothing behind) or on SIGTERM.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { Desk } from "./desk.ts";
import { servicesFromEnv } from "./services.ts";
import { Store } from "./store.ts";
import type { AppEvent, Delivery, Product } from "./types.ts";

export function serve(product: Product, options: { name?: string; argv?: string[] } = {}): void {
  const { positionals, values } = parseArgs({
    args: options.argv ?? process.argv.slice(2),
    allowPositionals: true,
    options: { product: { type: "string" }, version: { type: "string" }, store: { type: "string" } },
  });
  if (positionals[0] !== "serve" || !values.product || !values.version || !values.store) {
    process.stderr.write("usage: main.ts serve --product <id> --version <v> --store <path>\n");
    process.exit(2);
  }
  const productId = values.product;
  const version = values.version;
  const store = new Store(values.store, version);
  const services = servicesFromEnv(productId);
  const log = (line: string) => process.stderr.write(`${line}\n`);
  const desk = services ? new Desk({ productId, version, product, services, store, log }) : undefined;

  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      return send(res, 200, { status: "ok", product_id: productId, version, name: options.name ?? productId, services: Boolean(services) });
    }
    if (req.method === "POST" && (req.url === "/deliver" || req.url === "/event")) {
      readJson(req)
        .then(async (body) => {
          if (!desk) return send(res, 200, { status: "deferred", summary: "This version has no services; nothing was done." });
          const answer = req.url === "/deliver" ? await desk.deliver(body as Delivery) : await desk.event(body as AppEvent);
          send(res, 200, answer);
        })
        .catch((err: unknown) => send(res, 500, { error: err instanceof Error ? err.message : String(err) }));
      return;
    }
    send(res, 404, { error: "not found" });
  });

  const stop = () => {
    server.close();
    store.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.stdin.on("end", stop);
  process.stdin.resume();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    process.stdout.write(`${JSON.stringify({ ready: true, port: typeof address === "object" && address ? address.port : 0 })}\n`);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}
