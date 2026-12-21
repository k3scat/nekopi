import { cp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

async function runBuild(args: string[]): Promise<void> {
  const usage = "Usage: bun run build [--help]";
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(`${usage}\nReplace generated dist files and build the CLI and extension.`);
    return;
  }
  if (args.length) throw new Error(usage);

  const root = new URL("..", import.meta.url);
  const output = new URL("dist/", root);
  // dist contains generated files only. Remove obsolete entry points before building.
  await rm(output, { recursive: true, force: true });
  let artifacts = 0;
  // Build SDK hosts separately: Bun 1.2 duplicates exports when their static
  // modules are shared with lazy CLI modules. Keep the update bootstrap isolated.
  for (const entries of [["src/cli-main.ts", "src/index.ts"], ["src/cli.ts"], ["src/nekocli.ts"], ["src/dashboard-server.ts"]]) {
    const result = await Bun.build({
      entrypoints: entries.map(path => fileURLToPath(new URL(path, root))),
      outdir: fileURLToPath(output),
      target: "node",
      packages: "external",
      splitting: entries[0] === "src/nekocli.ts",
      sourcemap: "external",
    });
    if (!result.success) throw new AggregateError(result.logs, "NekoPi build failed.");
    artifacts += result.outputs.length;
  }
  // The dashboard UI is a static export; the zero-dependency server ships it from dist.
  const next = Bun.spawn([fileURLToPath(new URL("node_modules/.bin/next", root)), "build", "dashboard"], {
    cwd: fileURLToPath(root), stdout: "ignore", stderr: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  });
  if (await next.exited !== 0) throw new Error("Dashboard build failed.");
  await cp(fileURLToPath(new URL("dashboard/out", root)), fileURLToPath(new URL("dashboard", output)), { recursive: true });
  console.error(`Built ${artifacts} artifacts and the dashboard in dist/.`);
}

if (import.meta.main) await runBuild(process.argv.slice(2));
