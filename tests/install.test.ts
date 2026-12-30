import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NEKOCLI_GUIDANCE } from "../src/prompt.ts";
import { COMMAND_NAMES } from "../src/tools/commands.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
let home = "";
beforeAll(async () => { home = await mkdtemp(join(tmpdir(), "nek install ")); });
afterAll(async () => { await rm(home, { recursive: true, force: true }); });

const install = (env: Record<string, string> = {}) => spawnSync("sh", [join(root, "install.sh"), join(root, "nek.tgz")],
  { encoding: "utf8", env: { ...process.env, HOME: home, ...env } });

test.skipIf(process.platform === "win32")("install.sh gives a nek that runs every command without Pi or dependencies", async () => {
  // The second run is an update.
  for (let round = 0; round < 2; round++) {
    const { status, stdout, stderr } = install();
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(stdout).toContain(`Installed nek`);
    expect(stdout).toContain(`export PATH="${home}/.local/bin:$PATH"`);
  }
  const cwd = join(home, "project");
  await mkdir(cwd);
  await writeFile(join(cwd, "a.ts"), "export function one() {\n  return 1;\n}\n");
  const nek = (args: string[], input = "") => {
    const { status, stdout, stderr } = spawnSync(join(home, ".local/bin/nek"), args, { cwd, input, encoding: "utf8" });
    expect({ args, status, stderr }).toEqual({ args, status: 0, stderr: "" });
    return stdout;
  };
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  expect(nek(["--version"])).toBe(`${version}\n`);
  expect(nek(["--guide"])).toContain(NEKOCLI_GUIDANCE);
  const calls: Record<string, () => string> = {
    // The symbol and label prove that the bundled grammars load.
    read: () => nek(["read", "--symbol", "one"]),
    grep: () => nek(["grep", "return"]),
    find: () => nek(["find", "*.ts"]),
    patch: () => nek(["patch"], "--- a/a.ts\n+++ b/a.ts\n@@\n-  return 1;\n+  return 2;\n"),
    edit: () => nek(["edit", "a.ts"], "<<<<<<< SEARCH\n  return 2;\n=======\n  return 3;\n>>>>>>> REPLACE\n"),
    write: () => nek(["write", "b.ts"], "export {};\n"),
  };
  expect(Object.keys(calls).sort()).toEqual([...COMMAND_NAMES].sort());
  expect(calls.read!()).toContain("export function one() {\n  return 1;\n}");
  expect(calls.grep!()).toContain("[function one]\n  2:   return 1;");
  expect(calls.find!()).toBe("a.ts\n");
  for (const name of ["patch", "edit", "write"]) calls[name]!();
  expect(await readFile(join(cwd, "a.ts"), "utf8")).toContain("return 3;");
  expect(nek(["find", "*.ts"]).split("\n").sort()).toEqual(["", "a.ts", "b.ts"]);
}, 30_000);

test.skipIf(process.platform === "win32")("install.sh leaves files it does not own alone", async () => {
  const other = join(home, "other");
  await mkdir(join(other, "bin"), { recursive: true });
  await writeFile(join(other, "bin/nek"), "mine\n");
  const taken = install({ NEK_HOME: join(other, "nek"), NEK_BIN: join(other, "bin") });
  expect(taken.status).toBe(1);
  expect(taken.stderr).toContain("belongs to something else");
  expect(await readFile(join(other, "bin/nek"), "utf8")).toBe("mine\n");
  const folder = install({ NEK_HOME: other, NEK_BIN: join(home, "bin") });
  expect(folder.stderr).toContain("is not a nek install");
  expect((await lstat(join(other, "bin/nek"))).isFile()).toBe(true);

  const custom = install({ NEK_HOME: join(home, "opt/nek"), NEK_BIN: join(home, "bin") });
  expect(custom.status).toBe(0);
  expect(await readlink(join(home, "bin/nek"))).toBe(join(home, "opt/nek/nek.mjs"));
});
