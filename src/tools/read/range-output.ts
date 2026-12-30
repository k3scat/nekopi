import { isUtf8 } from "node:buffer";

export interface SourceRange {
  start: number;
  end: number;
  /** Printed after the lines: what a shortened selection leaves out. */
  rest?: string;
}
/** How much of a line that cannot fit any output is shown instead. */
const CLIPPED_CHARS = 2_000;
export interface RangeOutputLimits {
  maxBytes: number;
  maxLines: number;
  numbered?: boolean;
  continuation: (start: number, end: number) => string;
}

export const ENCODING_NOTE = "[Invalid UTF-8 was decoded with replacement; source line numbers follow LF separators.]";

/** The start of a line too long for any output. Asking again would not make room for it. */
export function clippedLine(number: number, line: string): string {
  return `${line.slice(0, CLIPPED_CHARS)}\n[Line ${number} has ${line.length} characters; only its start is shown. Use nek grep to find text in it.]`;
}

/** Validate and copy before any asynchronous native operation. */
export function sourceRanges(value: unknown): SourceRange[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 16) throw new Error("ranges must contain 1 to 16 inclusive source line ranges.");
  return value.map(range => {
    if (!range || typeof range !== "object" || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end)
      || range.start < 1 || range.end < range.start) throw new Error("Each range needs safe integer start/end with 1 <= start <= end.");
    return { start: range.start, end: range.end };
  });
}

function mergeRanges(requested: SourceRange[]): SourceRange[] {
  const merged: SourceRange[] = [];
  for (const range of requested.toSorted((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
      if (range.rest) previous.rest ??= range.rest;
    } else merged.push({ ...range });
  }
  return merged;
}

/** Format one captured snapshot; the caller owns paths, image checks and limits. */
export function formatRanges(captured: { path: string; buffer: Buffer }, requested: SourceRange[],
  limits: RangeOutputLimits): string {
  const source = captured.buffer.toString("utf8");
  const lines = source.length ? source.split("\n") : [];
  if (source.endsWith("\n")) lines.pop();
  const total = lines.length;
  const ranges = mergeRanges(requested).map(range => ({ ...range, availableEnd: Math.min(range.end, total), rows: [] as string[], bytes: 0,
    next: undefined as { text: string; bytes: number } | undefined }));
  const available = (range: typeof ranges[number]) => Math.max(0, range.availableEnd - range.start + 1);
  const selected = ranges.reduce((sum, range) => sum + available(range), 0);
  const heading = `File ${JSON.stringify(captured.path)}\nRequested ${selected} of ${total} source lines; ${total - selected} other source lines are not requested.`;
  const encodingNote = isUtf8(captured.buffer) ? "" : `\n${ENCODING_NOTE}`;
  const limitsNote = "\n[Ranges share one output limit.]";
  const header = (range: SourceRange) => `[Requested source lines ${range.start}-${range.end}]`;
  const eofNote = (range: SourceRange) => range.end > total
    ? `[File ends at line ${total}; requested lines ${Math.max(range.start, total + 1)}-${range.end} do not exist.]` : "";
  // Reserve the largest possible notice for every range before allocating source evidence.
  const envelopeBytes = Buffer.byteLength(heading + encodingNote + limitsNote) + ranges.reduce((sum, range) => sum
    + Buffer.byteLength(header(range) + eofNote(range) + limits.continuation(range.end, range.end) + (range.rest ?? "") + "No source lines returned.") + 8, 0);
  const maxBytes = limits.maxBytes;
  const maxLines = limits.maxLines;
  if (envelopeBytes > maxBytes) throw new Error("Range read metadata exceeds the output limit. Use fewer ranges or a shorter path.");
  const bodyBudget = Math.max(0, maxBytes - envelopeBytes);
  const active = ranges.filter(range => available(range) > 0);
  let usedBytes = 0, usedLines = 0;
  const next = (range: typeof ranges[number]) => {
    if (range.rows.length >= available(range)) return;
    if (!range.next) {
      const number = range.start + range.rows.length;
      const line = lines[number - 1]!, label = limits.numbered ? `${number}: ` : "";
      let text = `${label}${line}\n`;
      if (Buffer.byteLength(text) > bodyBudget) text = `${label}${clippedLine(number, line)}\n`;
      range.next = { text, bytes: Buffer.byteLength(text) };
    }
    return range.next;
  };
  const take = (range: typeof ranges[number]) => {
    const row = next(range)!;
    range.rows.push(row.text); range.bytes += row.bytes;
    usedBytes += row.bytes; usedLines++; range.next = undefined;
  };
  // Each requested region first gets an equal share. An early large range cannot consume all output.
  const byteShare = Math.floor(bodyBudget / Math.max(1, active.length));
  const lineShare = Math.floor(maxLines / Math.max(1, active.length));
  for (const range of active) {
    while (range.rows.length < lineShare && next(range) && range.bytes + next(range)!.bytes <= byteShare) take(range);
  }
  // Reuse unused shares, one complete line per range per pass.
  while (usedLines < maxLines) {
    let progress = false;
    for (const range of active) {
      if (usedLines === maxLines) break;
      const row = next(range);
      if (row && usedBytes + row.bytes <= bodyBudget) { take(range); progress = true; }
    }
    if (!progress) break;
  }
  const sections = ranges.map(range => {
    const notices = [range.rows.length < available(range) ? limits.continuation(range.start + range.rows.length, range.availableEnd) : "",
      eofNote(range), range.rest].filter(Boolean);
    return `${header(range)}\n${range.rows.length ? range.rows.join("").slice(0, -1) : "No source lines returned."}${notices.length ? "\n" + notices.join("\n") : ""}`;
  });
  return [heading, ...sections].join("\n\n") + (usedLines < selected ? limitsNote : "") + encodingNote;
}
