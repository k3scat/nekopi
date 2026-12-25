/**
 * Place context-only hunks on whole lines in source order.
 * A unique or explicitly positioned anchor disambiguates repeated text;
 * report every placement so an unintended match remains visible.
 */

/** How far from a stated line number an occurrence may sit and still be meant. */
export const ANCHOR_TOLERANCE = 3;
/** Candidate lines named in one failure, enough to choose from without a dump. */
const MAX_SHOWN = 6;

export interface PlacementHunk {
  oldText: string;
  /** Absent when the hunk only deletes; an empty string is one blank line. */
  newText?: string;
  /** A line number the model wrote in the hunk header, if it wrote one. */
  atLine?: number;
}

export interface Placed {
  start: number;
  end: number;
  line: number;
  newText: string;
  /** Set when only hunk order chose this place: the other lines that fitted. */
  guess?: { hunk: number; others: number[] };
}

export interface Unplaced {
  index: number;
  reason: "missing" | "ambiguous" | "empty" | "crowded" | "indented";
  /** Total occurrences found, which can exceed the lines shown. */
  count: number;
  lines: number[];
  /** For absent text, its first line that is nowhere in the file. */
  absent?: string;
  /** For absent text, the longest run of its lines that is in the file, and the file's line beside it. */
  near?: { line: number; from: number; matched: number; of: number; differs?: { line: number; text: string } };
}

export interface Placement { placed?: Placed[]; unplaced: Unplaced[] }

/** One source line by offset: its text ends at `stop`, its line break at `next`. */
interface Line { start: number; stop: number; next: number; text: string }

/** A hunk as lines, with the index of every source line it could start on. */
interface Sought { old: string[]; fresh: string[]; places: number[]; atLine?: number }

function linesOf(source: string): Line[] {
  const lines: Line[] = [];
  for (let start = source.startsWith("\uFEFF") ? 1 : 0; ;) {
    const newline = source.indexOf("\n", start);
    const next = newline === -1 ? source.length : newline + 1;
    const stop = newline === -1 ? next : newline > start && source[newline - 1] === "\r" ? newline - 1 : newline;
    lines.push({ start, stop, next, text: source.slice(start, stop) });
    if (newline === -1) return lines;
    start = next;
  }
}

/** Whether a hunk line is this source line, apart from whitespace dropped at the hunk's edges. */
function fits(text: string, wanted: string, first: boolean, last: boolean): boolean {
  const at = text.indexOf(wanted);
  if (at === -1) return false;
  const before = text.slice(0, at), after = text.slice(at + wanted.length);
  return (!before || first && !before.trim()) && (!after || last && !after.trim());
}

/** Where a run of hunk lines starts. Loose matches count only when no exact one exists. */
function occurrences(lines: readonly Line[], wanted: readonly string[]): number[] {
  const starts = (same: (text: string, want: string, index: number) => boolean) => {
    const found: number[] = [];
    for (let at = 0; at + wanted.length <= lines.length; at++) {
      if (wanted.every((want, index) => same(lines[at + index]!.text, want, index))) found.push(at);
    }
    return found;
  };
  const exact = starts((text, want) => text === want);
  return exact.length ? exact
    : starts((text, want, index) => fits(text, want, index === 0, index === wanted.length - 1));
}

function seek(lines: readonly Line[], hunk: PlacementHunk): Sought {
  const old = hunk.oldText ? hunk.oldText.split("\n") : [];
  const fresh = hunk.newText === undefined ? [] : hunk.newText.split("\n");
  let places = old.length ? occurrences(lines, old) : [];
  // Models add blank context that the file lacks. Both sides carry it, so it can go.
  for (const edge of ["pop", "shift"] as const) {
    const at = edge === "pop" ? -1 : 0;
    while (!places.length && old.length > 1 && old.at(at) === "" && fresh.at(at) === "") {
      old[edge](); fresh[edge]();
      places = occurrences(lines, old);
    }
  }
  return { old, fresh, places, ...(hunk.atLine === undefined ? {} : { atLine: hunk.atLine }) };
}

/** The longest run of a hunk's lines found in the file, if no other run is as long. */
function nearMiss(lines: readonly Line[], old: readonly string[]): Unplaced["near"] | undefined {
  let best: { from: number; at: number; matched: number } | undefined, tied = false;
  for (let from = 0; from < old.length; from++) {
    for (let at = 0; at < lines.length; at++) {
      if (lines[at]!.text !== old[from] || from && at && lines[at - 1]!.text === old[from - 1]) continue;
      let matched = 1;
      while (from + matched < old.length && lines[at + matched]?.text === old[from + matched]) matched++;
      if (matched < (best?.matched ?? 1) || !old.slice(from, from + matched).some(text => text.trim())) continue;
      tied = matched === best?.matched;
      best = { from, at, matched };
    }
  }
  if (!best || tied) return undefined;
  const { from, at, matched } = best;
  const beside = from + matched < old.length ? at + matched : at - 1;
  const text = lines[beside]?.text;
  return { line: at + 1, from: from + 1, matched, of: old.length,
    ...(text === undefined ? {} : { differs: { line: beside + 1, text } }) };
}

