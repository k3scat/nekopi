import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNekocli } from "../../src/nekocli.ts";

let cwd = "";
const bodies = async (...args: string[]) => (await runNekocli(["grep", "--bodies", ...args], cwd)).text;
beforeEach(async () => { cwd = await mkdtemp(join(tmpdir(), "nekocli-bodies-")); });
afterEach(async () => { await rm(cwd, { recursive: true, force: true }); });

test("a matching function is shown once and whole, and a match outside any stays a line", async () => {
  const method = "  run() {\n    const one = needle();\n    return () => needle(one);\n  }";
  await writeFile(join(cwd, "a.ts"), `import { needle } from "./b";\n\nclass Box {\n${method}\n  other() {}\n}\n`);
  expect(await bodies("needle", "a.ts"))
    .toBe(`a.ts\n  1: import { needle } from "./b";\n\na.ts --lines 4-7 [method run]\n${method}`);
  await writeFile(join(cwd, "notes.md"), "a needle\n");
  expect(await bodies("needle", "notes.md")).toBe("notes.md\n  1: a needle");
  expect(await bodies("absent")).toBe("No matches found.");
});

test("a long function shows its matches, and what does not fit is listed for read", async () => {
  await writeFile(join(cwd, "long.ts"), `function long() {\n${"  step();\n".repeat(120)}  needle();\n}\n`);
  expect(await bodies("needle", "long.ts")).toBe("long.ts --lines 1-123 [function long] has 123 lines. Its matches:\n  122:   needle();");

  const wide = Array.from({ length: 60 }, (_, index) =>
    `function f${index}() {\n${`  // ${"x".repeat(60)}\n`.repeat(10)}  needle();\n}\n`).join("");
  await writeFile(join(cwd, "wide.ts"), wide);
  const text = await bodies("needle", "wide.ts");
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16 * 1024);
  expect(text).toContain("wide.ts --lines 1-13 [function f0]\nfunction f0() {");
  const listed = /^wide\.ts (--lines) (\d+-\d+) \[function (f\d+)\]$/gmu;
  const last = [...text.slice(text.indexOf("Output limit:")).matchAll(listed)].at(-1)!;
  expect(text).toMatch(/and \d+ more/u);
  expect((await runNekocli(["read", "wide.ts", last[1]!, last[2]!], cwd)).text).toContain(`function ${last[3]}() {`);
});
