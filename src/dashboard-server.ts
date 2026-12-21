import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { defaultAgentDir, overview, sessionRoots, SessionStore } from "./dashboard/sessions.ts";

export const DASHBOARD_HELP = `Usage: nekopi dashboard [--port N] [--dir DIR]... [--agent-dir DIR] [--open]

Serve a local usage dashboard for Pi sessions: tokens, cache hits, cost, tool
calls, errors and throughput per session, with an overview across sessions.
It reads Pi's session files and writes nothing. It listens on 127.0.0.1 only.

  --port N         Port to listen on (default 4747; 0 picks a free one)
  --dir DIR        Read sessions from DIR instead of Pi's session locations; repeatable
  --agent-dir DIR  Pi agent directory (default: PI_CODING_AGENT_DIR or ~/.pi/agent)
  --open           Open the dashboard in the default browser`;

const DEFAULT_PORT = 4747;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};

interface Options { port: number; dirs: string[]; agentDir?: string; open: boolean }

export function parseDashboardArgs(args: readonly string[]): Options | "help" {
  const options: Options = { port: DEFAULT_PORT, dirs: [], open: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const value = () => {
      const next = args[++index];
      if (next === undefined) throw new Error(`${arg} needs a value\n\n${DASHBOARD_HELP}`);
      return next;
    };
    if (arg === "--help" || arg === "-h") return "help";
    else if (arg === "--open") options.open = true;
    else if (arg === "--port") {
      const port = Number(value());
      if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) throw new Error(`--port takes 0 to 65535\n\n${DASHBOARD_HELP}`);
      options.port = port;
    } else if (arg === "--dir") options.dirs.push(resolve(value()));
    else if (arg === "--agent-dir") options.agentDir = resolve(value());
    else throw new Error(`unexpected argument ${JSON.stringify(arg)}\n\n${DASHBOARD_HELP}`);
  }
  return options;
}

/** Answer only loopback host names, so a rebinding DNS name cannot read session data. */
function loopbackHost(header: string | undefined, port: number): boolean {
  return !!header && ["127.0.0.1", "localhost", "[::1]"].some(name => header === `${name}:${port}`);
}

function send(response: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8"): void {
  response.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff" });
  response.end(body);
}

/** JSON with a validator; an unchanged answer costs a 304 and no serialization. */
async function json(request: IncomingMessage, response: ServerResponse, version: string, body: () => Promise<unknown>) {
  const tag = `"${createHash("sha1").update(version).digest("base64url")}"`;
  const headers = { ETag: tag, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
  if (request.headers["if-none-match"] === tag) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  const value = await body();
  if (value === undefined) return send(response, 404, "No such session.");
  response.writeHead(200, { ...headers, "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

async function serveStatic(root: string, pathname: string, response: ServerResponse): Promise<void> {
  let relative: string;
  try { relative = decodeURIComponent(pathname); } catch { return send(response, 400, "Bad path."); }
  const candidates = relative.endsWith("/") ? [`${relative}index.html`] : [relative, `${relative}.html`];
  for (const candidate of candidates) {
    const file = resolve(root, `.${candidate}`);
    if (file !== root && !file.startsWith(root + sep)) return send(response, 403, "Forbidden.");
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) continue;
    response.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": candidate.startsWith("/_next/static/") ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    createReadStream(file).pipe(response);
    return;
  }
  const index = await stat(join(root, "index.html")).catch(() => undefined);
  if (!index) return send(response, 503, "The dashboard UI is not built. Run 'bun run build' in the nekopi checkout.");
  send(response, 404, "Not found.");
}

export async function startDashboard(options: Options & { staticDir: string; log?: (line: string) => void }): Promise<Server> {
  const agentDir = options.agentDir ?? defaultAgentDir();
  const roots = options.dirs.length ? options.dirs : await sessionRoots(agentDir);
  const store = new SessionStore(roots);
  const staticDir = resolve(options.staticDir);
  let port = options.port;

  const server = createServer((request, response) => {
    void (async () => {
      if (!loopbackHost(request.headers.host, port)) return send(response, 403, "Use http://127.0.0.1 to open the dashboard.");
      if (request.method !== "GET" && request.method !== "HEAD") return send(response, 405, "Method not allowed.");
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;
      if (path === "/api/sessions") {
        return json(request, response, await store.version(), async () => ({ roots, home: homedir(), sessions: await store.summaries() }));
      }
      if (path === "/api/overview") {
        const days = Number(url.searchParams.get("days") ?? "0");
        const since = Number.isFinite(days) && days > 0 ? Date.now() - days * 86_400_000 : 0;
        // The window moves with the clock, so the day is part of the version.
        const version = `${await store.version()}|${days}|${new Date().toDateString()}`;
        return json(request, response, version, async () => overview(await store.all(), since));
      }
      const match = /^\/api\/sessions\/([\w.-]{1,200})$/u.exec(path);
      if (match) {
        const id = match[1]!;
        await store.all();
        return json(request, response, `${id}|${await store.version(id)}`, () => store.session(id));
      }
      if (path.startsWith("/api/")) return send(response, 404, "Unknown endpoint.");
      return serveStatic(staticDir, path, response);
    })().catch(error => {
      if (!response.headersSent) send(response, 500, error instanceof Error ? error.message : String(error));
      else response.destroy();
    });
  });

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port, "127.0.0.1", () => { server.off("error", fail); done(); });
  });
  const address = server.address();
  if (address && typeof address === "object") port = address.port;
  // Parse in the background so the first page load finds the cache warm.
  void store.all().catch(() => undefined);
  options.log?.(`NekoPi dashboard: http://127.0.0.1:${port}\nReading ${roots.join(", ")}\nPress Ctrl+C to stop.`);
  return server;
}

function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? ["open", url]
    : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  const child = spawn(command[0]!, command.slice(1), { stdio: "ignore", detached: true });
  child.on("error", () => console.error(`nekopi: could not open a browser; visit ${url}`));
  child.unref();
}

export async function runDashboard(args: string[], staticDir: string): Promise<void> {
  const options = parseDashboardArgs(args);
  if (options === "help") { console.log(DASHBOARD_HELP); return; }
  const server = await startDashboard({ ...options, staticDir, log: line => console.log(line) });
  const address = server.address();
  if (options.open && address && typeof address === "object") openBrowser(`http://127.0.0.1:${address.port}`);
  await new Promise<void>(done => {
    const stop = () => {
      server.close(() => done());
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}
