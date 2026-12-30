import { execFileSync } from "node:child_process";
import { join } from "node:path";

// `nek` limits its output and shows images differently inside Claude Code, where these tests may run.
delete process.env.CLAUDECODE;

/** Run the built launcher as Claude Code would, but with pipes, so that the test's own output does not count. */
export function nekInClaudeCode(cwd: string, args: string[]): string {
  return execFileSync("node", [join(import.meta.dir, "../../bin/nekocli.mjs"), ...args],
    { cwd, encoding: "utf8", env: { ...process.env, CLAUDECODE: "1" }, maxBuffer: 1024 * 1024 });
}
