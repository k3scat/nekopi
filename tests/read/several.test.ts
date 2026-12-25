import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNekocli } from "../../src/nekocli.ts";

const saved = { ...process.env };
let cwd = "";
const nek = (...args: string[]) => runNekocli(args, cwd);

beforeEach(async () => {
  delete process.env.CLAUDECODE;
  delete process.env.NEKOPI_IMAGE_BRIDGE_KEY;
  cwd = await mkdtemp(join(tmpdir(), "nekocli-several-"));
  await writeFile(join(cwd, "a.txt"), "alpha\n");
  await writeFile(join(cwd, "b.txt"), "beta\n");
  await writeFile(join(cwd, "long.txt"), `${"some words that fill a line\n".repeat(1800)}`);
});
afterEach(async () => {
  Object.assign(process.env, saved);
  await rm(cwd, { recursive: true, force: true });
});

test("several files are read in one call, and a missing one does not hide the rest", async () => {
  expect((await nek("read", "a.txt", "b.txt")).text)
    .toBe('File "a.txt"\nSource lines 1-1.\n1: alpha\n\nFile "b.txt"\nSource lines 1-1.\n1: beta');
  const partial = await nek("read", "a.txt", "gone.txt", "b.txt");
  expect(partial.failed).toBe(true);
  expect(partial.text).toContain("1: beta");
  expect(partial.text).toMatch(/^read: Incomplete: .*gone\.txt/mu);
  await expect(nek("read", "a.txt", "b.txt", "--lines", "1-1")).rejects.toThrow("take one file");
});

test("output fits what the host shows, and files share it", async () => {
  for (const [claude, limit] of [[false, 48 * 1024], [true, 28_000]] as const) {
    if (claude) process.env.CLAUDECODE = "1";
    for (const args of [["read", "long.txt", "--limit", "1800"], ["read", "long.txt", "--lines", "1-1800"],
      ["grep", "words", "long.txt", "--limit", "1000", "--context", "1"], ["read", "--limit", "1800", "a.txt", "long.txt", "long.txt"]]) {
      expect(Buffer.byteLength((await nek(...args)).text)).toBeLessThanOrEqual(limit);
    }
  }
  const { text } = await nek("read", "--limit", "1800", "a.txt", "long.txt", "long.txt");
  expect(text).toContain("1: alpha");
  expect(text).toEndWith("[Output limit: 1 file(s) not shown. Run nek read --limit 1800 'long.txt']");
});

test("the end of a file is offered whole when it is short enough", async () => {
  await writeFile(join(cwd, "short.txt"), "x\n".repeat(538));
  await writeFile(join(cwd, "huge.txt"), "x\n".repeat(5000));
  expect((await nek("read", "short.txt")).text).toContain("--lines 201-538 to continue");
  expect((await nek("read", "huge.txt")).text).toContain("--lines 201-400 to continue");
});
