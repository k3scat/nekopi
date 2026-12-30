/** Build `nek.tgz`: nek alone, without dependencies, for install.sh or `npm install --global`. */
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import manifest from "../package.json";
import { GRAMMARS } from "../src/tools/syntax/languages.ts";

const root = new URL("..", import.meta.url);
const modules = new URL("node_modules/", root), output = new URL("build/package/", root);
const path = (name: string, base: URL) => fileURLToPath(new URL(name, base));

await rm(output, { recursive: true, force: true });
await mkdir(new URL("wasm/", output), { recursive: true });

const result = await Bun.build({
  entrypoints: [path("bin/nekocli.mjs", root)],
  outdir: fileURLToPath(output),
  naming: { entry: "nek.mjs" },
  target: "node",
  // Only a NekoPi session reaches the one call into Pi, which scales images.
  external: ["@earendil-works/*"],
  splitting: true,
  minify: { whitespace: true, syntax: true },
});
if (!result.success) throw new AggregateError(result.logs, "nek build failed.");

await cp(path("web-tree-sitter/tree-sitter.wasm", modules), path("wasm/tree-sitter.wasm", output));
await Promise.all(GRAMMARS.map(name => `tree-sitter-${name}.wasm`)
  .map(file => cp(path(`@vscode/tree-sitter-wasm/wasm/${file}`, modules), path(`wasm/${file}`, output))));

const licenses = await Promise.all(["diff", "web-tree-sitter", "@vscode/tree-sitter-wasm"].map(async name =>
  `${name}\n\n${await readFile(path(`${name}/LICENSE`, modules), "utf8")}`));
await writeFile(new URL("THIRD-PARTY-LICENSES", output), licenses.join("\n\n"));
await Promise.all(["LICENSE", "README.md"].map(file => cp(path(file, root), path(file, output))));

const { version, license, repository, homepage } = manifest;
await writeFile(new URL("package.json", output), `${JSON.stringify({
  name: "@k3scat/nek", version, license,
  description: "Search, read and patch source from the shell, for coding agents.",
  repository, homepage, type: "module", bin: { nek: "nek.mjs" }, engines: { node: ">=22" },
}, null, 2)}\n`);

await promisify(execFile)("tar", ["-czf", path("nek.tgz", root), "-C", path("build/", root), "package"]);
console.error("Built nek.tgz.");
