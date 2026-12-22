import { readFile } from "node:fs/promises";
import path from "node:path";

interface NekopiConfig {
  nekocli: { enabled: boolean };
}

const DEFAULT_CONFIG: Readonly<NekopiConfig> = {
  // Fall back to native tools if the CLI is disabled or unavailable.
  nekocli: { enabled: true },
};

type ConfigSection = keyof NekopiConfig;
type ConfigPatch = { [K in ConfigSection]?: Partial<NekopiConfig[K]> };

export interface LoadedConfig {
  config: NekopiConfig;
  sources: {
    user: { path: string; status: "loaded" | "missing" };
    project: { path: string; status: "loaded" | "missing" | "untrusted" };
  };
  origins: Record<string, "default" | "user" | "project">;
}

const retired: Record<string, string> = {
  sourceTools: "'sourceTools' is retired. Nekopi has one source tool set; there is no mode to select.",
  delegation: "'delegation' is retired. Review workers moved to the nekopi-lab repository.",
  codeIntelligence: "'codeIntelligence' is retired. Source commands use tree-sitter, which has no setting.",
  output: "'output' is retired. It bounded delegation previews, and delegation moved to the nekopi-lab repository.",
  languageServers: "'languageServers' is retired. Run a type checker through Bash instead.",
  diagnostics: "'diagnostics' is retired. Run a type checker through Bash instead.",
  web: "'web' is retired. Web search moved to the standalone oai CLI (npm install -g @k3scat/oai-cli).",
  telemetry: "'telemetry' is retired. Run 'nekopi dashboard' for usage read from Pi's own session files.",
  image: "'image' is retired. Image generation moved to the standalone oai CLI (npm install -g @k3scat/oai-cli).",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateConfig(value: unknown, source: string): ConfigPatch {
  if (!isObject(value)) throw new Error(`${source}: expected a JSON object.`);
  const patch: Record<string, Record<string, unknown>> = {};
  for (const [section, fields] of Object.entries(value)) {
    if (retired[section]) throw new Error(`${source}: ${retired[section]}`);
    if (!Object.hasOwn(DEFAULT_CONFIG, section)) throw new Error(`${source}: unknown section '${section}'.`);
    if (!isObject(fields)) throw new Error(`${source}: '${section}' must be an object.`);
    const defaults = DEFAULT_CONFIG[section as ConfigSection];
    const validated: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(fields)) {
      if (!Object.hasOwn(defaults, key)) throw new Error(`${source}: unknown setting '${section}.${key}'.`);
      if (typeof field !== "boolean") throw new Error(`${source}: '${section}.${key}' must be boolean.`);
      validated[key] = field;
    }
    patch[section] = validated;
  }
  return patch as ConfigPatch;
}

async function readConfig(file: string): Promise<ConfigPatch | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  if (Buffer.byteLength(text) > 65_536) throw new Error(`${file}: configuration exceeds 64 KiB.`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${file}: invalid JSON.`);
  }
  return validateConfig(value, file);
}

export async function loadConfig(options: {
  cwd: string;
  agentDir: string;
  trustedProject: boolean;
}): Promise<LoadedConfig> {
  const userPath = path.join(options.agentDir, "nekopi.json");
  const projectPath = path.join(options.cwd, ".pi", "nekopi.json");
  const [user, project] = await Promise.all([
    readConfig(userPath),
    options.trustedProject ? readConfig(projectPath) : undefined,
  ]);
  const config = structuredClone(DEFAULT_CONFIG);
  const origins: LoadedConfig["origins"] = {};
  for (const section of Object.keys(config) as ConfigSection[]) {
    for (const key of Object.keys(config[section])) origins[`${section}.${key}`] = "default";
    for (const [name, layer] of [["user", user], ["project", project]] as const) {
      if (!layer?.[section]) continue;
      Object.assign(config[section], layer[section]);
      for (const key of Object.keys(layer[section])) origins[`${section}.${key}`] = name;
    }
  }
  return {
    config,
    sources: {
      user: { path: userPath, status: user ? "loaded" : "missing" },
      project: { path: projectPath, status: !options.trustedProject ? "untrusted" : project ? "loaded" : "missing" },
    },
    origins,
  };
}
