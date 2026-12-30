/** Unified diffs and patch envelopes, with preflight checks before writes. */
import { execFile } from "node:child_process";
import { copyFile, lstat, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createTwoFilesPatch } from "diff";
import { describe as describeUnplaced, describeGuesses, placeHunks, splice, type PlacementHunk } from "./patch/placement.ts";
import { syntaxWarning } from "./syntax/regression.ts";
import { inside, resolveInside, workspaceRelative } from "./workspace-path.ts";

interface PatchResult { text: string; failed?: boolean;
  /** Git found no place for the diff as written. */
  rejected?: boolean }

/** Git needs line counts in every `@@`. */
const uncounted = (diff: string) => /^@@(?! -\d|@)/mu.test(diff);

/**
 * Whether Git would move a hunk that has no context below its change. It tries such a hunk only at
 * the end of the file, whatever the header says. A "\ No newline" line shows that it belongs there.
 */
async function strays(cwd: string, diff: string): Promise<boolean> {
  const hunks = diff.replace(/\r\n?/gu, "\n")
    .matchAll(/^@@ -\d\S* \+(\d\S*) @@.*\n((?:(?!--- .*\n\+\+\+ .*\n@@)(?:[-+ \\].*)?\n)*)/gmu);
  const open = [...hunks].some(([, after, body]) => after !== "0,0" && !/^\\/mu.test(body!)
    // `-- ` starts the signature under a mailed patch.
    && /^[-+](?!- $)/u.test(body!.replace(/\n+$/u, "").split("\n").at(-1)!));
  if (!open) return false;
  return new Promise(done => {
    execFile("git", ["apply", "--check", "--verbose"], { cwd, maxBuffer: 8 * 1024 * 1024 }, (error, _out, report) =>
      done(!/^Skipped patch /mu.test(report) && (!!error || /^Hunk #\d+ succeeded at /mu.test(report)))).stdin!.end(diff);
  });
}

/** A file header with no `--- ` line above it would be added to the file above as text. */
function refuseLoneHeader(diff: string): void {
  const lone = /(?<!^--- [^\n]*\n)^\+\+\+ b\/[^\r\n]*/mu.exec(diff);
  if (!lone) return;
  const line = diff.slice(0, lone.index).split("\n").length;
  throw new Error(`nothing was applied: line ${line} of the patch, ${JSON.stringify(lone[0].slice(0, 120))}, is a file header`
    + " with no --- line above it. Remove it, or add that line to start a new file.");
}

/** Rewrite a unified diff as an envelope, so that its hunks are placed by their text. */
function asEnvelope(diff: string): string | undefined {
  const unsupported = "patch can delete or rename a file, or change its mode, only when every hunk in the diff has"
    + " line counts and a line of context below its change";
  if (/^(?:(?:old|new|deleted file) mode|rename|copy) /mu.test(diff)) throw new Error(unsupported);
  const body = diff.replace(/\r\n?/gu, "\n").replace(/^(?:diff --git |index |new file mode |\\ ).*\n?/gmu, "")
    .replace(/^--- ([^\t\n]+).*\n\+\+\+ ([^\t\n]+).*\n(@@.*\n)/gmu, (_match, before: string, after: string, hunk: string) => {
      const from = before.trim().replace(/^a\//u, ""), to = after.trim().replace(/^b\//u, "");
      if (from === "/dev/null") return `*** Add File: ${to}\n`;
      if (from !== to) throw new Error(unsupported);
      return `*** Update File: ${to}\n${hunk}`;
    }).replace(/^[^]*?(?=^\*\*\* )/mu, "").replace(/\n+$/u, "");
  return body.startsWith("*** ") ? `*** Begin Patch\n${body}\n*** End Patch\n` : undefined;
}

/** Git reads diff paths as relative, so shorten absolute ones that point inside the workspace. */
function localHeaders(cwd: string, diff: string): string {
  const local = (path: string) => workspaceRelative(cwd, path);
  return diff.replace(/^--- (?:a\/)?(\/[^\t\r\n]+)(.*\r?\n)\+\+\+ (?:b\/)?(\/[^\t\r\n]+)(.*\r?\n)(?=@@)/gmu,
    (match, before: string, middle: string, after: string, end: string) => {
      const from = local(before), to = local(after);
      if (from === before && to === after) return match;
      return `--- ${from === before ? before : `a/${from}`}${middle}+++ ${to === after ? after : `b/${to}`}${end}`;
    });
}

/** Apply unified diffs directly; envelopes are validated and converted first. */
export async function applyPatch(cwd: string, input: string, check = false): Promise<PatchResult> {
  if (!input.trim()) throw new Error("patch reads a unified diff on stdin");
  refuseLoneHeader(input);
  let envelope = envelopeFiles(input);
  // Without an opening line, a closing one is a leftover.
  const cleaned = envelope ? input : localHeaders(cwd, input.replace(/^\*\*\* End Patch[ \t\r]*\n?/gmu, ""));
  const diff = cleaned.endsWith("\n") ? cleaned : `${cleaned}\n`;
  if (!envelope && (uncounted(diff) || await strays(cwd, diff))) envelope = envelopeFiles(asEnvelope(diff) ?? "");
  const place = (files: EnvelopeFile[]) =>
    applyEnvelope(cwd, files.map(file => ({ ...file, path: workspaceRelative(cwd, file.path) })), check);
  if (envelope) return place(envelope);
  const { rejected, ...result } = await gitApply(cwd, diff, check);
  if (!rejected) return result;
  // Counts Git cannot use may still leave hunks whose text has one place, or a clearer reason why not.
  let files: EnvelopeFile[] | undefined;
  try { files = envelopeFiles(asEnvelope(diff) ?? ""); } catch { /* Git's report stands. */ }
  return files ? place(files) : result;
}

async function gitApply(cwd: string, diff: string, check: boolean, env = process.env): Promise<PatchResult> {
  const directory = await mkdtemp(join(tmpdir(), "nekocli-patch-"));
  const scratch = join(directory, "input.diff");
  try {
    await writeFile(scratch, diff, "utf8");

    // Git writes its verbose report to stderr.
    const git = (args: string[], extraEnv: NodeJS.ProcessEnv = {}) => new Promise<{ ok: boolean; text: string }>(done => {
      execFile("git", args, { cwd, env: { ...env, ...extraEnv }, maxBuffer: 8 * 1024 * 1024 },
        (error, out, err) => done({ ok: !error, text: (out + err).trim() || error?.message || "" }));
    });
    const apply = (extra: string[], extraEnv?: NodeJS.ProcessEnv) =>
      git(["apply", "--verbose", ...extra, scratch], extraEnv);

    const first = await apply(["--check"]);
    // From a subdirectory, Git skips repository paths outside it and still exits zero.
    const skipped = [...first.text.matchAll(/^Skipped patch '(.+)'\.$/gmu)].map(match => match[1]!);
    if (skipped.length) {
      return { text: `Nothing was applied. Outside the current directory: ${skipped.join(", ")}.`
        + " Run patch from the repository root.", failed: true };
    }
    if (first.ok) {
      if (check) return { text: `Would apply:\n${changed(first.text)}` };
      const applied = await apply([]);
      return applied.ok ? { text: changed(applied.text) } : { text: applied.text, failed: true };
    }
    // Preflight --3way: Git may report conflicts even when --check exits zero.
    // Keep --recount last; relaxed hunk boundaries can misread multi-file diffs.
    const merge = await apply(["--3way", "--check"]);
    if (merge.ok && !/\bwith conflicts\b/iu.test(merge.text)) {
      if (check) return { text: `Would apply:\n${changed(merge.text)}\n(with a three-way merge; context has moved)` };
      // --3way also stages its result; a scratch index keeps the user's staging area as it was.
      const index = join(directory, "index");
      await copyFile(resolve(cwd, (await git(["rev-parse", "--git-path", "index"])).text), index);
      const merged = await apply(["--3way"], { GIT_INDEX_FILE: index });
      if (merged.ok) return { text: `${changed(merged.text)}\n(applied with a three-way merge; context had moved)` };
    }
    const recounted = await apply(check ? ["--recount", "--check"] : ["--recount"]);
    if (recounted.ok && check) return { text: `Would apply:\n${changed(recounted.text)}\n(after recounting the hunk headers)` };
    if (recounted.ok) return { text: `${changed(recounted.text)}\n(applied after recounting the hunk headers)` };
    // The initial error retains the failed context; retries often report only index/count issues.
    return { text: first.text, failed: true, rejected: true };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

interface EnvelopeFile { path: string; action: "update" | "add" | "delete";
  hunks: PlacementHunk[] }

interface FileChange { before: string; after: string }

/** Parse envelope hunks; return undefined for ordinary unified diffs. */
export function envelopeFiles(text: string): EnvelopeFile[] | undefined {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  // A leading space makes it a context line of a diff that edits such text.
  const marks = (line: string, text: string) => line.trimEnd() === text;
  if (!lines.some(line => marks(line, "*** Begin Patch"))) return undefined;
  const files: EnvelopeFile[] = [];
  let file: EnvelopeFile | undefined, old: string[] | undefined, fresh: string[] | undefined;
  let anchor: number | undefined, started = false, ended = false;
  const invalid = (line: string, number: number): never => {
    throw new Error(`invalid patch envelope at line ${number}: ${JSON.stringify(line.slice(0, 120))}`);
  };
  const closeHunk = () => {
    if (file && old !== undefined && fresh !== undefined && (old.length || fresh.length)) {
      file.hunks.push({ oldText: old.join("\n"), ...(fresh.length ? { newText: fresh.join("\n") } : {}),
        ...(anchor === undefined ? {} : { atLine: anchor }) });
    }
    old = undefined; fresh = undefined; anchor = undefined;
  };
  for (const [index, line] of lines.entries()) {
    if (!started) {
      if (!line) continue;
      if (!marks(line, "*** Begin Patch")) return invalid(line, index + 1);
      started = true;
      continue;
    }
    if (ended) {
      if (marks(line, "*** Begin Patch")) {
        file = undefined;
        ended = false;
        continue;
      }
      if (line) return invalid(line, index + 1);
      continue;
    }
    if (marks(line, "*** End Patch")) {
      closeHunk();
      ended = true;
      continue;
    }
    const header = /^\*\*\* (Update|Add|Delete) File: (.+?)\s*$/u.exec(line);
    if (header) {
      closeHunk();
      file = { path: header[2]!, action: header[1]!.toLowerCase() as EnvelopeFile["action"], hunks: [] };
      files.push(file);
      // An added file has no hunk marker of its own; its `+` lines follow.
      if (file.action !== "update") { old = []; fresh = []; }
      continue;
    }
    if (!file || line.startsWith("***")) return invalid(line, index + 1);
    if (line.startsWith("@@")) {
      if (file.action !== "update") return invalid(line, index + 1);
      closeHunk();
      // `@@ 246`, and the `-246` of a real unified header, both say where the
      // hunk starts. Anything else after `@@` is a function name, as git
      // writes it, and carries no line number.
      const stated = /^@@\s*-?(\d+)/u.exec(line);
      anchor = stated ? Number(stated[1]) : undefined;
      old = []; fresh = []; continue;
    }
    if (old === undefined || fresh === undefined || file.action === "delete") return invalid(line, index + 1);
    if (line.startsWith("-")) {
      if (file.action === "add") return invalid(line, index + 1);
      old.push(line.slice(1));
    }
    else if (line.startsWith("+")) fresh.push(line.slice(1));
    else if ((!line || line.startsWith(" ")) && file.action === "update") {
      old.push(line.slice(1)); fresh.push(line.slice(1));
    } else return invalid(line, index + 1);
  }
  if (!ended || !files.length || files.some(file => file.action === "add" && !file.hunks.length)) {
    throw new Error("invalid patch envelope: expected file changes and *** End Patch");
  }
  return files;
}

/** Resolve every hunk before constructing the combined Git patch. */
async function checkEnvelope(cwd: string, files: EnvelopeFile[]):
Promise<{ notes: string[]; failures: string[]; writes: Map<string, FileChange> }> {
  const notes: string[] = [], failures: string[] = [];
  const writes = new Map<string, FileChange>();
  const root = await realpath(resolve(cwd));
  const seen = new Set<string>();
  for (const file of files) {
    const target = resolve(root, file.path);
    if (isAbsolute(file.path) || !inside(root, target)) {
      failures.push(`${file.path}: path must stay inside the workspace`); continue;
    }
    if (seen.has(target)) { failures.push(`${file.path}: file appears more than once`); continue; }
    seen.add(target);
    if (file.action === "add") {
      if (await lstat(target).catch(() => undefined)) {
        failures.push(`${file.path}: file already exists`); continue;
      }
      let parent = dirname(target);
      while (!(await lstat(parent).catch(() => undefined))) parent = dirname(parent);
      const realParent = await realpath(parent);
      if (!inside(root, realParent)) {
        failures.push(`${file.path}: path must stay inside the workspace`); continue;
      }
      const contents = file.hunks.map(hunk => hunk.newText).join("\n");
      writes.set(file.path, { before: "", after: contents.endsWith("\n") ? contents : `${contents}\n` });
      notes.push(`add ${file.path}`);
      continue;
    }
    const existing = await resolveInside(root, file.path);
    if (!existing || !(await stat(existing.absolute).catch(() => undefined))?.isFile()) {
      failures.push(`${file.path}: no regular file inside the workspace`); continue;
    }
    const source = await readFile(existing.absolute, "utf8");
    if (file.action === "delete") {
      writes.set(file.path, { before: source, after: "" });
      notes.push(`delete ${file.path}`);
      continue;
    }
    if (!file.hunks.length) { failures.push(`${file.path} has no hunks`); continue; }
    const { placed, unplaced } = placeHunks(source, file.hunks);
    if (!placed) { failures.push(...describeUnplaced(file.path, unplaced)); continue; }
    const lines = placed.map(one => one.line);
    writes.set(file.path, { before: source, after: splice(source, placed) });
    notes.push(`${file.path}: ${placed.length} hunk(s) placed at line ${lines.join(", ")}`, ...describeGuesses(placed));
  }
  return { notes, failures, writes };
}

async function applyEnvelope(cwd: string, files: EnvelopeFile[], check = false): Promise<PatchResult> {
  const { notes, failures, writes } = await checkEnvelope(cwd, files);
  if (failures.length) {
    const count = failures.length === 1 ? "1 hunk" : `${failures.length} hunks`;
    return { text: `Nothing was applied. ${count} could not be placed:\n${failures.join("\n")}`, failed: true };
  }
  if (files.every(file => file.action === "update" && writes.get(file.path)!.before === writes.get(file.path)!.after)) {
    return { text: "Nothing was applied. The new text is what the file already has.", failed: true };
  }
  // Git checks every generated file patch before writing any of them. The
  // same check covers both --check and apply, including adds and deletes.
  const diff = files.map(file => {
    const planned = writes.get(file.path)!;
    // A content-only diff has no hunks for an empty file. Git needs an explicit
    // deletion header so this still participates in its atomic apply/check.
    if (file.action === "delete" && !planned.before) {
      return `diff --git ${JSON.stringify(`a/${file.path}`)} ${JSON.stringify(`b/${file.path}`)}\ndeleted file mode 100644\n`;
    }
    return createTwoFilesPatch(file.action === "add" ? "/dev/null" : `a/${file.path}`,
      file.action === "delete" ? "/dev/null" : `b/${file.path}`, planned.before, planned.after);
  }).join("");
  // Envelope paths are relative to cwd; stop Git from resolving them against a parent repository.
  const applied = await gitApply(cwd, diff, check,
    { ...process.env, GIT_CEILING_DIRECTORIES: dirname(await realpath(cwd)) });
  if (applied.failed) return applied;
  const warnings: string[] = [];
  if (!check) {
    for (const file of files.slice(0, 8)) {
      if (file.action === "delete") continue;
      const target = await resolveInside(cwd, file.path).catch(() => undefined);
      if (!target) continue;
      const after = await readFile(target.absolute, "utf8").catch(() => undefined);
      if (after === undefined) continue;
      const warning = await syntaxWarning(file.path, writes.get(file.path)!.before, after);
      if (warning) warnings.push(warning);
    }
  }
  return { text: `${check ? "Would apply" : `Patched ${files.length} file(s)`}:\n${notes.join("\n")}`
    + (warnings.length ? `\nSyntax check: ${warnings.join("\n")}` : "") };
}

/** `git apply --verbose` narrates every step; only the files it touched matter. */
function changed(out: string): string {
  // A three-way merge names each file twice, once as `to 'path'`.
  const applied = [...new Set([...out.matchAll(/^Applied patch (?:to ')?(.+?)'? cleanly\.$/gmu)].map(match => match[1]!))];
  if (applied.length) return `Patched ${applied.length} file(s):\n${applied.join("\n")}`;
  // `--check` applies nothing, so it narrates only what it inspected.
  const checked = [...out.matchAll(/^Checking patch (.+?)\.\.\.$/gmu)].map(match => match[1]!);
  if (checked.length) return `${checked.length} file(s):\n${checked.join("\n")}`;
  return out.trim() || "Patched.";
}
