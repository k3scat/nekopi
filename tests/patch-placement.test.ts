/**
 * The cases that made `patch` the most expensive command in the harness.
 *
 * Each test here is a shape taken from the 2026-10-11 wide tier streams, where
 * `patch` failed 58.6 percent of its calls. These cases pin how the engine
 * handles a hunk when its placement would be a guess.
 */
import { describe as group, expect, test } from "bun:test";
import { describe, describeGuesses, placeHunks, splice, type PlacementHunk } from "../src/tools/patch/placement.ts";

/** The file after its hunks, or why the first unplaced one has no place. */
function applied(source: string, ...hunks: PlacementHunk[]): string {
  const { placed, unplaced } = placeHunks(source, hunks);
  return placed ? splice(source, placed) : unplaced[0]!.reason;
}

/** The shape 96 of 111 recorded failures had: a unique anchor, then a brace. */
const GO = `package shared

func ColorForPRState(pr api.PullRequest) string {
	switch pr.State {
	case "OPEN":
		return "green"
	}
	return "gray"
}

func Other() string {
	return "x"
}
`;

group("placing a hunk the dialect gives no line number", () => {
  test("a brace after a unique anchor goes to that function's brace, not the first one", () => {
    // The old checker counted 6 occurrences of "}" by substring, including the
    // ones inside "\t}" and the two later functions, and refused the pair.
    const { placed, unplaced } = placeHunks(GO, [
      { oldText: 'func ColorForPRState(pr api.PullRequest) string {', newText: 'func ColorForPRState(pr api.PullRequest) string {' },
      { oldText: '}', newText: '}\n\nfunc Added() {}' },
    ]);
    expect(unplaced).toEqual([]);
    expect(placed).toBeDefined();
    // Line 9 is the brace closing ColorForPRState. Line 7 is the switch's
    // brace, which is indented and so is not a whole-line match for "}".
    expect(placed!.map(one => one.line)).toEqual([3, 9]);
    expect(splice(GO, placed!)).toContain('	return "gray"\n}\n\nfunc Added() {}');
    // The function that follows is untouched, which is the thing a wrong brace
    // would have destroyed.
    expect(splice(GO, placed!)).toContain('func Other() string {\n	return "x"\n}\n');
  });

  test("a whole-line match is preferred over a match inside a line", () => {
    // "}" occurs inside "\t}" too. A diff hunk is whole lines, so only the
    // unindented braces are candidates.
    const { unplaced } = placeHunks(GO, [{ oldText: "}", newText: "}" }]);
    expect(unplaced[0]!.lines).toEqual([9, 13]);
  });

  test("a hunk whose leading whitespace was dropped still matches", () => {
    // Line alignment must not regress this: the model writes `return "x"`
    // where the file has a tab in front of it, and that used to apply.
    expect(applied(GO, { oldText: 'return "x"', newText: 'return "y"' })).toBe(GO.replace('"x"', '"y"'));
  });

  test("dropped indentation is restored once, and never guessed for further lines", () => {
    const source = "if x:\n    return 1\n";
    expect(applied(source, { oldText: "return 1", newText: "    return 2" })).toBe("if x:\n    return 2\n");
    expect(applied(source, { oldText: "return 1", newText: "y = 2\nreturn y" })).toBe("indented");
    expect(applied(source, { oldText: "return 1", newText: "    y = 2\n    return y" }))
      .toBe("if x:\n    y = 2\n    return y\n");
  });

  test("deleting lines takes their line breaks, and one blank line is not a deletion", () => {
    const source = "one\ntwo\nthree\n";
    expect(applied(source, { oldText: "two" })).toBe("one\nthree\n");
    expect(applied(source, { oldText: "two", newText: "" })).toBe("one\n\nthree\n");
    expect(applied("one\ntwo", { oldText: "two" })).toBe("one\n");
  });

  test("a match inside a line is not a place for a hunk", () => {
    // This used to turn `const data = 1;` into `const datb = 9;` and report success.
    for (const oldText of ["a = 1;", "const data", "data = 1;\nnext"]) {
      const { placed, unplaced } = placeHunks("const data = 1;\nnext\n", [{ oldText, newText: "b = 9;" }]);
      expect(placed).toBeUndefined();
      expect(unplaced[0]!.reason).toBe("missing");
    }
  });

  test("blank context at a hunk's edge may be missing from the file", () => {
    expect(applied("a\nb\nc\n", { oldText: "b\n", newText: "B\n" })).toBe("a\nB\nc\n");
    expect(applied("a\nb\nc\n", { oldText: "\nb", newText: "\nB" })).toBe("a\nB\nc\n");
    // Only the old side has it, so dropping it would join two lines.
    expect(applied("a\nb\nc\n", { oldText: "b\n", newText: "B" })).toBe("missing");
  });

  test("a hunk placed by order alone names the other lines that fitted", () => {
    const source = "one\nx\ntwo\nx\nthree\nx\n";
    const { placed } = placeHunks(source, [
      { oldText: "one", newText: "ONE" }, { oldText: "x", newText: "y" },
    ]);
    expect(placed!.map(one => one.line)).toEqual([1, 2]);
    expect(placed![1]!.guess).toEqual({ hunk: 2, others: [4, 6] });
    expect(describeGuesses(placed!)).toEqual([
      '  hunk 2 went to line 2 by order, but also matches line 4, 6. If that is wrong, undo it and pin the hunk with "@@ 4".',
    ]);
    // One hunk per occurrence leaves nothing to choose.
    const every = placeHunks(source, [
      { oldText: "one", newText: "ONE" }, ...Array(3).fill({ oldText: "x", newText: "y" }),
    ]);
    expect(every.placed!.map(one => one.line)).toEqual([1, 2, 4, 6]);
    expect(describeGuesses(every.placed!)).toEqual([]);
  });

  test("the only hunk in a file, not unique, is refused with both its lines", () => {
    const source = "a\nx\nb\nx\nc\n";
    const { placed, unplaced } = placeHunks(source, [{ oldText: "x", newText: "y" }]);
    expect(placed).toBeUndefined();
    expect(unplaced[0]!.reason).toBe("ambiguous");
    expect(unplaced[0]!.lines).toEqual([2, 4]);
    const said = describe("f.txt", unplaced);
    expect(said[0]).toContain("appears 2 times, at line 2, 4");
    // The message has to teach the way out, or it costs the same round trip.
    expect(said[0]).toContain('"@@ 2"');
  });

  test("a line number in the hunk header picks the occurrence the model meant", () => {
    const source = "a\nx\nb\nx\nc\n";
    const { placed, unplaced } = placeHunks(source, [{ oldText: "x", newText: "y", atLine: 4 }]);
    expect(unplaced).toEqual([]);
    expect(placed!.map(one => one.line)).toEqual([4]);
    expect(splice(source, placed!)).toBe("a\nx\nb\ny\nc\n");
  });

  test("a real unified header's line number is read the same way", () => {
    const source = "a\nx\nb\nx\nc\n";
    // `@@ -4,1 +4,1 @@` parses to 4 in nekocli; here the value is what matters.
    const { placed } = placeHunks(source, [{ oldText: "x", newText: "y", atLine: 4 }]);
    expect(placed!.map(one => one.line)).toEqual([4]);
  });

  test("disjoint certain hunks apply even when listed in reverse source order", () => {
    const source = "tail\nhead\n";
    const { placed, unplaced } = placeHunks(source, [
      { oldText: "head", newText: "HEAD" },
      { oldText: "tail", newText: "TAIL" },
    ]);
    expect(unplaced).toEqual([]);
    expect(placed!.map(one => one.line)).toEqual([1, 2]);
    expect(splice(source, placed!)).toBe("TAIL\nHEAD\n");
  });

  test("a numbered ambiguous match can join a disjoint reverse-order patch", () => {
    const source = "x\nother\nx\nhead\n";
    const { placed, unplaced } = placeHunks(source, [
      { oldText: "head", newText: "HEAD" },
      { oldText: "x", newText: "X", atLine: 3 },
    ]);
    expect(unplaced).toEqual([]);
    expect(splice(source, placed!)).toBe("x\nother\nX\nHEAD\n");
  });

  test("overlapping certain hunks are refused", () => {
    const source = "first\nsecond\nthird\n";
    const { placed, unplaced } = placeHunks(source, [
      { oldText: "second\nthird", newText: "LAST" },
      { oldText: "first\nsecond", newText: "FIRST" },
    ]);
    expect(placed).toBeUndefined();
    expect(unplaced[0]!.reason).toBe("crowded");
    expect(unplaced[0]!.index).toBe(0);
  });

  test("certain hunks in source order keep their usual placement", () => {
    const source = "first\nsecond\nthird\n";
    const { placed, unplaced } = placeHunks(source, [
      { oldText: "first", newText: "FIRST" },
      { oldText: "third", newText: "THIRD" },
    ]);
    expect(unplaced).toEqual([]);
    expect(placed!.map(one => one.line)).toEqual([1, 3]);
    expect(splice(source, placed!)).toBe("FIRST\nsecond\nTHIRD\n");
  });

  test("a hunk whose text is absent is told where its lines stop matching", () => {
    const source = "one\ntwo\nthree\n";
    const { unplaced } = placeHunks(source, [{ oldText: "one\ntwo\nNOPE", newText: "x" }]);
    expect(unplaced[0]!.reason).toBe("missing");
    expect(unplaced[0]!.near).toEqual({ line: 1, from: 1, matched: 2, of: 3, differs: { line: 3, text: "three" } });
    expect(describe("f.txt", unplaced)[0]).toContain("first 2 of 3 lines match at line 1");
    expect(describe("f.txt", unplaced)[0]).toContain('Line 3 differs; the file has "three"');
  });

  test("a hunk wrong on its first line is told where the rest is", () => {
    const { unplaced } = placeHunks("one\ntwo\nthree\n", [{ oldText: "NOPE\ntwo\nthree", newText: "x" }]);
    expect(describe("f.txt", unplaced)[0]).toContain('lines 2-3 of 3 match at line 2. Line 1 differs; the file has "one"');
  });

  test("every unplaceable hunk is reported, not only the first", () => {
    // The old checker returned at the first failure, so a model fixing a
    // four hunk envelope paid one round trip per bad hunk.
    const source = "anchor\nx\nmid\nx\ny\nz\ny\n";
    const { unplaced } = placeHunks(source, [
      { oldText: "anchor", newText: "anchor" },
      { oldText: "ABSENT", newText: "a" },
      { oldText: "MISSING", newText: "b" },
    ]);
    expect(unplaced.map(one => one.index)).toEqual([1, 2]);
    expect(describe("f.txt", unplaced)).toHaveLength(2);
  });

  test("a hunk with no context at all is named as such", () => {
    const { unplaced } = placeHunks("a\n", [
      { oldText: "a", newText: "a" },
      { oldText: "", newText: "added" },
    ]);
    expect(unplaced[0]!.reason).toBe("empty");
    expect(describe("f.txt", unplaced)[0]).toContain("no context to match");
  });

  test("two identical hunks are refused, because both claim the same bytes", () => {
    // A model that duplicates a hunk must not get it applied twice.
    const source = "a\nTARGET\nb\n";
    const { placed, unplaced } = placeHunks(source, [
      { oldText: "TARGET", newText: "ONE" },
      { oldText: "TARGET", newText: "TWO" },
    ]);
    expect(placed).toBeUndefined();
    expect(unplaced[0]!.reason).toBe("crowded");
  });

  test("an anchor past the end of the file falls back to the unique occurrence", () => {
    const source = "a\nTARGET\nb\n";
    const { placed } = placeHunks(source, [{ oldText: "TARGET", newText: "X", atLine: 9999 }]);
    expect(placed!.map(one => one.line)).toEqual([2]);
  });

  test("an empty file reports the text as absent rather than throwing", () => {
    const { placed, unplaced } = placeHunks("", [{ oldText: "x", newText: "y" }]);
    expect(placed).toBeUndefined();
    expect(unplaced[0]!.reason).toBe("missing");
  });

  test("a CRLF file keeps its line endings, whatever the hunk's shape", () => {
    const source = "a\r\nTARGET\r\nb\r\n";
    expect(applied(source, { oldText: "TARGET", newText: "X" })).toBe("a\r\nX\r\nb\r\n");
    expect(applied(source, { oldText: "TARGET", newText: "X\nY" })).toBe("a\r\nX\r\nY\r\nb\r\n");
    expect(applied(source, { oldText: "TARGET\nb", newText: "X\nY" })).toBe("a\r\nX\r\nY\r\n");
    expect(applied(source, { oldText: "TARGET" })).toBe("a\r\nb\r\n");
    // An indented brace is no whole-line match here either.
    expect(applied("x {\r\n\t}\r\n}\r\n", { oldText: "}", newText: "};" })).toBe("x {\r\n\t}\r\n};\r\n");
  });

  test("splicing several hunks of one file keeps every byte between them", () => {
    const source = "1\n2\n3\n4\n5\n";
    const { placed } = placeHunks(source, [
      { oldText: "2", newText: "TWO" },
      { oldText: "4", newText: "FOUR" },
    ]);
    expect(splice(source, placed!)).toBe("1\nTWO\n3\nFOUR\n5\n");
  });
});
