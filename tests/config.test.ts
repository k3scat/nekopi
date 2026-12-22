import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.ts";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "nekopi-config-"));
  roots.push(root);
  const agentDir = path.join(root, "agent");
  const cwd = path.join(root, "repo");
  await Promise.all([mkdir(agentDir), mkdir(path.join(cwd, ".pi"), { recursive: true })]);
  return { agentDir, cwd };
}

test("only trusted project configuration overrides user values, with origins", async () => {
  const dirs = await fixture();
  await writeFile(path.join(dirs.agentDir, "nekopi.json"), JSON.stringify({ nekocli: { enabled: false } }));
  await writeFile(path.join(dirs.cwd, ".pi/nekopi.json"), JSON.stringify({ nekocli: { enabled: true } }));
  const untrusted = await loadConfig({ ...dirs, trustedProject: false });
  expect(untrusted.config.nekocli.enabled).toBe(false);
  expect(untrusted.origins["nekocli.enabled"]).toBe("user");
  expect(untrusted.sources.project.status).toBe("untrusted");
  const trusted = await loadConfig({ ...dirs, trustedProject: true });
  expect(trusted.config.nekocli.enabled).toBe(true);
  expect(trusted.origins["nekocli.enabled"]).toBe("project");
});

test("invalid untrusted project data is never parsed", async () => {
  const dirs = await fixture();
  await writeFile(path.join(dirs.cwd, ".pi/nekopi.json"), "broken JSON");
  const loaded = await loadConfig({ ...dirs, trustedProject: false });
  expect(loaded.config.nekocli.enabled).toBe(true);
  expect(loaded.origins["nekocli.enabled"]).toBe("default");
  await expect(loadConfig({ ...dirs, trustedProject: true })).rejects.toThrow("invalid JSON");
});

test("rejects typos, invalid limits and prototype keys without coercion", async () => {
  const dirs = await fixture();
  for (const value of ['{"nekocl":{}}', '{"__proto__":{}}', '{"nekocli":{"enabled":"true"}}',
    '{"nekocli":{"enabled":1}}', '{"nekocli":{"enable":true}}']) {
    await writeFile(path.join(dirs.agentDir, "nekopi.json"), value);
    await expect(loadConfig({ ...dirs, trustedProject: true })).rejects.toThrow();
  }
});

test("the example configuration loads", async () => {
  const dirs = await fixture();
  await copyFile(path.join(import.meta.dir, "../nekopi.example.json"), path.join(dirs.agentDir, "nekopi.json"));
  expect((await loadConfig({ ...dirs, trustedProject: false })).sources.user.status).toBe("loaded");
});

for (const [section, message] of [["sourceTools", "there is no mode to select"], ["delegation", "nekopi-lab"],
  ["codeIntelligence", "tree-sitter"], ["output", "delegation previews"],
  ["languageServers", "type checker"], ["diagnostics", "type checker"], ["web", "oai-cli"], ["image", "oai-cli"],
  ["telemetry", "nekopi dashboard"]] as const) {
  test(`retired ${section} configuration gives an explicit migration error`, async () => {
    const dirs = await fixture();
    await writeFile(path.join(dirs.cwd, ".pi/nekopi.json"), JSON.stringify({ [section]: { enabled: true } }));
    await expect(loadConfig({ ...dirs, trustedProject: false })).resolves.toBeDefined();
    await expect(loadConfig({ ...dirs, trustedProject: true })).rejects.toThrow(message);
  });
}
