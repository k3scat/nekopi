/** Source operations exposed through one shell command. */
import { constants } from "node:fs";
import { access, writeFile, mkdir, readFile, realpath, stat, lstat, open } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { COMMANDS, COMMAND_NAMES, usage, type Command } from "./tools/commands.ts";
import { applyPatch } from "./tools/patch.ts";
import { applyBlocks, BLOCK_FORMAT, hasBlocks } from "./tools/edit/blocks.ts";
import { findFiles } from "./tools/find/core.ts";
import { describeBodies } from "./tools/search/bodies.ts";
import { search, SEARCH_PATH_LIMIT } from "./tools/search/core.ts";
import { declarationsOf, describeDeclarations } from "./tools/read/declarations.ts";
import { alreadyPrinted, cliMaxBytes, cliRangeLimits, linesIn, shellQuote } from "./tools/read/cli-budget.ts";
import { cliText as cliReadText, readSmallText, readTextSelection } from "./tools/read/cli-text.ts";
import { UNBOUNDED_LINES } from "./tools/read/structure.ts";
import { imageText } from "./tools/bash/image-bridge.ts";
import { inside, resolveInside, workspaceRelative } from "./tools/workspace-path.ts";

export { envelopeFiles } from "./tools/patch.ts";

const TIMEOUT_MS = 120_000;

const USAGE = usage();
/** Less room than this shows too little to be worth cutting a result for. */
const MIN_ROOM = 4_000;
const MAX_RESULTS = 1000;

interface Result { text: string; failed?: boolean }

/** Split `--flag=value`, `-C3` and `-in` into the separate tokens the parser reads. */
function expand(argument: string, definition: Command): string[] {
  if (definition.flags?.includes(argument)) return [argument];
  const takesValue = (flag: string) => definition.valueFlags?.includes(flag);
  const [, long, value] = /^(--[^=]+)=(.*)$/su.exec(argument) ?? [];
  if (long && takesValue(long)) return [long, value!];
  const short = argument.slice(0, 2);
  if (argument.startsWith("--") || argument.length < 3 || !definition.flags?.includes(short)) return [argument];
  return [short, takesValue(short) ? argument.slice(2) : `-${argument.slice(2)}`];
}

/** Parse once, preserving option values and everything after the end marker. */
function flags(argv: string[], command: string) {
  const definition = COMMANDS.find(one => one.name === command);
  const options: Array<{ flag: string; value?: string }> = [];

  if (definition) {
    let kept = 0;
    for (let index = 0; index < argv.length; index++) {
      let argument = argv[index]!;
      if (argument === "--") {
        while (++index < argv.length) argv[kept++] = argv[index]!;
        break;
      }
      if (argument === "-" || !argument.startsWith("-")) { argv[kept++] = argument; continue; }
      const parts = expand(argument, definition);
      if (parts.length > 1) { argv.splice(index, 1, ...parts); argument = parts[0]!; }
      if (!definition.flags?.includes(argument)) {
        const hint = command === "grep" ? "Use -e PATTERN or -- for a pattern that starts with \"-\"."
          : "Use -- before paths or text that start with \"-\".";
        throw new Error(`${command}: ${command === "grep" ? "unknown option" : "unexpected argument"} ${JSON.stringify(argument)}. ${hint}`);
      }
      if (definition.valueFlags?.includes(argument)) {
        const value = argv[++index];
        if (value === undefined) throw new Error(`${argument} needs a value`);
        options.push({ flag: argument, value });
      } else options.push({ flag: argument });
    }
    argv.length = kept;
  }
  const values = (name: string, short?: string): string[] => options
    .filter(option => option.flag === `--${name}` || option.flag === short).map(option => option.value!);
  const value = (name: string): string | undefined => {
    const found = values(name);
    if (found.length > 1) throw new Error(`--${name} takes one value`);
    return found[0];
  };
  const present = (...names: string[]): boolean => names.some(name =>
    options.some(option => option.flag === (name.length === 1 ? `-${name}` : `--${name}`)));
  const count = (name: string): number | undefined => {
    const text = value(name);
    if (text === undefined) return undefined;
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`--${name} takes a whole number`);
    return parsed;
  };
  return { value, values, present, count };
}

