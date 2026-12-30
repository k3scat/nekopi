import { fstatSync } from "node:fs";

const inClaudeCode = () => !!process.env.CLAUDECODE && !process.env.NEKOPI_IMAGE_BRIDGE_KEY;

/** What earlier commands in the same Claude Code Bash call printed. It sends both streams to one file. */
export function alreadyPrinted(): number {
  if (!inClaudeCode()) return 0;
  try {
    const out = fstatSync(1), err = fstatSync(2);
    return out.isFile() && out.ino === err.ino && out.dev === err.dev ? out.size : 0;
  } catch { return 0; }
}

/** Pi shows 50 KiB of a Bash call. Claude Code replaces more than 30,000 bytes with a 2 KB preview. */
export function cliMaxBytes(): number {
  return inClaudeCode() ? Math.max(0, 28_000 - alreadyPrinted()) : 48 * 1024;
}
const MAX_RANGE_LINES = 1800;

export function linesIn(text: string): number {
  return text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** The lines to read next: all that is left when that is likely to fit, else 200. */
export function nextSpan(start: number, total?: number): string {
  const rest = total !== undefined && total - start < 600;
  const end = Math.min(rest ? total : start + 199, total ?? Number.MAX_SAFE_INTEGER);
  return `${start}-${Math.max(start, end)}`;
}

/** Range generation can budget the exact CLI continuation before selecting source lines. */
export function cliRangeLimits(path: string, prefix = "") {
  const quoted = shellQuote(path);
  return {
    maxBytes: cliMaxBytes() - Buffer.byteLength(prefix),
    maxLines: MAX_RANGE_LINES - linesIn(prefix),
    continuation: (start: number, end: number) =>
      `[Output limit: source lines ${start}-${end} not returned. Continue with nek read ${quoted} --lines ${start}-${end}.]`,
  };
}
