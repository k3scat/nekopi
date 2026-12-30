import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Pi's documented directory, where Pi keeps an rg of its own. */
function defaultAgentDir(): string {
  const value = process.env.PI_CODING_AGENT_DIR;
  if (!value) return join(homedir(), ".pi", "agent");
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value.startsWith("file://") ? fileURLToPath(value) : value;
}

/** Use an existing Pi-managed binary or PATH; never download or import private Pi APIs. */
export async function resolveRipgrep(agentDir?: string, searchPath = process.env.PATH ?? "", cwd = process.cwd()): Promise<string> {
  agentDir ??= defaultAgentDir();
  const binary = process.platform === "win32" ? "rg.exe" : "rg";
  const candidates = [join(agentDir, "bin", binary), ...searchPath.split(delimiter).map(directory => resolve(cwd, directory, binary))];
  for (const candidate of candidates) {
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  throw new Error("ripgrep (rg) is not installed, and grep and find need it. See https://github.com/BurntSushi/ripgrep#installation");
}
