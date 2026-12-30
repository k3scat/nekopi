import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNekocli } from "../../src/nekocli.ts";
import { nekInClaudeCode } from "../helpers/environment.ts";

const saved = { ...process.env };
let cwd = "";
const nek = (...args: string[]) => runNekocli(args, cwd);

beforeEach(async () => {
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
    .toBe('File "a.txt"\nSource lines 1-1.\nalpha\n\nFile "b.txt"\nSource lines 1-1.\nbeta');
  expect((await nek("read", "-n", "a.txt", "b.txt")).text).toContain("\n1: beta");
  const partial = await nek("read", "a.txt", "gone.txt", "b.txt");
  expect(partial.failed).toBe(true);
  expect(partial.text).toContain("\nbeta");
  expect(partial.text).toMatch(/^read: Incomplete: .*gone\.txt/mu);
  await expect(nek("read", "a.txt", "b.txt", "--lines", "1-1")).rejects.toThrow("take one file");
});

test("output fits what the host shows, and files share it", async () => {
  for (const args of [["read", "long.txt", "--limit", "1800"], ["read", "long.txt", "--lines", "1-1800"],
      ["grep", "words", "long.txt", "--limit", "1000", "--context", "1"], ["read", "--limit", "1800", "a.txt", "long.txt", "long.txt"]]) {
    expect(Buffer.byteLength((await nek(...args)).text)).toBeLessThanOrEqual(48 * 1024);
    expect(Buffer.byteLength(nekInClaudeCode(cwd, args))).toBeLessThanOrEqual(28_001);
  }
  const { text } = await nek("read", "--limit", "1800", "a.txt", "long.txt", "long.txt");
  expect(text).toContain("\nalpha");
  expect(text).toEndWith("[Output limit: 1 file(s) not shown. Run nek read --limit 1800 'long.txt']");
});

test("the end of a file is offered whole when it is short enough", async () => {
  await writeFile(join(cwd, "short.txt"), "x\n".repeat(538));
  await writeFile(join(cwd, "huge.txt"), "x\n".repeat(5000));
  expect((await nek("read", "short.txt")).text).toContain("--lines 201-538 to continue");
  expect((await nek("read", "huge.txt")).text).toContain("--lines 201-400 to continue");
});

test("chained commands share what one Claude Code call can show", async () => {
  await writeFile(join(cwd, "wide.txt"), "a line of ordinary words\n".repeat(400));
  const nekPath = join(import.meta.dir, "../../bin/nekocli.mjs"), read = `node ${nekPath} read wide.txt --limit 400`;
  const chain = async (env: NodeJS.ProcessEnv) => {
    execFileSync("bash", ["-c", `{ ${Array(5).fill(read).join("; ")}; } > out 2>&1`], { cwd, env });
    return readFile(join(cwd, "out"), "utf8");
  };
  const shared = await chain({ ...process.env, CLAUDECODE: "1" });
  expect(Buffer.byteLength(shared)).toBeLessThan(30_000);
  expect(shared).toMatch(/\[\d+ more lines in file\. Run nek read/u);
  expect(shared).toContain("so nek read wide.txt --limit 400 did not run");
  expect((await chain(process.env)).match(/^Source lines 1-400\.$/gmu)).toHaveLength(5);
}, 30_000);

test("grep and find lower a --limit over 1000 and say so", async () => {
  expect((await nek("grep", "alpha", "--limit", "1500")).text).toContain("--limit stops at 1000.");
  expect((await nek("find", "*.txt", "--limit", "1500")).text).toContain("--limit stops at 1000.");
});
