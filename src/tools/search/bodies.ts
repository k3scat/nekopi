import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { indexSymbols } from "../syntax/labels.ts";
import { enclosing, type Symbol } from "../syntax/symbols.ts";
import { notices, type SearchDetails, type SearchRow } from "./core.ts";

const MAX_BYTES = 16 * 1024;
/** A longer declaration shows only its matching lines. */
const MAX_BODY_LINES = 100;
const MAX_LISTED = 30;
/** Room for the list of what did not fit, and for the search's own notices. */
const RESERVE = 3 * 1024;
/** Kinds that hold functions. A match inside one belongs to its member, if it has one there. */
const CONTAINERS = new Set(["class", "interface", "trait", "impl", "namespace", "module", "struct", "enum", "object"]);

/** A symbol's heading doubles as arguments for `nek read`. */
interface Block { heading: string; path: string; symbol?: Symbol; rows: SearchRow[] }

const matchLines = (rows: readonly SearchRow[]) =>
  rows.map(row => `  ${row.line}: ${row.excerpts.map(one => one.text).join(" … ")}`).join("\n");

/** Show each declaration that contains a match once, in full, instead of its matching lines. */
export async function describeBodies(cwd: string, details: SearchDetails, maxBytes: number): Promise<string> {
  const rows = details.rows.filter(row => row.kind === "match");
  const hits = new Map<string, number[]>();
  for (const row of rows) hits.set(row.path, [...hits.get(row.path) ?? [], row.line]);
  const index = await indexSymbols(cwd, [...hits.keys()], hits);

  const blocks = new Map<string, Block>();
  for (const row of rows) {
    const trail = enclosing(index.get(row.path) ?? [], row.line);
    const symbol = trail.find(one => !CONTAINERS.has(one.kind)) ?? trail.at(-1);
    const heading = symbol ? `${row.path} --lines ${symbol.startLine}-${symbol.endLine} [${symbol.kind} ${symbol.name}]` : row.path;
    const block = blocks.get(heading) ?? { heading, path: row.path, ...(symbol ? { symbol } : {}), rows: [] };
    block.rows.push(row);
    blocks.set(heading, block);
  }

  const sources = new Map<string, string[]>();
  for (const path of index.keys()) sources.set(path, (await readFile(resolve(cwd, path), "utf8")).split(/\r?\n/u));
  const rendered = [...blocks.values()].map(({ heading, path, symbol, rows }) => {
    if (!symbol) return { heading, whole: false, text: `${heading}\n${matchLines(rows)}` };
    const length = symbol.endLine - symbol.startLine + 1;
    if (length > MAX_BODY_LINES) return { heading, whole: false, text: `${heading} has ${length} lines. Its matches:\n${matchLines(rows)}` };
    return { heading, whole: true, text: `${heading}\n${sources.get(path)!.slice(symbol.startLine - 1, symbol.endLine).join("\n")}` };
  });

  // Whole bodies get the room first; the output keeps the order of the search.
  let room = Math.min(MAX_BYTES, maxBytes) - RESERVE;
  const shown = new Set<string>();
  for (const { text } of [...rendered].sort((left, right) => Number(right.whole) - Number(left.whole))) {
    const bytes = Buffer.byteLength(text) + 2;
    if (bytes > room) continue;
    shown.add(text);
    room -= bytes;
  }
  const left = rendered.filter(one => !shown.has(one.text)).map(one => one.heading);
  const more = left.length > MAX_LISTED ? `\nand ${left.length - MAX_LISTED} more` : "";
  return [
    ...rendered.filter(one => shown.has(one.text)).map(one => one.text),
    ...(left.length ? [`Output limit: matches also in these, for nek read:\n${left.slice(0, MAX_LISTED).join("\n")}${more}`] : []),
    ...[notices(details, details.observedMatchingLines, rows.length).join("\n")].filter(Boolean),
  ].join("\n\n");
}
