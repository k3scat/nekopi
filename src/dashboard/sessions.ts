import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

/** Token and cost counters. Reasoning is a subset of output, as Pi reports it. */
export interface Tally {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface Totals extends Tally {
  requests: number;
  /** Summed request time, only for requests that report one. */
  durationMs: number;
  /** Output tokens of the requests counted in durationMs, for an honest tokens-per-second. */
  timedOutput: number;
  toolCalls: number;
  toolErrors: number;
  toolDurationMs: number;
  requestErrors: number;
  aborted: number;
  /** Usage outside requests: cache warming, compaction, branch summaries, extension records. */
  extra: Tally;
}

export interface ToolCall { name: string; error?: boolean; durationMs?: number }

export interface Request extends Tally {
  at: number;
  model: string;
  durationMs?: number;
  stop: string;
  tools: ToolCall[];
}

export interface ToolStat { name: string; calls: number; errors: number; durationMs: number }

export interface SessionSummary {
  id: string;
  cwd: string;
  project: string;
  title: string;
  startedAt: number;
  updatedAt: number;
  models: string[];
  totals: Totals;
}

export interface SessionDetail extends SessionSummary {
  file: string;
  parentSession?: string;
  requests: Request[];
  tools: ToolStat[];
  extra: Array<Tally & { kind: string; at: number }>;
}

interface Parsed {
  version: string;
  offset: number;
  rest: Buffer;
  detail: SessionDetail;
  pending: Map<string, ToolCall>;
  name?: string;
  firstPrompt?: string;
}

const TITLE_CHARS = 80;
const SCAN_TTL_MS = 1_000;
const NEWLINE = 0x0a;

function tally(): Tally {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function totals(): Totals {
  return { ...tally(), requests: 0, durationMs: 0, timedOutput: 0, toolCalls: 0, toolErrors: 0,
    toolDurationMs: 0, requestErrors: 0, aborted: 0, extra: tally() };
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function usageTally(usage: unknown): Tally {
  const value = (usage ?? {}) as Record<string, unknown>;
  return { input: num(value.input), output: num(value.output), reasoning: num(value.reasoning),
    cacheRead: num(value.cacheRead), cacheWrite: num(value.cacheWrite),
    cost: num((value.cost as Record<string, unknown> | undefined)?.total) };
}

function add(into: Tally, from: Tally): void {
  into.input += from.input; into.output += from.output; into.reasoning += from.reasoning;
  into.cacheRead += from.cacheRead; into.cacheWrite += from.cacheWrite; into.cost += from.cost;
}

/** Share of prompt tokens served from cache. Undefined when nothing was sent. */
export function cacheHit(value: Tally): number | undefined {
  const prompt = value.input + value.cacheRead + value.cacheWrite;
  return prompt > 0 ? value.cacheRead / prompt : undefined;
}

/** End-to-end output rate, including time to first token. */
export function tokensPerSecond(value: Pick<Totals, "timedOutput" | "durationMs">): number | undefined {
  return value.durationMs > 0 ? value.timedOutput / (value.durationMs / 1000) : undefined;
}

function textOf(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const block = content.find(part => part?.type === "text" && typeof part.text === "string");
  return block?.text;
}

function timeOf(value: unknown): number {
  const at = typeof value === "string" ? Date.parse(value) : num(value);
  return Number.isFinite(at) ? at : 0;
}

function apply(state: Parsed, entry: Record<string, unknown>): void {
  const detail = state.detail;
  const at = timeOf(entry.timestamp);
  if (at) {
    detail.updatedAt = Math.max(detail.updatedAt, at);
    if (!detail.startedAt) detail.startedAt = at;
  }
  switch (entry.type) {
    case "session":
      if (typeof entry.id === "string") detail.id = entry.id;
      if (typeof entry.cwd === "string") detail.cwd = entry.cwd;
      if (typeof entry.parentSession === "string") detail.parentSession = entry.parentSession;
      if (at) detail.startedAt = at;
      return;
    case "session_info":
      if (typeof entry.name === "string" && entry.name.trim()) state.name = entry.name.trim();
      return;
    case "usage":
    case "compaction":
    case "branch_summary": {
      if (!entry.usage) return;
      const usage = usageTally(entry.usage);
      add(detail.totals.extra, usage);
      detail.extra.push({ ...usage, kind: entry.type === "usage" ? String(entry.kind ?? "usage") : entry.type, at });
      return;
    }
    case "message":
      break;
    default:
      return;
  }
  const message = entry.message as Record<string, unknown> | undefined;
  if (!message) return;
  if (message.role === "user" && state.firstPrompt === undefined) {
    const text = textOf(message.content)?.replace(/\s+/gu, " ").trim();
    if (text) state.firstPrompt = text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS - 1)}…` : text;
    return;
  }
  if (message.role === "toolResult") {
    const call = typeof message.toolCallId === "string" ? state.pending.get(message.toolCallId) : undefined;
    if (!call) return;
    state.pending.delete(message.toolCallId as string);
    const stats = detail.tools.find(tool => tool.name === call.name);
    if (message.isError === true) {
      call.error = true;
      detail.totals.toolErrors++;
      if (stats) stats.errors++;
    }
    if (typeof message.durationMs === "number") {
      call.durationMs = message.durationMs;
      detail.totals.toolDurationMs += message.durationMs;
      if (stats) stats.durationMs += message.durationMs;
    }
    return;
  }
  if (message.role !== "assistant") return;
  const usage = usageTally(message.usage);
  const model = `${String(message.provider ?? "?")}/${String(message.model ?? "?")}`;
  const request: Request = { ...usage, at: num(message.timestamp) || at, model,
    stop: String(message.stopReason ?? ""), tools: [] };
  const t = detail.totals;
  t.requests++;
  add(t, usage);
  if (typeof message.durationMs === "number" && message.durationMs > 0) {
    request.durationMs = message.durationMs;
    t.durationMs += message.durationMs;
    t.timedOutput += usage.output;
  }
  if (request.stop === "error") t.requestErrors++;
  if (request.stop === "aborted") t.aborted++;
  if (!detail.models.includes(model)) detail.models.push(model);
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block?.type !== "toolCall" || typeof block.name !== "string") continue;
      const call: ToolCall = { name: block.name };
      request.tools.push(call);
      if (typeof block.id === "string") state.pending.set(block.id, call);
      t.toolCalls++;
      const stats = detail.tools.find(tool => tool.name === block.name);
      if (stats) stats.calls++;
      else detail.tools.push({ name: block.name, calls: 1, errors: 0, durationMs: 0 });
    }
  }
  detail.requests.push(request);
}

function fresh(file: string, version: string): Parsed {
  return { version, offset: 0, rest: Buffer.alloc(0), pending: new Map(), detail: {
    id: basename(file, ".jsonl"), file, cwd: "", project: "", title: "", startedAt: 0, updatedAt: 0,
    models: [], totals: totals(), requests: [], tools: [], extra: [] } };
}

/** Parse only the bytes appended since the last read; a shrunk or replaced file starts over. */
async function refresh(previous: Parsed | undefined, file: string, size: number, version: string): Promise<Parsed> {
  if (previous?.version === version) return previous;
  const state = previous && size >= previous.offset ? previous : fresh(file, version);
  state.version = version;
  if (size > state.offset) {
    const handle = await open(file, "r");
    try {
      const chunk = Buffer.alloc(size - state.offset);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, state.offset);
      state.offset += bytesRead;
      let data = state.rest.length ? Buffer.concat([state.rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      let start = 0;
      for (let end = data.indexOf(NEWLINE); end !== -1; end = data.indexOf(NEWLINE, start)) {
        const line = data.toString("utf8", start, end);
        start = end + 1;
        if (!line.trim()) continue;
        try { apply(state, JSON.parse(line)); } catch { /* a malformed line is skipped, not fatal */ }
      }
      data = data.subarray(start);
      // Keep a copy: the remainder must not pin the whole chunk in memory.
      state.rest = Buffer.from(data);
    } finally {
      await handle.close();
    }
  }
  const detail = state.detail;
  detail.project = detail.cwd ? basename(detail.cwd) : "";
  detail.title = state.name ?? state.firstPrompt ?? "(no prompt yet)";
  return state;
}

/** Pi's session locations: its default tree plus a configured custom directory. */
export async function sessionRoots(agentDir: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const expand = (path: string) => resolve(path.replace(/^~(?=$|[/\\])/u, homedir()));
  const roots = [join(agentDir, "sessions")];
  if (env.PI_CODING_AGENT_SESSION_DIR) roots.push(expand(env.PI_CODING_AGENT_SESSION_DIR));
  try {
    const settings = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")) as { sessionDir?: unknown };
    if (typeof settings.sessionDir === "string" && settings.sessionDir) roots.push(expand(settings.sessionDir));
  } catch { /* no settings, or unreadable: the default tree still applies */ }
  return [...new Set(roots)];
}

export function defaultAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.PI_CODING_AGENT_DIR;
  return dir ? resolve(dir.replace(/^~(?=$|[/\\])/u, homedir())) : join(homedir(), ".pi", "agent");
}

async function jsonlFiles(root: string, depth: number, into: Set<string>): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries.map(async entry => {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl")) into.add(await realpath(path).catch(() => path));
    else if (entry.isDirectory() && depth > 0) await jsonlFiles(path, depth - 1, into);
  }));
}

/** Session files are read on demand and cached by size and modification time. */
export class SessionStore {
  private parsed = new Map<string, Parsed>();
  private scanned?: { at: number; files: Map<string, string> };

  constructor(private readonly roots: readonly string[]) {}

  /** Paths and versions; cheap enough to call on every poll. */
  async scan(): Promise<Map<string, string>> {
    if (this.scanned && Date.now() - this.scanned.at < SCAN_TTL_MS) return this.scanned.files;
    const found = new Set<string>();
    await Promise.all(this.roots.map(root => jsonlFiles(root, 1, found)));
    const files = new Map<string, string>();
    await Promise.all([...found].map(async file => {
      const info = await stat(file).catch(() => undefined);
      if (info?.isFile()) files.set(file, `${info.size}:${info.mtimeMs}`);
    }));
    for (const file of this.parsed.keys()) if (!files.has(file)) this.parsed.delete(file);
    this.scanned = { at: Date.now(), files };
    return files;
  }

  private async load(file: string, version: string): Promise<SessionDetail> {
    const size = Number(version.split(":")[0]);
    const state = await refresh(this.parsed.get(file), file, size, version);
    this.parsed.set(file, state);
    return state.detail;
  }

  async all(): Promise<SessionDetail[]> {
    const files = await this.scan();
    const details = await Promise.all([...files].map(([file, version]) => this.load(file, version)));
    return details.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async summaries(): Promise<SessionSummary[]> {
    return (await this.all()).map(({ id, cwd, project, title, startedAt, updatedAt, models, totals }) =>
      ({ id, cwd, project, title, startedAt, updatedAt, models, totals }));
  }

  async session(id: string): Promise<SessionDetail | undefined> {
    return (await this.all()).find(detail => detail.id === id);
  }

  /** A version string for one session, or for all of them, for HTTP validators. */
  async version(id?: string): Promise<string> {
    const files = await this.scan();
    if (!id) return [...files].map(([file, version]) => `${file}=${version}`).sort().join("|");
    const detail = [...this.parsed.values()].find(state => state.detail.id === id);
    return detail ? `${detail.detail.file}=${files.get(detail.detail.file) ?? "gone"}` : "unknown";
  }
}

export interface OverviewRow extends Tally {
  key: string;
  sessions: number;
  requests: number;
  toolCalls: number;
  errors: number;
  durationMs: number;
  timedOutput: number;
}

export interface Overview {
  since: number;
  totals: OverviewRow;
  days: OverviewRow[];
  models: OverviewRow[];
  projects: OverviewRow[];
}

function row(key: string): OverviewRow {
  return { ...tally(), key, sessions: 0, requests: 0, toolCalls: 0, errors: 0, durationMs: 0, timedOutput: 0 };
}

function dayKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Requests since `since`, grouped by local day, model and project. Extra usage counts toward cost. */
export function overview(details: readonly SessionDetail[], since = 0): Overview {
  const total = row("all");
  const groups = { days: new Map<string, OverviewRow>(), models: new Map<string, OverviewRow>(), projects: new Map<string, OverviewRow>() };
  const pick = (map: Map<string, OverviewRow>, key: string) => {
    let found = map.get(key);
    if (!found) map.set(key, found = row(key));
    return found;
  };
  for (const detail of details) {
    const touched = new Set<OverviewRow>();
    for (const request of detail.requests) {
      if (request.at < since) continue;
      const rows = [total, pick(groups.days, dayKey(request.at)), pick(groups.models, request.model),
        pick(groups.projects, detail.cwd || "(unknown)")];
      for (const target of rows) {
        add(target, request);
        target.requests++;
        target.toolCalls += request.tools.length;
        target.errors += request.tools.filter(tool => tool.error).length + (request.stop === "error" ? 1 : 0);
        if (request.durationMs) { target.durationMs += request.durationMs; target.timedOutput += request.output; }
        touched.add(target);
      }
    }
    for (const extra of detail.extra) {
      if (extra.at < since) continue;
      for (const target of [total, pick(groups.days, dayKey(extra.at)), pick(groups.projects, detail.cwd || "(unknown)")]) {
        target.cost += extra.cost;
        touched.add(target);
      }
    }
    for (const target of touched) target.sessions++;
  }
  const sorted = (map: Map<string, OverviewRow>) => [...map.values()].sort((a, b) => b.cost - a.cost || b.requests - a.requests);
  return { since, totals: total, days: [...groups.days.values()].sort((a, b) => a.key.localeCompare(b.key)),
    models: sorted(groups.models), projects: sorted(groups.projects) };
}
