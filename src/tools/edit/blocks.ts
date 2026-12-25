/** SEARCH/REPLACE blocks: source text on stdin, with nothing to escape. */
import { isUtf8 } from "node:buffer";
import { readFile, writeFile } from "node:fs/promises";
import { describe, placeHunks, splice, type PlacementHunk } from "../patch/placement.ts";
import { syntaxWarning } from "../syntax/regression.ts";

export const BLOCK_FORMAT = "<<<<<<< SEARCH\nold lines\n=======\nnew lines\n>>>>>>> REPLACE";
const OPEN = /^(<{5,}) SEARCH\s*$/u;

/** A line of valid JSON never starts like this, so a match anywhere settles the format. */
export function hasBlocks(input: string): boolean {
  return /^<{5,} SEARCH\s*$/mu.test(input);
}

/** A block's three markers have one length, so longer markers can carry text that contains the usual ones. */
export function parseBlocks(input: string): PlacementHunk[] {
  const blocks: PlacementHunk[] = [];
  const lines = input.replace(/\r\n?/gu, "\n").split("\n");
  for (let at = 0; at < lines.length; at++) {
    if (!lines[at]!.trim()) continue;
    const size = OPEN.exec(lines[at]!)?.[1]!.length;
    if (!size) {
      throw new Error(`edit expected "<<<<<<< SEARCH" at input line ${at + 1}, not ${JSON.stringify(lines[at]!.slice(0, 80))}`);
    }
    const name = `edit block ${blocks.length + 1}`, divider = "=".repeat(size), end = `${">".repeat(size)} REPLACE`;
    const close = lines.findIndex((line, index) => index > at && line.trimEnd() === end);
    if (close === -1) throw new Error(`${name} has no "${end}" line`);
    const body = lines.slice(at + 1, close);
    const dividers = body.flatMap((line, index) => line.trimEnd() === divider ? [index] : []);
    if (dividers.length !== 1) {
      throw new Error(dividers.length
        ? `${name} has ${dividers.length} "${divider}" lines. If the text contains one, lengthen all three markers of the block`
        : `${name} has no "${divider}" line between its old and new text`);
    }
    const fresh = body.slice(dividers[0]! + 1);
    blocks.push({ oldText: body.slice(0, dividers[0]).join("\n"), ...(fresh.length ? { newText: fresh.join("\n") } : {}) });
    at = close;
  }
  return blocks;
}

/** Apply every block of one file, or none. */
export async function applyBlocks(file: { absolute: string; display: string }, input: string):
Promise<{ text: string; failed?: boolean }> {
  const { absolute, display } = file;
  const blocks = parseBlocks(input);
  const bytes = await readFile(absolute);
  if (!isUtf8(bytes)) throw new Error(`edit needs UTF-8 text, which ${display} is not`);
  const before = bytes.toString("utf8");
  // Blocks are placed one at a time: text found in several places is refused, not chosen by order.
  const attempts = blocks.map(block => placeHunks(before, [block]));
  const problems = attempts.flatMap(({ unplaced }, index) => {
    const partial = unplaced[0]?.reason === "missing" && before.includes(blocks[index]!.oldText);
    return describe(display, unplaced.map(one => ({ ...one, index })), "block").map(text => text
      + (partial ? ` It is part of a longer line: give the whole line, or use JSON: [{"oldText": "...", "newText": "..."}].` : ""));
  });
  const placed = attempts.flatMap(one => one.placed ?? []).sort((left, right) => left.start - right.start);
  for (let index = 1; index < placed.length; index++) {
    if (placed[index]!.start < placed[index - 1]!.end) problems.push(`${display}: two blocks change line ${placed[index]!.line}`);
  }
  if (problems.length) return { text: `Nothing was edited.\n${problems.join("\n")}`, failed: true };
  const after = splice(before, placed);
  if (after === before) return { text: `Nothing was edited. The new text is what ${display} already has.`, failed: true };
  await writeFile(absolute, after, "utf8");
  const warning = await syntaxWarning(display, before, after);
  return { text: `Edited ${display}: ${placed.length} block(s) at line ${placed.map(one => one.line).join(", ")}`
    + (warning ? `\nSyntax check: ${warning}` : "") };
}
