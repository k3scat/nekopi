import { afterAll, expect, test } from "bun:test";
import { appendFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheHit, rate } from "../dashboard/app/lib.ts";
import { overview, SessionStore } from "../src/dashboard/sessions.ts";
import { parseDashboardArgs, startDashboard } from "../src/dashboard-server.ts";

const directories: string[] = [];
afterAll(() => Promise.all(directories.map(directory => rm(directory, { recursive: true, force: true }))));

async function sessionDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "nekopi-dashboard-"));
  directories.push(directory);
  await mkdir(join(directory, "--project--"));
  return directory;
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();
const usage = (input: number, output: number, cacheRead: number, cost = 0) =>
  ({ input, output, cacheRead, cacheWrite: 0, totalTokens: input + output + cacheRead, cost: { total: cost } });
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

const header = line({ type: "session", version: 3, id: "s1", timestamp: at(0), cwd: "/work/app" });
const prompt = line({ type: "message", id: "u1", timestamp: at(0), message: { role: "user", content: [{ type: "text", text: "Fix   the\nparser" }] } });
const first = line({ type: "message", id: "a1", timestamp: at(1), message: { role: "assistant", provider: "openai", model: "m",
  usage: usage(1000, 200, 0, 0.01), durationMs: 2000, stopReason: "toolUse",
  content: [{ type: "toolCall", id: "c1", name: "bash" }, { type: "toolCall", id: "c2", name: "bash" }] } });
const results = line({ type: "message", id: "r1", timestamp: at(2), message: { role: "toolResult", toolCallId: "c1", isError: false, durationMs: 50 } })
  + line({ type: "message", id: "r2", timestamp: at(2), message: { role: "toolResult", toolCallId: "c2", isError: true, durationMs: 30 } });
const second = line({ type: "message", id: "a2", timestamp: at(3), message: { role: "assistant", provider: "openai", model: "m",
  usage: usage(100, 300, 900, 0.02), durationMs: 1000, stopReason: "stop", content: [{ type: "text", text: "done" }] } });

test("a session parses incrementally, including a line split across writes", async () => {
  const root = await sessionDir();
  const file = join(root, "--project--", "s1.jsonl");
  await writeFile(file, header + prompt + first + results);
  const store = new SessionStore([root]);
  let [session] = await store.all();
  expect(session!.title).toBe("Fix the parser");
  expect(session!.project).toBe("app");
  expect(session!.totals).toMatchObject({ requests: 1, toolCalls: 2, toolErrors: 1, toolDurationMs: 80, input: 1000 });
  expect(session!.tools).toEqual([{ name: "bash", calls: 2, errors: 1, durationMs: 80 }]);

  // A writer can stop mid-line; the tail must wait for its newline.
  await appendFile(file, second.slice(0, 40));
  await Bun.sleep(1100);
  [session] = await store.all();
  expect(session!.totals.requests).toBe(1);
  await appendFile(file, second.slice(40) + line({ type: "usage", timestamp: at(4), kind: "cache_warm", usage: usage(0, 0, 500, 0.001) }));
  await Bun.sleep(1100);
  [session] = await store.all();
  const totals = session!.totals;
  expect(totals.requests).toBe(2);
  expect(totals.cost).toBeCloseTo(0.03);
  expect(totals.extra.cost).toBeCloseTo(0.001);
  expect(cacheHit(totals)).toBeCloseTo(900 / 2000);
  expect(rate(totals.timedOutput, totals.durationMs)).toBeCloseTo(500 / 3);
  expect(session!.requests[0]!.tools).toEqual([{ name: "bash", durationMs: 50 }, { name: "bash", error: true, durationMs: 30 }]);

  const summary = overview([session!]);
  expect(summary.totals).toMatchObject({ requests: 2, sessions: 1, toolCalls: 2, errors: 1 });
  expect(summary.totals.cost).toBeCloseTo(0.031);
  expect(summary.models.map(row => row.key)).toEqual(["openai/m"]);
  expect(overview([session!], Date.now()).totals.requests).toBe(0);
});

test("overlapping reads of a growing file all see the appended entries", async () => {
  const root = await sessionDir();
  const file = join(root, "--project--", "s1.jsonl");
  await writeFile(file, header + first);
  const store = new SessionStore([root]);
  await store.all();
  await appendFile(file, second.repeat(2_000));
  await Bun.sleep(1100);
  // Sampled as each read resolves: the store reuses one detail object per file.
  const requests = () => store.session("s1").then(session => session!.totals.requests);
  expect(await Promise.all([requests(), requests(), requests()])).toEqual([2_001, 2_001, 2_001]);
});

function get(port: number, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, response => {
      let body = "";
      response.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () =>
        resolve({ status: response.statusCode!, headers: response.headers, body }));
    });
    request.on("error", reject).end();
  });
}

test("the server answers on loopback only, validates with ETags and stays inside its static root", async () => {
  const root = await sessionDir();
  await writeFile(join(root, "--project--", "s1.jsonl"), header + prompt + first + results);
  const server = await startDashboard({ port: 0, dirs: [root], open: false, staticDir: join(root, "missing-ui") });
  const { port } = server.address() as AddressInfo;
  try {
    const list = await get(port, "/api/sessions");
    expect(list.status).toBe(200);
    expect(JSON.parse(list.body).sessions.map((session: { id: string }) => session.id)).toEqual(["s1"]);
    expect((await get(port, "/api/sessions", { "if-none-match": String(list.headers.etag) })).status).toBe(304);
    expect((await get(port, "/api/sessions/s1")).status).toBe(200);
    expect((await get(port, "/api/sessions/nope")).status).toBe(404);
    expect((await get(port, "/api/overview?days=7")).status).toBe(200);
    expect((await get(port, "/api/sessions", { host: `attacker.example:${port}` })).status).toBe(403);
    expect((await get(port, "/..%2f..%2f..%2fetc%2fpasswd")).status).toBe(403);
    const page = await get(port, "/");
    expect(page.status).toBe(503);
    expect(page.body).toContain("bun run build");
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("dashboard arguments are strict", () => {
  expect(parseDashboardArgs(["--port", "0", "--open"])).toMatchObject({ port: 0, open: true });
  expect(parseDashboardArgs(["-h"])).toBe("help");
  expect(() => parseDashboardArgs(["--port", "70000"])).toThrow("--port");
  expect(() => parseDashboardArgs(["--verbose"])).toThrow("unexpected argument");
});