function unplaceable(lines: readonly Line[], hunk: Sought, index: number, reason: Unplaced["reason"]): Unplaced {
  if (!hunk.old.length) return { index, reason: "empty", count: 0, lines: [] };
  if (!hunk.places.length) {
    const near = nearMiss(lines, hunk.old), absent = hunk.old.find(text => !lines.some(line => line.text.includes(text)));
    return { index, reason: "missing", count: 0, lines: [], ...(near ? { near } : {}), ...(absent ? { absent } : {}) };
  }
  return { index, reason, count: hunk.places.length, lines: hunk.places.slice(0, MAX_SHOWN).map(at => at + 1) };
}

/** The edit a hunk makes at a line, or nothing when its new lines' indentation is unclear. */
function editAt(source: string, lines: readonly Line[], { old, fresh }: Sought, at: number): Placed | undefined {
  const first = lines[at]!, last = lines[at + old.length - 1]!;
  if (!fresh.length) return { start: first.start, end: last.next, line: at + 1, newText: "" };
  const indent = first.text.slice(0, first.text.indexOf(old[0]!));
  const dropped = !!indent && !fresh[0]!.startsWith(indent);
  // Later old lines matched with their indentation, so later new lines have theirs. One old line proves nothing.
  if (dropped && old.length === 1 && fresh.slice(1).some(text => text.trim())) return undefined;
  const broken = first.next > first.stop ? first : lines[0]!;
  return {
    start: first.start + (dropped ? indent.length : 0),
    end: last.start + last.text.indexOf(old.at(-1)!) + old.at(-1)!.length,
    line: at + 1,
    newText: fresh.join(source.slice(broken.stop, broken.next) || "\n"),
  };
}

/**
 * Place every hunk of one file, or report each one that cannot be placed.
 *
 * A hunk that matches once, or whose stated line picks out one occurrence, is
 * certain. The runs of hunks between the certain ones are filled in order:
 * forwards from the certain hunk above, backwards from the certain hunk below
 * the ones that precede the first of them. A run with no certain hunk anywhere
 * in the file is reported rather than guessed at.
 */
export function placeHunks(source: string, input: readonly PlacementHunk[]): Placement {
  const lines = linesOf(source);
  const hunks = input.map(hunk => seek(lines, hunk));
  const chosen = hunks.map(({ places, atLine }) => {
    if (atLine !== undefined) {
      // Nearest to the stated line, and only when one occurrence is strictly
      // nearest. Two occurrences the same distance away say the number was not
      // enough to choose, and guessing between them is what this avoids.
      const near = places.map(at => ({ at, away: Math.abs(at + 1 - atLine) }))
        .filter(one => one.away <= ANCHOR_TOLERANCE)
        .sort((left, right) => left.away - right.away);
      if (near.length === 1 || near.length > 1 && near[0]!.away < near[1]!.away) return near[0]!.at;
    }
    return places.length === 1 ? places[0] : undefined;
  });
  const end = (index: number, at: number) => at + hunks[index]!.old.length;
  const certain = chosen.map(at => at !== undefined);

  if (hunks.length && !certain.includes(true)) {
    // Nothing in the file is certain, so there is no anchor to read the order
    // against. Report the first hunk that needs one.
    const first = Math.max(0, hunks.findIndex(hunk => hunk.old.length));
    return { unplaced: [unplaceable(lines, hunks[first]!, first, "ambiguous")] };
  }

  const failed = new Map<number, Unplaced>();
  const boundary = (index: number) => chosen.slice(index + 1).find(at => at !== undefined) ?? lines.length;
  // Forwards from each certain hunk, then backwards from the first one.
  for (let index = 0; index < hunks.length; index++) {
    if (chosen[index] !== undefined) continue;
    const above = chosen.findLastIndex((at, where) => where < index && at !== undefined);
    if (above === -1) continue; // Handled by the backward pass.
    const upper = boundary(index);
    chosen[index] = hunks[index]!.places.find(at => at >= end(above, chosen[above]!) && end(index, at) <= upper);
    if (chosen[index] === undefined) failed.set(index, unplaceable(lines, hunks[index]!, index, "crowded"));
  }
  for (let index = hunks.length - 1; index >= 0; index--) {
    if (chosen[index] !== undefined || failed.has(index)) continue;
    const upper = boundary(index);
    chosen[index] = hunks[index]!.places.findLast(at => end(index, at) <= upper);
    if (chosen[index] === undefined) failed.set(index, unplaceable(lines, hunks[index]!, index, "crowded"));
  }

  // Certain hunks do not depend on order, and models sometimes list two
  // disjoint edits in reverse. A guess does depend on it, so it keeps the order given.
  const order = hunks.map((_hunk, index) => index);
  if (!certain.includes(false)) order.sort((left, right) => chosen[left]! - chosen[right]!);
  const placed: Placed[] = [];
  for (const [position, index] of order.entries()) {
    if (failed.has(index)) continue;
    const at = chosen[index]!, before = order[position - 1], after = order[position + 1];
    const lower = before === undefined || failed.has(before) ? 0 : end(before, chosen[before]!);
    if (at < lower) {
      failed.set(index, { index, reason: "crowded", count: 1, lines: [at + 1] });
      continue;
    }
    const edit = editAt(source, lines, hunks[index]!, at);
    if (!edit) {
      failed.set(index, { index, reason: "indented", count: 1, lines: [at + 1] });
      continue;
    }
    if (!certain[index]) {
      const upper = after === undefined || failed.has(after) ? lines.length : chosen[after]!;
      const others = hunks[index]!.places.filter(one => one !== at && one >= lower && end(index, one) <= upper);
      if (others.length) edit.guess = { hunk: index + 1, others: others.map(one => one + 1) };
    }
    placed.push(edit);
  }
  if (failed.size) return { unplaced: [...failed.values()].sort((left, right) => left.index - right.index) };
  return { placed, unplaced: [] };
}

