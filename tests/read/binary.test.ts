import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNekocli } from "../../src/nekocli.ts";
import { nekInClaudeCode } from "../helpers/environment.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const VARIABLES = ["NEKOPI_IMAGE_BRIDGE_KEY", "NEKOPI_IMAGE_BRIDGE_DIR"];
const saved = VARIABLES.map(name => [name, process.env[name]] as const);
let cwd = "";

beforeEach(async () => {
  for (const name of VARIABLES) delete process.env[name];
  cwd = await mkdtemp(join(tmpdir(), "nekocli-binary-"));
  await writeFile(join(cwd, "a.png"), Buffer.from(PNG, "base64"));
});
afterEach(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(cwd, { recursive: true, force: true });
});

test("an image is a bare data URI under Claude Code and an error where nothing can show it", async () => {
  await expect(runNekocli(["read", "a.png"], cwd)).rejects.toThrow("a.png is an image");
  expect(nekInClaudeCode(cwd, ["read", "a.png"])).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/]+=*\n$/u);
});

test("read refuses PDFs and other binary files, whole or by line", async () => {
  await writeFile(join(cwd, "a.pdf"), Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 10])]));
  await writeFile(join(cwd, "a.bin"), Buffer.from([1, 2, 0, 3, 10]));
  await writeFile(join(cwd, "latin1.txt"), Buffer.from("caf\xe9\n", "latin1"));
  for (const range of [[], ["--lines", "1-1"]]) {
    await expect(runNekocli(["read", "a.pdf", ...range], cwd)).rejects.toThrow("pdftotext");
    await expect(runNekocli(["read", "a.bin", ...range], cwd)).rejects.toThrow("binary file");
    expect((await runNekocli(["read", "latin1.txt", ...range], cwd)).text).toContain("\ncaf");
  }
});
