import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runNekocli } from "../src/nekocli.ts";
import { workspaces } from "./helpers/workspace.ts";

const workspace = workspaces("arguments");
afterEach(workspace.cleanup);

test("grep protects pattern values and accepts options before or after paths", async () => {
  const patterns = ["--frozen", "--files", "--", "-F", "--limit"];
  const root = await workspace.make({ "data.txt": patterns.join("\n") + "\n" });
  for (const [index, pattern] of patterns.entries()) {
    for (const args of [
      ["grep", "--", pattern, "data.txt"],
      ["grep", "-e", pattern, "data.txt"],
      ["grep", "data.txt", "--regexp", pattern],
      ["grep", "--limit", "10", "-e", pattern, "data.txt", "-F"],
    ]) {
      const result = await runNekocli(args, root);
      expect(result.failed).toBeUndefined();
      expect(result.text).toContain(`${index + 1}: ${pattern}`);
    }
  }
});

test("grep rejects unknown options, missing values and multiple patterns before searching", async () => {
  const root = await workspace.make();
  await expect(runNekocli(["grep", "--bogus", "x"], root)).rejects.toThrow("Use -e PATTERN or --");
  await expect(runNekocli(["grep", "-e"], root)).rejects.toThrow("-e needs a value");
  await expect(runNekocli(["grep", "-e", "x", "--regexp", "y"], root)).rejects.toThrow("one pattern");
});

test("grep accepts ripgrep's -n and maps -A, -B and -C to context", async () => {
  const root = await workspace.make({ "a.ts": "one\ntwo\nthree\nfour\nfive\n" });
  expect((await runNekocli(["grep", "-n", "three"], root)).text).toContain("3: three");
  const after = (await runNekocli(["grep", "-A", "1", "three"], root)).text;
  expect(after).toContain("two");
  expect(after).toContain("four");
  expect(after).not.toContain("five");
  expect((await runNekocli(["grep", "-C", "2", "three"], root)).text).toContain("five");
  await expect(runNekocli(["grep", "-B", "x", "three"], root)).rejects.toThrow("whole number");
});

test("grep accepts ripgrep's attached values and combined flags", async () => {
  const root = await workspace.make({ "a.ts": "one\ntwo\nThree\nfour\nfive\nthreefold\n", "b.md": "three\n" });
  const grep = async (...args: string[]) => (await runNekocli(["grep", ...args], root)).text;
  expect(await grep("-C2", "Three", "--glob=*.ts")).toContain("five");
  expect(await grep("-in", "three", "-g*.ts")).toContain("3: Three");
  expect(await grep("-iw", "three", "a.ts")).not.toContain("threefold");
  expect((await grep("-il", "three")).split("\n").sort()).toEqual(["a.ts", "b.md"]);
  expect(await grep("-ethree", "b.md")).toContain("1: three");
  await expect(grep("-iz", "three")).rejects.toThrow('unknown option "-z"');
  await expect(grep("--files=x", "three")).rejects.toThrow('unknown option "--files=x"');
});

test("end of options preserves literal dash-prefixed paths across source commands", async () => {
  const root = await workspace.make({ "--files": "--frozen\n", "-odd.ts": "export const value = 1;\n" });
  expect((await runNekocli(["grep", "-e", "--frozen", "--", "--files"], root)).text).toContain("1: --frozen");
  expect((await runNekocli(["grep", "-e", "--frozen", "--glob", "--files"], root)).text).toContain("1: --frozen");
  expect((await runNekocli(["read", "--lines", "1", "--", "-odd.ts"], root)).text).toContain("export const value = 1;");
  await runNekocli(["edit", "--", "-odd.ts"], root, async () => '<<<<<<< SEARCH\nexport const value = 1;\n=======\nexport const value = 2;\n>>>>>>> REPLACE\n');
  expect(await readFile(join(root, "-odd.ts"), "utf8")).toContain("value = 2");
  await runNekocli(["write", "--", "--limit"], root, async () => "--files\n");
  expect((await runNekocli(["grep", "--", "--files", "--limit"], root)).text).toContain("1: --files");
  expect((await runNekocli(["find", "*.ts", "--", "."], root)).text).toContain("-odd.ts");
  expect((await runNekocli(["find", "--", "-odd.ts"], root)).text).toContain("-odd.ts");
});
