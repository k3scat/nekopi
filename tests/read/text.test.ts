import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNekocli } from "../../src/nekocli.ts";
import { formatRanges, sourceRanges } from "../../src/tools/read/range-output.ts";
import { MAX_PARSE_BYTES } from "../../src/tools/syntax/parser.ts";

let cwd: string;
beforeEach(async () => { cwd = await mkdtemp(join(tmpdir(), "nek-read-text-")); });
afterEach(async () => { await rm(cwd, { recursive: true, force: true }); });

const read = async (...args: string[]) => (await runNekocli(["read", ...args], cwd)).text;
const put = (name: string, contents: string | Buffer) => writeFile(join(cwd, name), contents);
const functions = (count: number, filler = "") => Array.from({ length: count },
  (_, index) => `export function step${index}() {\n  return ${index};${filler}\n}\n`).join("\n");

test("a short file is shown whole, with its lines unchanged", async () => {
  for (const source of ["x", "x\n", "\n", "x\n\n", "\uFEFFalpha\r\n🙂界\r\n", "12: looks numbered\n", "x\n".repeat(200)]) {
    await put("ünï code.txt", source);
    const lines = source.replace(/\n$/u, "").split("\n");
    expect(await read("ünï code.txt")).toBe(`File "ünï code.txt"\nSource lines 1-${lines.length}.\n${lines.join("\n")}`);
    expect(await read("ünï code.txt", "-n")).toEndWith(lines.map((line, index) => `${index + 1}: ${line}`).join("\n"));
  }
  await put("empty.txt", "");
  expect(await read("empty.txt")).toBe('File "empty.txt"\nNo source lines returned.\n');
});

test("a long file shows its start, how to go on, and a bounded map when it has one", async () => {
  await put("big.ts", functions(400));
  const text = await read("big.ts");
  expect(text).toStartWith('File "big.ts"\nSource lines 1-200.\nexport function step0() {');
  expect(text).toContain("[1399 more lines in file. Run nek read 'big.ts' --lines 201-400 to continue.]\n\nShape of big.ts");
  expect(text).toContain("1-3  function step0");
  expect(text).toMatch(/\(\+\d+ more; read a range for the rest\)$/u);
  expect(await read("big.ts", "--limit", "5")).not.toContain("Shape of");

  await put("notes.md", "line\n".repeat(201));
  await put("comments.ts", "// nothing declared\n".repeat(201));
  await put("huge.ts", `const big = "${"x".repeat(MAX_PARSE_BYTES)}";\n${"// more\n".repeat(201)}`);
  for (const path of ["notes.md", "comments.ts"]) {
    expect(await read(path)).toEndWith(`[1 more line in file. Run nek read '${path}' --lines 201-201 to continue.]`);
  }
  expect(await read("huge.ts")).not.toContain("Shape of");
});

test("wide source stays inside the output limit and names the next line", async () => {
  await put("wide.ts", functions(400, ` // ${"界".repeat(200)}`));
  for (const args of [["wide.ts"], ["wide.ts", "--limit", "900"], ["wide.ts", "--lines", "1-900"]]) {
    const text = await read(...args);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(48 * 1024);
    const next = Number(/--lines (\d+)-/u.exec(text)![1]);
    expect(text).toContain(`return ${Math.floor((next - 3) / 4)};`);
    expect(text).not.toContain(`export function step${Math.ceil((next - 1) / 4)}()`);
  }
});

test("a line too long for any output shows its start and does not hide the lines after it", async () => {
  await put("min.js", `// top\n${"x".repeat(60_000)}\n// end\n`);
  const clipped = `${"x".repeat(2000)}\n[Line 2 has 60000 characters; only its start is shown. Use nek grep to find text in it.]\n// end`;
  expect(await read("min.js")).toBe(`File "min.js"\nSource lines 1-3.\n// top\n${clipped}`);
  expect(await read("min.js", "--lines", "2-3")).toEndWith(clipped);
});

test("ranges merge, stay in order, and say which lines do not exist", async () => {
  await put("source.txt", Array.from({ length: 50 }, (_, index) => `row ${index + 1}`).join("\n"));
  expect(await read("source.txt", "--lines", "40-41,3-4,4-5,49-60")).toBe(['File "source.txt"',
    "Requested 7 of 50 source lines; 43 other source lines are not requested.", "",
    "[Requested source lines 3-5]", "row 3", "row 4", "row 5", "",
    "[Requested source lines 40-41]", "row 40", "row 41", "",
    "[Requested source lines 49-60]", "row 49", "row 50",
    "[File ends at line 50; requested lines 51-60 do not exist.]"].join("\n"));
  await expect(read("source.txt", "--lines", Array(17).fill("1-1").join())).rejects.toThrow("1 to 16");
  for (const lines of ["0-1", "2-1", "1.5"]) await expect(read("source.txt", "--lines", lines)).rejects.toThrow("inclusive spans");
});

test("every range gets a share of a small output limit", () => {
  const buffer = Buffer.from(`${"界".repeat(100)}\n`.repeat(5000));
  const ranges = sourceRanges(Array.from({ length: 16 }, (_, index) => ({ start: index * 300 + 1, end: index * 300 + 200 })));
  const text = formatRanges({ path: "a.txt", buffer }, ranges,
    { maxBytes: 20_000, maxLines: 1000, numbered: true, continuation: (start, end) => `[next ${start}-${end}]` });
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(20_000);
  for (const { start, end } of ranges) {
    expect(text).toContain(`\n${start}: 界`);
    expect(text).toContain(`-${end}]`);
  }
});

test("files that cannot be shown as text say why", async () => {
  await put("bad.txt", Buffer.from([255, 10, 104, 105, 10]));
  expect(await read("bad.txt")).toEndWith("�\nhi\n[Invalid UTF-8 was decoded with replacement; source line numbers follow LF separators.]");
  await expect(read(".")).rejects.toThrow(". is a directory. List its files with: nek find '*' '.'");
  await put("pixel.webp", Buffer.from("RIFF\x01\x02\x03\x04WEBPVP8 ", "latin1"));
  await expect(read("pixel.webp")).rejects.toThrow("pixel.webp is an image, which only NekoPi and Claude Code can show");
  await expect(read("pixel.webp", "--lines", "1-2")).rejects.toThrow("read it without --lines");
});
