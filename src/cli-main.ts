import { getAgentDir, main, parseArgs, VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import manifest from "../package.json";
import { loadConfig } from "./config.ts";
import { runSetup } from "./setup.ts";
import nekopiExtension from "./index.ts";
import { createBrandingExtension } from "./branding.ts";

const inspectHelp = "Usage: nekopi inspect [--trust-project]\nShow effective settings and their sources. Project settings require explicit trust.";
const doctorHelp = "Usage: nekopi doctor [--trust-project]\nCheck this machine for everything a session needs, and name the fix for what is missing.";

export async function runMainCli(args: string[]): Promise<void> {
  try {
    if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) {
      console.log(`NekoPi ${manifest.version} (Pi ${PI_VERSION})`);
      return;
    }
    if (args[0] === "inspect") {
      const options = args.slice(1);
      if (options.some(arg => !["--trust-project", "--help", "-h"].includes(arg))) {
        throw new Error(inspectHelp);
      }
      if (options.includes("--help") || options.includes("-h")) { console.log(inspectHelp); return; }
      const loaded = await loadConfig({
        cwd: process.cwd(), agentDir: getAgentDir(), trustedProject: args.includes("--trust-project"),
      });
      console.log(JSON.stringify({ version: manifest.version, piVersion: PI_VERSION, ...loaded }, null, 2));
      return;
    }
    if (args[0] === "doctor") {
      const options = args.slice(1);
      if (options.some(arg => !["--trust-project", "--help", "-h"].includes(arg))) throw new Error(doctorHelp);
      if (options.includes("--help") || options.includes("-h")) { console.log(doctorHelp); return; }
      if (!await runSetup(process.cwd(), getAgentDir(), options.includes("--trust-project"))) process.exitCode = 1;
      return;
    }
    if (args.includes("--help") || args.includes("-h")) {
      console.log(`NekoPi ${manifest.version} (Pi ${PI_VERSION})\n\nLocal commands:\n  nekopi update                    Update this global npm installation.\n  nekopi inspect [--trust-project]  Show effective settings and their sources.\n  nekopi dashboard [--open]         Serve the local session usage dashboard.\n  nekopi doctor [--trust-project]   Check this machine for what a session needs.\n\nSession commands:\n  /nekopi config|prompt             Inspect the current session.\n\nNekoPi overrides Pi's update command; see nekopi update --help.\nPi commands and options follow:\n`);
    }
    const parsed = parseArgs(args);
    await main(args, { extensionFactories: parsed.noExtensions ? []
      : [{ name: "nekopi", replaceable: true, factory: nekopiExtension },
        { name: "nekopi-branding", factory: createBrandingExtension({ verbose: parsed.verbose }) }] });
  } catch (error) {
    console.error(`nekopi: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
