# NekoPi

```text
 _   _      _        ____  _
| \ | | ___| | _____|  _ \(_)   /\_/\
|  \| |/ _ \ |/ / _ \ |_) | |  ( o.o )
| |\  |  __/   < (_) |  __/| |   > ^ <
|_| \_|\___|_|\_\___/|_|   |_|
```

Another flavor of [Pi](https://github.com/earendil-works/pi). Same agent loop,
providers, sessions and extensions. A smaller tool surface: `bash`, with source
operations behind `nek`.

```sh
nek grep 'parse|decode' src --context 2
nek read src/parser.ts --symbol parse
nek patch --check < fix.diff
nek patch < fix.diff && npm test
```

Search hits carry declaration labels. Long reads carry a symbol map. Output is
bounded; when it stops short, it says so. The point is less machinery between
the agent and the repository—not a new agent framework.

In one 300-task SWE-bench Multilingual run with `gpt-6-luna:high` (October 2026,
before 1.0.0), NekoPi's estimated model cost was 20% below plain Pi's (95% interval
16–25%). Pass rates were not measurably different: 188 against 185. Results vary by
model and workload.

## Run it

Install a published release with Node **22.19+** and npm:

```sh
npm install --global nekopi
nekopi
```

Install Git and `rg` separately.

### Only the `nek` CLI

To use `nek` in your own shell or from another coding agent, install the same
package and skip `nekopi`:

```sh
npm install --global nekopi
nek --help
```

`nek` needs Git and `rg`, but no login, settings or Pi session. Pi is still
installed as a library, so expect about 200 MB. Run it from the project you are
working on; `edit`, `write` and `patch` only change files inside that directory.

To have another agent use it, add this to its instructions, such as `AGENTS.md` or
`CLAUDE.md`:

```markdown
Use the `nek` CLI on source files instead of rg, cat and sed: `nek grep`, `find`,
`read`, `patch`, `edit` and `write`. Run `nek --help` for arguments. `patch`, `edit`
and `write` read stdin; use a quoted heredoc.
```

`nek read` also shows images in Claude Code, if the command prints nothing else. For
that, add: "To see an image, run `nek read <image>` alone in its Bash call."

### From source

Use Bun **1.2.18** to install and build, Node **22.19+** to launch, and an
installed `rg` for search. The development dependencies pin Pi **1.11.0**.

Maintainers can run the pinned Pi directly with `sh scripts/pi-dev`. The checkout's
`bin` directory does not replace an existing `pi` command.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
node bin/nekopi.mjs doctor
node bin/nekopi.mjs
```

Inside the session: `/login`, then `/model`. NekoPi shares Pi's agent directory,
normally `~/.pi/agent`; `PI_CODING_AGENT_DIR` selects another one. It does not
create a second credential store.

To launch from other repositories, put this checkout's `bin` directory on your
`PATH`. `nek` is made available to the agent's shells automatically.

```sh
export PATH="/absolute/path/to/nekopi/bin:$PATH"
cd /path/to/your/project
nekopi
```

Normal Pi options pass through, including `-p`, `--provider`, `--model` and
`--no-extensions`. The last one disables NekoPi's extension and header too.
For an existing Pi installation, load NekoPi without its launcher:

```sh
pi -e /absolute/path/to/nekopi
```

Do not load two copies of the extension. This mode keeps Pi's own header.

## Updates

For a global npm installation:

```sh
nekopi update
```

This also updates `nek`. It runs `npm install --global nekopi@latest` with the npm beside the running
Node installation, after checking that it owns this copy of NekoPi. It does not
update a separate Pi installation or change NekoPi settings, credentials, or
sessions. npm manages compatible dependencies. Start a new session afterward.

Source checkouts, linked packages, and other installation types receive manual
instructions instead. For source checkouts, pull the desired changes, then run
`bun install --frozen-lockfile --ignore-scripts && bun run build`. For other
installations, use the original package manager.

NekoPi replaces Pi's default self-update command. Explicit extension and model
catalog updates remain available with `nekopi update --extensions`,
`nekopi update --extension SOURCE`, and `nekopi update --models`.
Use `nekopi update --help` for details. Updates never run automatically.

## Personality

Create `~/.pi/agent/PERSONA.md` to replace the default opening identity without
replacing tool or workflow guidance. For example:

```markdown
You are Neko, a calm ship engineer with dry humor.
Speak in character. Keep technical explanations and tool results accurate.
```

In trusted projects, the nearest `PERSONA.md` in the working directory or its
ancestors overrides the global file. Use `/reload` after changes and
`/nekopi prompt` to view the opening text. No CLI flag or JSON setting is needed.
See [personality configuration](docs/configuration.md#personality) for precedence
and file limits.

## What's here

- `nek grep`, `find`, `read`, `patch`, `edit`, `write`: source work through the shell.
- `nekopi dashboard`: a local page of tokens, cache hits, cost, tool calls, errors
  and throughput for every Pi session, read from Pi's own session files.
- `/nekopi config|prompt`: inspect the session, not another control panel.

Other extensions can still add tools.

NekoPi is **not a sandbox**. Bash and extensions have the host process's
permissions. Workspace path checks on specific commands do not change that.

## Read next

- [Tools](docs/tools.md) — commands, output and limits.
- [Configuration](docs/configuration.md) — settings, logins and local data.
- [Development](docs/development.md) — internals, checks and design decisions.
- [CLI performance](docs/performance.md): profiling, measured results and remaining costs.
- [Releases](docs/releases.md) — CI, versioning, npm publishing, and maintainer setup.

`nek --help` is the command index.
`bun run budget` measures prompt overhead; it does not measure coding ability.

MIT licensed. Built on Pi, not a fork of it.