function positionals(command: string, argv: string[], maximum: number): void {
  const unexpected = argv[maximum];
  if (unexpected !== undefined) throw new Error(`${command}: unexpected argument ${JSON.stringify(unexpected)}`);
}

/** Inclusive line spans, as `12-40` or `12-40,80-95`. */
function spans(text: string): Array<{ start: number; end: number }> {
  return text.split(",").map(part => {
    const match = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/u.exec(part);
    const start = Number(match?.[1]), end = match?.[2] === undefined ? start : Number(match[2]);
    if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      throw new Error(`--lines takes inclusive spans such as 12-40 or 12-40,80-95, not ${JSON.stringify(part)}`);
    }
    return { start, end };
  });
}

function textOf(result: { content?: Array<{ type: string; text?: string }> }): string {
  return (result.content ?? []).flatMap(block => block.type === "text" && block.text ? [block.text] : []).join("\n");
}

/** Whatever was piped in, read the same way under Bun and node. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

/** Preserve valid search roots while describing missing ones. */
async function searchRoots(cwd: string, paths: readonly string[]): Promise<{ existing: string[]; missing?: string }> {
  const existing: string[] = [], absent: string[] = [];
  for (const path of paths) {
    (await stat(resolve(cwd, path)).catch(() => undefined) ? existing : absent).push(path);
  }
  if (!absent.length) return { existing };
  const near = (await Promise.all(absent.slice(0, 4).map(path => nearestPaths(cwd, path)))).flat();
  const text = `no such path: ${absent.slice(0, 4).join(", ")}`
    + (absent.length > 4 ? `, and ${absent.length - 4} more` : "") + "."
    + (near.length ? ` Did you mean ${[...new Set(near)].slice(0, 4).join(", ")}?` : "");
  const encoded = Buffer.from(text);
  const missing = encoded.length > 900 ? `${encoded.subarray(0, 850).toString("utf8")}… (path list clipped)` : text;
  if (!existing.length) throw new Error(missing);
  return { existing, missing };
}

/** Invalid regexes are mostly code with a stray bracket, so take brackets literally and keep `|` and `.*`. */
function literalBrackets(pattern: string): string {
  return pattern.replace(/\\.|\[\[\]|\(\?|[()[\]{}]/gu, found => found.startsWith("\\") ? found
    : found === "[[]" ? "\\[" : found.replace(/./gu, "\\$&"));
}

/** How long a redirect on a failed call may take. */
const REDIRECT_MS = 10_000;

/** Suggest matching basenames after a path lookup fails. */
async function nearestPaths(cwd: string, path: string): Promise<string[]> {
  const name = path.split("/").filter(Boolean).pop();
  if (!name) return [];
  try {
    const found = textOf(await findFiles(cwd, { pattern: name, limit: 4 }, {}, AbortSignal.timeout(REDIRECT_MS)));
    return found.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("No "));
  } catch { return []; }
}

async function withNearestPaths(cwd: string, path: string, message: string): Promise<string> {
  const near = await nearestPaths(cwd, path);
  return near.length ? `${message}\nFiles with that name: ${near.join(", ")}` : message;
}

/** Refuse a file with no text to show, judged as Git does by a NUL among its first bytes. */
async function refuseBinary(cwd: string, path: string): Promise<void> {
  const target = resolve(cwd, path);
  if (!(await stat(target).catch(() => undefined))?.isFile()) return;
  const file = await open(target);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(8000), 0, 8000, 0);
    const head = buffer.subarray(0, bytesRead);
    if (head.toString("latin1", 0, 5) === "%PDF-") {
      throw new Error(`${path} is a PDF, which read cannot show. Extract its text with: pdftotext -layout ${shellQuote(path)} -`
        + "\nIf that is not installed, ask the user before installing it.");
    }
    if (head.includes(0)) throw new Error(`${path} is a binary file, with no text to show`);
  } finally { await file.close(); }
}

