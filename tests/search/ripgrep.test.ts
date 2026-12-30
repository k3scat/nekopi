import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { resolveRipgrep } from "../../src/tools/search/ripgrep.ts";
import { workspaces } from "../helpers/workspace.ts";

const workspace = workspaces("ripgrep");
afterEach(workspace.cleanup);

test("nek finds the rg that Pi keeps, wherever Pi's directory is", async () => {
  const root = await workspace.make();
  const binary = process.platform === "win32" ? "rg.exe" : "rg";
  await mkdir(join(root, "agent", "bin"), { recursive: true });
  await writeFile(join(root, "agent", "bin", binary), "#!/bin/sh\nexit 0\n");
  await chmod(join(root, "agent", "bin", binary), 0o755);
  const before = process.env.PI_CODING_AGENT_DIR;
  try {
    for (const directory of [join(root, "agent"), relative(process.cwd(), join(root, "agent")),
      `~/${relative(homedir(), join(root, "agent"))}`, pathToFileURL(join(root, "agent")).href]) {
      process.env.PI_CODING_AGENT_DIR = directory;
      expect(await resolveRipgrep(undefined, "")).toBe(join(getAgentDir(), "bin", binary));
    }
    delete process.env.PI_CODING_AGENT_DIR;
    expect(getAgentDir()).toBe(join(homedir(), ".pi", "agent"));
  } finally {
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
  }
});
