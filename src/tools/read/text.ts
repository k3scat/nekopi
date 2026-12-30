/** Read source for `nek read`: whole files, line ranges and declarations. */
import { isUtf8 } from "node:buffer";
import { readFile, stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { inside } from "../workspace-path.ts";
import { cliMaxBytes, nextSpan, shellQuote } from "./cli-budget.ts";
import { clippedLine, ENCODING_NOTE } from "./range-output.ts";
import { mapOfFile, UNBOUNDED_LINES } from "./structure.ts";

const MAX_LINES = 1900;
const MAX_MAP_BYTES = 8 * 1024;
/** Room for the heading and the closing notices. */
const FRAME_BYTES = 512;

export interface SourceFile {
  /** Relative to the working directory when the file is inside it. */
  path: string;
  buffer: Buffer;
}

/** Refuse a file with no text to show, judged as Git does by a NUL among its first bytes. */
function refuseBinary(path: string, head: Buffer): void {
  if (head.toString("latin1", 0, 5) === "%PDF-") {
    throw new Error(`${path} is a PDF, which read cannot show. Extract its text with: pdftotext -layout ${shellQuote(path)} -`
      + "\nIf that is not installed, ask the user before installing it.");
  }
  if (head.includes(0)) throw new Error(`${path} is a binary file, with no text to show`);
}

/** The type of an image that agents can be shown, by its signature. */
function imageType(buffer: Buffer): string | undefined {
  const head = buffer.toString("latin1", 0, 12);
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/u.test(head)) return "image/gif";
  if (/^RIFF[^]{4}WEBP/u.test(head)) return "image/webp";
  return undefined;
}

export async function loadFile(cwd: string, path: string): Promise<SourceFile & { image?: string }> {
  const target = resolve(cwd, path);
  const info = await stat(target).catch((error: NodeJS.ErrnoException) => {
    throw ["ENOENT", "ENOTDIR"].includes(error.code ?? "") ? new Error(`ENOENT: no such file: ${path}`, { cause: error }) : error;
  });
  if (info.isDirectory()) throw new Error(`${path} is a directory. List its files with: nek find '*' ${shellQuote(path)}`);
  const buffer = await readFile(target), image = imageType(buffer);
  if (!image) refuseBinary(path, buffer.subarray(0, 8000));
  return { path: inside(resolve(cwd), target) ? relative(cwd, target) : target, buffer, ...(image ? { image } : {}) };
}

function firstLines(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const kept = Buffer.from(text).subarray(0, maxBytes).toString("utf8");
  return `${kept.slice(0, kept.lastIndexOf("\n"))}\n[Symbol map limited; read a narrower range.]`;
}

/** Show a file from its start. One that is cut short ends with how to go on and, if it was read without a limit, a symbol map. */
export async function showFile(file: SourceFile, options: { limit?: number; numbered?: boolean } = {}): Promise<string> {
  const { limit, numbered } = options, source = file.buffer.toString("utf8");
  const lines = source ? source.split("\n") : [];
  if (source.endsWith("\n")) lines.pop();
  const total = lines.length, asked = Math.min(limit ?? UNBOUNDED_LINES, total, MAX_LINES);
  const take = (room: number) => {
    const rows: string[] = [];
    let used = 0;
    while (rows.length < asked) {
      const number = rows.length + 1, line = lines[number - 1]!, label = numbered ? `${number}: ` : "";
      const whole = label + line;
      const row = Buffer.byteLength(whole) >= room ? label + clippedLine(number, line) : whole;
      used += Buffer.byteLength(row) + 1;
      if (used > room) break;
      rows.push(row);
    }
    return rows;
  };
  const room = cliMaxBytes() - FRAME_BYTES - 2 * Buffer.byteLength(file.path);
  let rows = take(room), map = "";
  if (rows.length < total && limit === undefined) {
    const found = await mapOfFile(file.path, source);
    if (found) map = `\n\n${firstLines(found, Math.min(MAX_MAP_BYTES, room >> 2))}`;
    if (map) rows = take(room - Buffer.byteLength(map));
  }
  const heading = `File ${JSON.stringify(file.path)}\n${rows.length ? `Source lines 1-${rows.length}.` : "No source lines returned."}`;
  const left = total - rows.length;
  const more = left ? `\n\n[${left} more line${left === 1 ? "" : "s"} in file. Run nek read ${shellQuote(file.path)}`
    + ` --lines ${nextSpan(rows.length + 1, total)} to continue.]` : "";
  return `${heading}\n${rows.join("\n")}${more}${isUtf8(file.buffer) ? "" : `\n${ENCODING_NOTE}`}${map}`;
}