export async function runNekocli(argv: string[], cwd = process.cwd(),
  stdin: () => Promise<string> = readStdin): Promise<Result> {
  const named = argv[0];
  const prefixed = (text: string) => {
    if (!named || !COMMAND_NAMES.includes(named) || text.startsWith(`${named}: `) || text.startsWith(`${named} `)) return text;
    // Partial hits come before the reason, and a prefix there would read as part of a path.
    const reason = Math.max(0, text.search(/^(?:Incomplete|Search error): /mu));
    return `${text.slice(0, reason)}${named}: ${text.slice(reason)}`;
  };
  try {
    const result = await dispatch(argv, cwd, stdin);
    // Returned failures need the same command prefix as thrown errors.
    return result.failed ? { ...result, text: prefixed(result.text) } : result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const renamed = prefixed(message);
    if (renamed === message) throw error;
    throw new Error(renamed, { cause: error });
  }
}

/** Read whole files under one output cap. A file that does not fit beside the others is named. */
async function readFiles(cwd: string, paths: string[], options: string[]): Promise<Result> {
  const shown: string[] = [], left: string[] = [], missed: string[] = [];
  let room = cliMaxBytes() - Buffer.byteLength(paths.map(shellQuote).join(" ")) - 100;
  for (const path of paths) {
    let text: string;
    try { text = (await dispatch(["read", ...options, "--", path], cwd, async () => "")).text.trimEnd(); }
    catch (error) { missed.push(error instanceof Error ? error.message : String(error)); continue; }
    if (text.startsWith("data:image/")) { missed.push(`${path} is an image; read it alone`); continue; }
    const bytes = Buffer.byteLength(text) + 2;
    if (shown.length && bytes > room) { left.push(shellQuote(path)); continue; }
    shown.push(text);
    room -= bytes;
  }
  if (left.length) shown.push(`[Output limit: ${left.length} file(s) not shown. Run nek read ${[...options, ...left].join(" ")}]`);
  if (missed.length) shown.push(`Incomplete: ${missed.join("\n")}`);
  return { text: shown.join("\n\n"), ...(missed.length ? { failed: true } : {}) };
}

