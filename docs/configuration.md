# Configuration

Pi owns models, credentials, sessions, themes and keybindings. Use its `/login`,
`/model` and `/settings` commands for those. NekoPi's settings live separately:

1. Built-in defaults.
2. `<agent directory>/nekopi.json`, normally `~/.pi/agent/nekopi.json`.
3. `.pi/nekopi.json` in the working directory, only after Pi trusts that project.

`PI_CODING_AGENT_DIR` changes the agent directory. Files are strict JSON, limited
to 64 KiB. Unknown keys and invalid values are rejected. Sections merge by field;
a supplied `languageServers.servers` map replaces the lower-precedence map.
Use `/reload` after changing settings.

## Settings

| Setting | Default | Effect |
| --- | --- | --- |
| `nekocli.enabled` | `true` | Source operations through `nek`; the agent gets `bash` instead of separate source tools |
| `languageServers.enabled` | `true` | Allow an installed language server or project compiler to start when needed |
| `languageServers.servers` | — | Server recipe overrides; see below |
| `diagnostics.enabled` | `false` | Before/after file diagnostics on native edit and write tools in trusted projects |

Missing values keep their defaults. The former `web` and `image` sections are
retired and rejected; web search and image generation moved to the standalone
[`oai` CLI](https://github.com/Nya-Foundation/oai-cli), which the agent can run
through Bash like any other installed command.

`nekocli.enabled: false` keeps separate native source tools, with NekoPi's read
and edit feedback. The same fallback is used when the `nek` launcher is missing.
User tool overrides and explicit SDK tool selections take priority.

`diagnostics.enabled` only works in native-tool mode and also needs
`languageServers.enabled`. In default shell mode it produces a notice, not a
diagnostic report. Bash edits are not observed. Diagnostics cover the changed
file, not the project or tests, and may include pre-existing errors. A failed
query does not undo the edit.

## Personality

`PERSONA.md` replaces the default opening identity, not the rest of the generated
system prompt. It does not change tools, permissions, workflow rules, skills,
`AGENTS.md` context, or `APPEND_SYSTEM.md` content. Character instructions can
still affect model behavior, so keep the file consistent with your work rules.

1. The global file is `<agent directory>/PERSONA.md`, normally
   `~/.pi/agent/PERSONA.md`. `PI_CODING_AGENT_DIR` changes this location.
2. In trusted projects, NekoPi searches from the working directory up to the
   filesystem root. The nearest `PERSONA.md` replaces the global persona.
3. Project personas are not read in untrusted projects. Revoking trust uses the
   global persona on the next request. After granting trust, use `/reload`.
4. An empty selected file keeps the default identity. An empty project file
   therefore disables a global persona for that project.
5. `SYSTEM.md`, `--system-prompt`, and custom system prompts from extensions take
   priority. Persona files are not read for these prompt replacements.

Files must be regular UTF-8 files of at most 64 KiB. Invalid active files produce
an error and stop the request before it reaches the model. Persona contents are
loaded on the first request or prompt inspection and kept until `/reload`.
Reload after editing, creating, or deleting a file. There is no file watcher,
additional CLI command, or JSON setting. `/nekopi prompt` shows the persona in
the existing prompt viewer; edits in that viewer are still discarded.

## Language servers

Normal `nek` search and reading use ripgrep and tree-sitter, not a language server.
`nekopi lsp` reports detection; it does not start a semantic query. Servers are
started on demand for diagnostics. NekoPi does not install them during a task.

Automatic diagnostics require a trusted project, even when enabled in user
settings. Otherwise native edits and writes continue without starting a server
or loading the project's TypeScript compiler. Trust the project and reload to
enable diagnostics. Revoking trust stops diagnostics at the next use and closes
the existing semantic layer. Server detection with `nekopi lsp` does not execute
servers and remains available in untrusted projects.

Discovery checks `PATH`, ancestor project binaries and common user locations.
Built-in recipes cover TypeScript/TSX/JavaScript, Python, Go, Rust, C/C++, Java
and shell. TypeScript/JavaScript can fall back to the project's own TypeScript
server. Missing or failed servers leave source commands available.

```json
{
  "languageServers": {
    "servers": {
      "go": { "command": "/opt/bin/gopls", "args": ["-rpc.trace"] },
      "zig": { "command": "zls", "extensions": [".zig"] }
    }
  }
}
```

An override accepts `command`, `args`, `rootMarkers`, `extensions` and
`initializationOptions`. Unspecified fields use the built-in recipe, when one
exists. Arguments replace the recipe's arguments. A language without a recipe
needs a command; extensions associate its files with that language. These are
programs running with your permissions, not sandboxed plugins.

Provision servers yourself, or inspect the pinned installer before using it:

```sh
sh scripts/install-servers.sh                 # report installed servers
sh scripts/install-servers.sh --print all     # print commands only
sh scripts/install-servers.sh python go       # install these
```

## Inspect and troubleshoot

| Command | Shows |
| --- | --- |
| `nekopi doctor` | Runtime, launcher, ripgrep, grammars, settings and server checks |
| `nekopi inspect` | Effective NekoPi settings, sources and field origins |
| `nekopi inspect --trust-project` | Include project settings for this inspection; does not grant Pi trust |
| `nekopi lsp` | Server detection and installation hints, without a provider login |
| `nekopi dashboard --open` | Local usage dashboard for every Pi session; see [Usage dashboard](#usage-dashboard) |
| `/nekopi config` | Effective configuration in a session |
| `/nekopi lsp` | Server detection in the current workspace |
| `/nekopi prompt` | The assembled system prompt |

`/nekopi` defaults to `config`. These session commands use Pi's editor as a
viewer; edits in that viewer are discarded. `doctor` returns nonzero for missing
required parts, but does not test provider logins or make generation requests.

Retired sections (`sourceTools`, `delegation`, `codeIntelligence`, `output`,
`web`, `image`, `telemetry`) are rejected with migration guidance. Use
`languageServers` instead of `codeIntelligence`, the
[`oai` CLI](https://github.com/Nya-Foundation/oai-cli) instead of `web` and
`image`, and `nekopi dashboard` instead of `telemetry`; the others have no
current counterpart.

## Usage dashboard

```sh
nekopi dashboard --open
```

Serves a page at `http://127.0.0.1:4747` with, per session: cost, requests,
input/output/reasoning tokens, cache read and write, cache hit rate, output
tokens per second, tool calls by tool, tool and request errors, and a
per-request timeline. The overview groups the same figures by day, model and
project. An open session refreshes every two seconds; Live pauses it.

It reads Pi's session files, so it covers plain Pi sessions as well as NekoPi's,
and there is nothing to enable: `<agent directory>/sessions/`, plus a custom
directory from `PI_CODING_AGENT_SESSION_DIR` or Pi's `sessionDir` setting.
`--dir DIR` reads other directories instead, `--agent-dir DIR` another agent
directory, and `--port N` another port (`0` picks a free one). It writes nothing.

Each file is parsed once and then only from the bytes appended since, and
unchanged answers are a `304`, so leaving the page open costs little.

Figures are Pi's. Cost is provider-billed where the provider reports it,
otherwise Pi's catalog estimate, and zero for providers without prices. Some
providers do not report cache writes, so zero can mean "not reported". Cache
hit is cache read over all prompt tokens. Tokens per second is output over the
whole request, including time to the first token. Usage outside requests, such
as cache warming and compaction, counts toward cost and is listed separately.

The server listens on 127.0.0.1 and refuses requests for any other host name.
The page shows metrics and each session's first prompt as its title, never the
conversation; session files themselves do contain it.

## Local data

Reading an image uses a temporary sidecar consumed by the session; closing
the session cleans up its image bridge. [Tool limits](tools.md#read) still apply.

## Appearance

The standalone `nekopi` launcher replaces Pi's startup logo and key-hint block
with one line: `NekoPi <version> / Pi <version>`. It uses Pi's theme colors and
leaves the footer, terminal title, dialogs and other Pi UI alone. `/help` still
lists Pi's commands and shortcuts.

This uses the public `ctx.ui.setHeader()` extension hook, not modified dependency
files. Loading NekoPi into an existing Pi session leaves the header alone. Other
UI extensions can replace the header in extension order.

To hide the startup header and resource listing, set `"quietStartup": true` in
**Pi's `settings.json`**, not `nekopi.json`. Pi's `--verbose` overrides that quiet
startup for the standalone header. NekoPi does not rewrite your Pi settings.