/** Apply placements to the source. Non-overlapping and in order by construction. */
export function splice(source: string, placed: readonly Placed[]): string {
  let out = "", at = 0;
  for (const one of placed) { out += source.slice(at, one.start) + one.newText; at = one.end; }
  return out + source.slice(at);
}

/** One line per hunk that order alone placed, so a wrong guess can be seen and pinned. */
export function describeGuesses(placed: readonly Placed[]): string[] {
  return placed.flatMap(({ line, guess }) => {
    if (!guess) return [];
    const more = guess.others.length > MAX_SHOWN ? ` and ${guess.others.length - MAX_SHOWN} more` : "";
    return `  hunk ${guess.hunk} went to line ${line} by order, but also matches line ${
      guess.others.slice(0, MAX_SHOWN).join(", ")}${more}. If that is wrong, undo it and pin the hunk with "@@ ${guess.others[0]}".`;
  });
}

function describeNear(near: NonNullable<Unplaced["near"]>): string {
  const { from, matched, of, differs } = near;
  const run = from === 1 ? `first ${matched} of ${of} lines match`
    : matched === 1 ? `line ${from} of ${of} matches` : `lines ${from}-${from + matched - 1} of ${of} match`;
  return ` Its ${run} at line ${near.line}.`
    + (differs ? ` Line ${differs.line} differs; the file has ${JSON.stringify(differs.text.slice(0, 160))}.` : "");
}

/** One line per hunk or edit block that has no place, naming what it could have meant. */
export function describe(path: string, unplaced: readonly Unplaced[], unit: "hunk" | "block" = "hunk"): string[] {
  const pins = unit === "hunk";
  return unplaced.map(one => {
    const where = `${path} ${unit} ${one.index + 1}`;
    switch (one.reason) {
      case "empty":
        return `${where}: it has no context to match. Give it a line of surrounding context`
          + (pins ? "; a line number alone is not enough." : ", or use write for a new file.");
      case "missing":
        return `${where}: its text is not in the file as whole lines.${one.near ? describeNear(one.near)
          : one.absent ? ` The file has no ${JSON.stringify(one.absent.slice(0, 160))}.` : ""}`;
      case "indented":
        return `${where}: it matches line ${one.lines[0]} without that line's indentation, which leaves the new`
          + " lines' indentation unclear. Copy the lines as the file has them.";
      case "crowded":
        return `${where}: no occurrence of its text fits between the hunks around it,`
          + ` which apply in source order. Check the order of the hunks, or pin this one`
          + ` with a line number in its header, as "@@ ${one.lines[0] ?? 120}".`;
      case "ambiguous": {
        const more = one.count > one.lines.length ? ` (${one.lines.length} of ${one.count} shown)` : "";
        return `${where}: its text appears ${one.count} times, at line ${one.lines.join(", ")}${more}`
          + (pins ? `, and no other hunk in this file is unique enough to say which is meant.`
            + ` Pin it with a line number in its header, as "@@ ${one.lines[0]}".`
            : ". Add neighbouring lines until only one place matches.");
      }
    }
  });
}