async function dispatch(argv: string[], cwd: string,
  stdin: () => Promise<string>): Promise<Result> {
  const rest = [...argv];
  const command = rest.shift();
  const asksHelp = (argument?: string) => argument === "--help" || argument === "-h";
  if (!command || command === "help" || asksHelp(command) || asksHelp(rest[0])) return { text: USAGE };
  const { value, values, present, count } = flags(rest, command);
  if (["grep", "find", "read"].includes(command) && cliMaxBytes() < MIN_ROOM) {
    return { text: `[Output limit: this Bash call is full, so nek ${argv.join(" ").slice(0, 300)} did not run. Give it its own call.]` };
  }
  // Both searches return 100 results unless told otherwise.
  const results = () => Math.min(count("limit") ?? 100, MAX_RESULTS);
  const stopped = () => (count("limit") ?? 0) > MAX_RESULTS ? `\n--limit stops at ${MAX_RESULTS}.` : "";

  if (command === "grep") {
    const globs = values("glob", "-g"), limit = results();
    // ripgrep habits: -n is already the output format, and -A/-B/-C widen to symmetric context.
    const around = ["-C", "-A", "-B"].flatMap(short => values("", short)).map(text => {
      const lines = Number(text);
      if (!Number.isSafeInteger(lines) || lines < 0) throw new Error("grep: -A, -B and -C take a whole number");
      return lines;
    });
    const asked = around.length ? Math.max(count("context") ?? 0, ...around) : count("context");
    const context = asked === undefined ? undefined : Math.min(asked, 20);
    const files = present("files", "l"), ignoreCase = present("i", "ignore-case");
    const fixed = present("F", "fixed"), word = present("w"), bodies = present("bodies");
    if (bodies && files) throw new Error("--bodies and --files show results differently; use one of them");
    const patterns = values("regexp", "-e");
    if (patterns.length > 1) throw new Error("grep takes one pattern; combine alternatives as 'a|b'");
    const [pattern, ...paths] = patterns.length ? [patterns[0]!, ...rest] : rest;
    if (!pattern) throw new Error("grep needs a pattern. nek --help");
    if (paths.length > SEARCH_PATH_LIMIT) {
      throw new Error(`too many paths (${paths.length}; maximum ${SEARCH_PATH_LIMIT}). Search a parent directory with --glob, or split the call.`);
    }
    if (Buffer.byteLength(JSON.stringify({ pattern, paths, globs })) > 64 * 1024) {
      throw new Error("search input exceeds 64 KiB. Narrow the paths or pattern.");
    }
    const { existing, missing } = await searchRoots(cwd, paths);
    const scan = (regex: string) => search(cwd, {
      pattern: regex,
      ...(existing.length ? { path: existing.length === 1 ? existing[0] : existing } : {}),
      ...(globs.length ? { glob: globs.length === 1 ? globs[0]! : globs } : {}),
      ...(context === undefined ? {} : { context }),
      limit,
      ...(files ? { outputMode: "files" as const } : {}), ...(ignoreCase ? { ignoreCase: true } : {}),
      ...(fixed ? { literal: true } : {}), ...(word ? { wordRegexp: true } : {}),
    }, { maxOutputBytes: cliMaxBytes() }, AbortSignal.timeout(TIMEOUT_MS));
    let result = await scan(pattern), note = "";
    const invalid = !fixed && result.isError && result.details.errors.some(error => error.includes("regex parse error"));
    const repaired = invalid ? literalBrackets(pattern) : pattern;
    if (repaired !== pattern) {
      const retried = await scan(repaired);
      if (!retried.isError) {
        result = retried;
        note = `Invalid regex, so brackets were taken literally: ${repaired.slice(0, 200)}\n`;
      }
    }
    const { details } = result;
    const found = bodies && "rows" in details && details.rows.length ? await describeBodies(cwd, details, cliMaxBytes()) : textOf(result);
    let text = note + found.replace(
      /(^Incomplete: [^\n]*), or use outputMode: files\.$/mu,
      "$1, or use --files.");
    if (invalid && !note) text += "\nUse -F or --fixed for literal text; otherwise escape regex punctuation.";
    if (!fixed && pattern.includes("\\|") && /^No match/mu.test(text)) {
      text += "\n\\| matches a literal pipe here. For alternatives, use a|b.";
    }
    text += stopped();
    if (asked !== context) text += "\n--context stops at 20 lines. Use read --lines for more.";
    if (missing) {
      text = text.replace(/^No matches found\.$/mu, "No matches found in existing paths.");
      text += `\nIncomplete: ${missing}`;
    }
    // A search that could not run must stop a chained command.
    return result.isError || missing ? { text, failed: true } : { text };
  }

  if (command === "find") {
    const limit = results();
    const [pattern, ...paths] = rest;
    if (!pattern) throw new Error("find needs a glob. nek --help");
    const { existing, missing } = await searchRoots(cwd, paths);
    for (const path of existing) {
      // An unquoted glob arrives as file names, and its first match would be read as the pattern.
      if ((await stat(resolve(cwd, path))).isFile()) {
        throw new Error(`${path} is a file. find takes a quoted glob, then directories: nek find '*.ts' src`);
      }
    }
    const result = await findFiles(cwd,
      { pattern, ...(existing.length ? { path: existing } : {}), limit },
      { maxOutputBytes: cliMaxBytes() }, AbortSignal.timeout(TIMEOUT_MS));
    const text = textOf(result) + stopped() + (missing ? `\nIncomplete: ${missing}` : "");
    return result.isError || missing ? { text, failed: true } : { text };
  }

  if (command === "read") {
    const lines = value("lines"), symbol = value("symbol"), limit = count("limit"), numbered = present("n");
    const shown = (text: string) => ({ text: numbered ? text : text.replace(/^\d+: /gmu, "") });
    if (rest.length > 1) {
      if (lines !== undefined || symbol !== undefined) throw new Error("--lines and --symbol take one file");
      return readFiles(cwd, rest, [...(limit === undefined ? [] : ["--limit", String(limit)]), ...(numbered ? ["-n"] : [])]);
    }
    const path = rest[0] && workspaceRelative(cwd, rest[0]);
    if (lines !== undefined && symbol !== undefined) {
      throw new Error("--lines and --symbol select source differently; use one of them");
    }
    if (!path && symbol !== undefined) {
      const found = await declarationsOf(cwd, symbol, AbortSignal.timeout(TIMEOUT_MS));
      if (found.declared.length !== 1 || found.incomplete) return { text: describeDeclarations(symbol, found),
        ...(found.failed ? { failed: true } : {}) };
      const only = found.declared[0]!;
      const prefix = `${describeDeclarations(symbol, found)}\n\n`;
      const input = { path: only.path, symbol };
      const result = await readTextSelection(cwd, input, prefix)
        ?? await (await import("./tools/read.ts")).readSelection(cwd, {}, cliRangeLimits(only.path, prefix))(
          input, AbortSignal.timeout(TIMEOUT_MS), { cwd });
      return shown(await cliReadText(result, only.path, prefix));
    }
    if (!path) throw new Error("read needs a file, or --symbol with a name. nek --help");
    try {
      if (symbol !== undefined && !await stat(resolve(cwd, path)).catch(() => undefined)) {
        throw new Error(`ENOENT: no such file: ${path}`);
      }
      if (lines !== undefined || symbol !== undefined) {
        const input = { path,
          ...(symbol === undefined ? {} : { symbol }), ...(lines === undefined ? {} : { ranges: spans(lines) }),
        };
        let result = await readTextSelection(cwd, input);
        if (!result) {
          const { readSelection } = await import("./tools/read.ts");
          result = await readSelection(cwd, {}, cliRangeLimits(path))(input, AbortSignal.timeout(TIMEOUT_MS), { cwd });
          await refuseBinary(cwd, path);
        }
        return shown(await cliReadText(result, path));
      }
      if (limit === undefined) {
        const small = await readSmallText(cwd, path);
        if (small) return shown(await cliReadText(small, path));
      }
      const { createReadBufferTool, readSelection } = await import("./tools/read.ts");
      const whole = (most?: number) => createReadBufferTool(cwd).execute("nekocli",
        { path, lineNumbers: true, ...(most === undefined ? {} : { limit: most }) } as never,
        AbortSignal.timeout(TIMEOUT_MS), () => {}, { cwd } as never);
      let result: Pick<Awaited<ReturnType<typeof whole>>, "content" | "details"> = await whole(limit);
      const image = result.content.find(block => block.type === "image");
      if (image && alreadyPrinted()) throw new Error(`${path} is an image, which needs a Bash call that prints nothing else`);
      if (image) return { text: await imageText(path, await cliReadText(result, path), image) };
      await refuseBinary(cwd, path);
      const { truncation } = result.details ?? {};
      if (truncation?.firstLineExceedsLimit) {
        // Pi returns no part of such a line; a range shows how it starts.
        const end = Math.min(limit || UNBOUNDED_LINES, truncation.totalLines);
        result = await readSelection(cwd, {}, cliRangeLimits(path))(
          { path, ranges: [{ start: 1, end }] }, AbortSignal.timeout(TIMEOUT_MS), { cwd });
      } else if (limit === undefined && (result.details?.numberedRead?.sourceLinesReturned ?? 0) > UNBOUNDED_LINES) {
        // Text without a grammar has no map, but its length was just as unknown.
        result = await whole(UNBOUNDED_LINES);
      }
      return shown(await cliReadText(result, path));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const miss = /No symbol "([^"]+)" in /u.exec(message);
      // A same-file suggestion does not rule out an exact declaration in
      // another file. Keep that suggestion only when a complete search finds
      // no exact declaration; a limited or failed search must say so.
      if (miss) {
        const found = await declarationsOf(cwd, miss[1]!, AbortSignal.timeout(REDIRECT_MS));
        if (found.declared.length) throw new Error(describeDeclarations(miss[1]!, found), { cause: error });
        if (found.incomplete || !message.includes("Did you mean")) {
          throw new Error(`${message}\n${describeDeclarations(miss[1]!, found)}`, { cause: error });
        }
      }
      if (!/ENOENT|no such file/u.test(message)) throw error;
      throw new Error(await withNearestPaths(cwd, path, message), { cause: error });
    }
  }

  if (command === "patch") {
    const check = present("check", "n", "dry-run");
    positionals(command, rest, 0);
    return applyPatch(cwd, await stdin(), check);
  }

  if (command === "edit") {
    positionals(command, rest, 1);
    const path = rest[0] && workspaceRelative(cwd, rest[0]);
    if (!path) throw new Error("edit needs a file, and SEARCH/REPLACE blocks on stdin. nek --help");
    const piped = await stdin();
    if (!piped.trim()) throw new Error(`edit reads blocks on stdin:\n${BLOCK_FORMAT}`);
    const file = await resolveInside(cwd, path);
    if (!file) {
      const target = resolve(cwd, path);
      if (!isAbsolute(path) && inside(resolve(cwd), target) && !await lstat(target).catch(() => undefined)) {
        throw new Error(await withNearestPaths(cwd, path, `ENOENT: no such file: ${path}`));
      }
      throw new Error("edit needs a path to a file inside the workspace");
    }
    if (hasBlocks(piped)) return applyBlocks(file, piped);
    let parsed: unknown;
    try { parsed = JSON.parse(piped); }
    catch (error) {
      throw new Error(`edit could not parse its stdin as JSON: ${(error as Error).message}.`
        + ` Use patch for a unified diff, or blocks, which need no escaping:\n${BLOCK_FORMAT}`, { cause: error });
    }
    const edits = Array.isArray(parsed) ? parsed : [parsed];
    if (!edits.length || !edits.every(one => typeof one?.oldText === "string" && typeof one?.newText === "string")) {
      throw new Error(`edit needs string oldText and newText in every JSON replacement, or blocks:\n${BLOCK_FORMAT}`);
    }
    const absolute = resolve(cwd, path);
    const { createEditRecoveryTool } = await import("./tools/edit.ts");
    const tool = createEditRecoveryTool(cwd, {
      access(actual) {
        // Native edit expands ~ and, before Pi 1.11, @ and Unicode spaces. Never validate one path
        // and then let that expansion mutate a different file.
        if (actual !== absolute) throw new Error("edit needs a literal path inside the workspace");
        return access(actual, constants.R_OK | constants.W_OK);
      },
      readFile: path => readFile(path),
      writeFile: (path, text) => writeFile(path, text, "utf8"),
    });
    return { text: textOf(await tool.execute("nekocli", { path, edits } as never,
      AbortSignal.timeout(TIMEOUT_MS), () => {}, { cwd } as never)) };
  }

  if (command === "write") {
    positionals(command, rest, 1);
    const path = rest[0] && workspaceRelative(cwd, rest[0]);
    if (!path) throw new Error("write needs a file, and its contents on stdin. nek --help");
    // `resolveInside` resolves symlinks, which a file being created does not
    // have yet, so the containment check is on the resolved parent instead.
    const root = await realpath(resolve(cwd));
    const target = resolve(root, path);
    if (isAbsolute(path) || !inside(root, target)) {
      throw new Error("write needs a path inside the workspace");
    }
    const contents = await stdin();
    // A producer that failed upstream pipes nothing; do not let it erase the file.
    const current = await stat(target).catch(() => undefined);
    if (!contents && current?.isFile() && current.size) {
      throw new Error(`write got empty stdin, so ${path} was left unchanged. To empty it on purpose: : > ${path}`);
    }
    let existing = dirname(target);
    while (!(await lstat(existing).catch(() => undefined))) existing = dirname(existing);
    if (!inside(root, await realpath(existing))) {
      throw new Error("write needs a path inside the workspace");
    }
    await mkdir(dirname(target), { recursive: true });
    const parent = await realpath(dirname(target));
    if (!inside(root, parent)) throw new Error("write needs a path inside the workspace");
    const before = current?.isFile() ? await readFile(target, "utf8") : undefined;
    // O_NOFOLLOW also covers a symlink substituted after the parent check.
    const handle = await open(target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o644);
    try { await handle.writeFile(contents, "utf8"); }
    finally { await handle.close(); }
    const count = linesIn(contents), size = `${count} line${count === 1 ? "" : "s"}`;
    return { text: before === undefined ? `Created ${relative(root, target)} (${size})`
      : `Replaced ${relative(root, target)} (${size}, was ${linesIn(before)})` };
  }

  throw new Error(`unknown command ${JSON.stringify(command)}. Commands: ${COMMAND_NAMES.join(", ")}`);
}
