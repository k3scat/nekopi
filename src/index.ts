import { getAgentDir, getPackageDir, type BeforeAgentStartEvent, type ExtensionAPI, type ExtensionContext, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { loadConfig, type LoadedConfig } from "./config.ts";
import { disposeSyntax } from "./tools/syntax/parser.ts";
import { nativeBashFeedback } from "./tools/bash/feedback.ts";
import { activateImageBridge, deactivateImageBridge, imageFeedback } from "./tools/bash/image-bridge.ts";
import { readPreviewFeedback } from "./tools/bash/read-preview.ts";
import { exposeOnPath, launcher } from "./tools/launcher.ts";
import { COMPLETION_GUIDELINES, NEKOCLI_GUIDANCE, PI_ENVIRONMENT_RULE, piDocsSection } from "./prompt.ts";
import { loadPersonas, personaMessages, previewPersona, type Personas } from "./persona.ts";

/** Models sometimes pass milliseconds; Pi's timeout is in seconds. */
const MAX_NATIVE_BASH_TIMEOUT_SECONDS = 1_000;

interface SessionState {
  loaded: LoadedConfig;
  personas?: Promise<Personas>;
  promptOptions?: BeforeAgentStartEvent["systemPromptOptions"];
  preamble?: string;
  imageMarkers: Set<string>;
  imageBridgeActive: boolean;
  /** Effective shell mode, after launcher and tool-override checks. */
  shell: boolean;
}

/** Compose policies with public Pi APIs. The host retains tools, prompts and providers. */
export function createNekopiExtension(options: { agentDir?: string;
  /** Disable default completion rules for controlled SDK hosts. */
  completionGuidance?: boolean;
  /** Override launcher detection, including tests of the fallback to Pi's tools. */
  resolveLauncher?: typeof launcher } = {}): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const agentDir = options.agentDir ?? getAgentDir();
    let state: SessionState | undefined;
    let initialization: Promise<SessionState> | undefined;

    function isNativeBash(): boolean {
      const tool = pi.getAllTools().find(tool => tool.name === "bash");
      return tool?.sourceInfo.source === "builtin" && tool.sourceInfo.path === "builtin:bash";
    }

    async function personaFor(current: SessionState, ctx: ExtensionContext): Promise<string | undefined> {
      current.personas ??= loadPersonas({ cwd: ctx.cwd, agentDir, trustedProject: ctx.isProjectTrusted() });
      const personas = await current.personas;
      return ctx.isProjectTrusted() ? personas.project ?? personas.global : personas.global;
    }

    function initialize(ctx: ExtensionContext): Promise<SessionState> {
      initialization ??= (async () => {
        const loaded = await loadConfig({ cwd: ctx.cwd, agentDir, trustedProject: ctx.isProjectTrusted() });
        // Keep tool selection and prompt guidance in sync if the launcher is missing.
        let shell = loaded.config.nekocli.enabled;
        if (shell) {
          const found = await (options.resolveLauncher ?? launcher)();
          if (found) exposeOnPath(found.directory);
          else {
            shell = false;
            if (ctx.hasUI) {
              ctx.ui.notify("nekopi: nekocli could not be found or has not been built;"
                + " using Pi's own tools instead. Run 'bun run build' in the nekopi checkout.", "warning");
            }
          }
        }
        state = { loaded, imageMarkers: new Set(), imageBridgeActive: false, shell };
        return state;
      })();
      return initialization;
    }

    async function close(): Promise<void> {
      const current = state;
      state = undefined;
      initialization = undefined;
      if (!current) return;
      if (current.imageBridgeActive) await deactivateImageBridge();
      disposeSyntax();
    }

    pi.on("session_start", async (_event, ctx) => {
      await close();
      await initialize(ctx);
    });
    pi.on("session_shutdown", close);
    pi.on("resources_discover", async (_event, ctx) => {
      // Pi emits this after startup handlers, when user and SDK overrides are available.
      const current = await initialize(ctx);
      const tools = new Map(pi.getAllTools().map(tool => [tool.name, tool]));
      const isNative = (name: string) => tools.get(name)?.sourceInfo.source === "builtin"
        && tools.get(name)?.sourceInfo.path === `builtin:${name}`;
      // Without an active, built-in Bash tool, Pi keeps its own tools.
      if (!pi.getActiveTools().includes("bash") || !isNative("bash")) current.shell = false;
      if (!current.shell) return;
      if (!current.imageBridgeActive) {
        activateImageBridge();
        current.imageBridgeActive = true;
      }
      // Everything nek covers is deselected, so its schema is not sent. A host's own tool stays.
      const covered = new Set(["grep", "find", "read", "edit", "write", "ls"]);
      pi.setActiveTools(pi.getActiveTools().filter(name => !covered.has(name) || !isNative(name)));
    });

    pi.on("before_agent_start", event => {
      const prompt = event.systemPromptOptions;
      if (state) state.promptOptions = prompt;
      // Custom system prompts belong to the host.
      if (prompt.customPrompt || prompt.forceSystemPrompt !== undefined) return;
      if (state) state.preamble = event.systemPrompt.split("\n\n<", 1)[0];
      // Keep Pi-specific help out of ordinary coding context.
      prompt.sections.docs ??= piDocsSection(getPackageDir());
      if (state?.shell) prompt.sections.nekocli ??= NEKOCLI_GUIDANCE;
      for (const [tool, rules] of Object.entries(prompt.toolGuidelines)) {
        const kept = rules.filter(rule => rule !== PI_ENVIRONMENT_RULE);
        if (kept.length !== rules.length) prompt.toolGuidelines[tool] = kept;
      }
      if (options.completionGuidance === false) return;
      for (const rule of COMPLETION_GUIDELINES) {
        if (!prompt.promptGuidelines.includes(rule)) prompt.promptGuidelines.push(rule);
      }
    });

    pi.on("context_with_system", async (event, ctx) => {
      const current = state;
      const prompt = current?.promptOptions;
      // Check after all start handlers, including later host prompt replacements.
      if (!current || !prompt || !current.preamble || prompt.customPrompt || prompt.forceSystemPrompt !== undefined) return;
      let persona: string | undefined;
      try {
        persona = await personaFor(current, ctx);
      } catch (error) {
        ctx.abort();
        throw error;
      }
      if (state !== current || !persona) return;
      return { messages: personaMessages(event.messages, persona, current.preamble) };
    });

    pi.on("tool_call", event => {
      if (event.toolName !== "bash" || typeof event.input.timeout !== "number"
        || event.input.timeout <= MAX_NATIVE_BASH_TIMEOUT_SECONDS) return;
      if (!isNativeBash()) return;
      event.input.timeout = MAX_NATIVE_BASH_TIMEOUT_SECONDS;
    });

    pi.on("tool_result", async (event, ctx) => {
      if (event.toolName !== "bash") return undefined;
      if (!isNativeBash()) return undefined;
      let feedback = await nativeBashFeedback(event, ctx.cwd);
      const current = state;
      if (!current?.shell) return feedback;
      const preview = await readPreviewFeedback({ ...event, ...feedback });
      if (preview) feedback = { ...feedback, ...preview };
      const bridged = await imageFeedback({ ...event, ...feedback }, ctx, current.imageMarkers);
      return bridged ? { ...feedback, ...bridged } : feedback;
    });

    pi.registerCommand("nekopi", {
      description: "Inspect nekopi configuration or the effective prompt",
      async handler(args, ctx) {
        if (!ctx.hasUI) throw new Error("/nekopi requires an interactive or RPC UI. Use 'nekopi inspect' for configuration in a shell.");
        const command = args.trim() || "config";
        if (!["config", "prompt"].includes(command)) {
          ctx.ui.notify("Usage: /nekopi config|prompt", "warning");
          return;
        }
        const current = await initialize(ctx);
        let persona: string | undefined;
        if (command === "prompt") {
          const prompt = ctx.getSystemPromptOptions();
          if (!prompt.customPrompt && prompt.forceSystemPrompt === undefined
            && !current.promptOptions?.customPrompt && current.promptOptions?.forceSystemPrompt === undefined) {
            persona = await personaFor(current, ctx);
          }
        }
        const text = command === "prompt" ? previewPersona(ctx.getSystemPrompt(), persona)
          : JSON.stringify(current.loaded, null, 2);
        await ctx.ui.editor(`NekoPi ${command}`, text);
      },
    });
  };
}

export default createNekopiExtension();
