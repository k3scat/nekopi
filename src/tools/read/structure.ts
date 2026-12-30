import { isParsed, parseSource } from "../syntax/parser.ts";
import { outlineOf, type Symbol } from "../syntax/symbols.ts";

/** Attach a bounded symbol map when a read cannot return the whole file. */
const MAX_SYMBOLS = 48;
const MAX_DEPTH = 2;

/** Default prefix for reads without an explicit selection. */
export const UNBOUNDED_LINES = 200;

function render(symbols: readonly Symbol[], depth: number, lines: string[], budget: { left: number }): void {
  for (const symbol of symbols) {
    if (budget.left <= 0) return;
    budget.left -= 1;
    const range = symbol.endLine === symbol.startLine ? `${symbol.startLine}` : `${symbol.startLine}-${symbol.endLine}`;
    lines.push(`${"  ".repeat(depth)}${range}  ${symbol.kind} ${symbol.name}`);
    if (depth + 1 < MAX_DEPTH) render(symbol.children, depth + 1, lines, budget);
  }
}

function count(symbols: readonly Symbol[], depth: number): number {
  let total = 0;
  for (const symbol of symbols) {
    total += 1;
    if (depth + 1 < MAX_DEPTH) total += count(symbol.children, depth + 1);
  }
  return total;
}

/** A bounded map of these symbols, one line each. */
export function mapOf(symbols: readonly Symbol[]): string[] {
  const rendered: string[] = [];
  render(symbols, 0, rendered, { left: MAX_SYMBOLS });
  const omitted = count(symbols, 0) - rendered.length;
  return omitted > 0 ? [...rendered, `(+${omitted} more; read a range for the rest)`] : rendered;
}

/** The map of one file, or nothing when it cannot be parsed or declares nothing. */
export async function mapOfFile(path: string, text: string): Promise<string | undefined> {
  const parsed = await parseSource(path, text);
  if (!isParsed(parsed)) return undefined;
  try {
    const { symbols } = outlineOf(parsed.tree.rootNode, parsed.rules, { includeMembers: false });
    return symbols.length ? [`Shape of ${path}, to read a range from:`, ...mapOf(symbols)].join("\n") : undefined;
  } finally {
    parsed.tree.delete();
  }
}
