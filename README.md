# nek

```text
 /\_/\
( o.o )   source tools for coding agents
 > ^ <
```

`nek` is one small command that a coding agent uses to search, read and change
source code. It works in any agent that has a shell. There is no server and nothing
to configure.

```sh
nek grep 'parse|decode' src --context 2   # hits, grouped by file and function
nek read src/parser.ts --symbol parse     # one function, by name
nek patch < fix.diff && npm test          # several files, all or nothing
```

What it adds to `rg`, `cat`, `sed` and `git apply`:

- **Search says where a hit is.** Each one is shown under the function or class that
  contains it.
- **Reads stay small.** A long file returns its first 200 lines and a map of its
  symbols. Output that stops early says so, and gives the command to continue.
- **Patches forgive wrong line numbers, not wrong text.** Hunks are placed by their
  content. If one does not fit, nothing is written, and the error says why.
- **Changes stay in the project.** `patch`, `edit` and `write` refuse paths outside the
  directory they run in.

## Install

On Linux or macOS, with [Node.js](https://nodejs.org) 22 or newer:

```sh
curl -fsSL https://raw.githubusercontent.com/k3scat/nekopi/main/install.sh | sh
```

This is a 2 MB download into `~/.local`, without `sudo`. It checks for Git and
[ripgrep](https://github.com/BurntSushi/ripgrep#installation), which `nek` uses, and
tells you how to install what is missing. Run it again to update.

<details>
<summary>Other ways to install, and how to remove it</summary>

With npm:

```sh
npm install --global https://github.com/k3scat/nekopi/releases/latest/download/nek.tgz
```

From a checkout, with [Bun](https://bun.sh) 1.2.18:

```sh
bun install --frozen-lockfile --ignore-scripts && bun run build && sh install.sh nek.tgz
```

`NEK_HOME` and `NEK_BIN` change where `install.sh` puts the program and its command. To
remove both:

```sh
rm -r ~/.local/share/nek ~/.local/bin/nek
```

</details>

## Tell your agent

`nek --guide` prints about 300 tokens of instructions. Add them to the file that your
agent reads:

```sh
nek --guide >> AGENTS.md             # most agents, this project
nek --guide >> CLAUDE.md             # Claude Code, this project
nek --guide >> ~/.claude/CLAUDE.md   # Claude Code, every project
```

To let Claude Code search and read without asking each time, add this to
`.claude/settings.json`:

```json
{ "permissions": { "allow": ["Bash(nek grep:*)", "Bash(nek find:*)", "Bash(nek read:*)"] } }
```

## Commands

| Command | Use |
| --- | --- |
| `nek grep <regex> [paths...]` | Search file contents |
| `nek find <glob> [paths...]` | Find files by name |
| `nek read <files...>` | Read files, line ranges or a declaration |
| `nek patch` | Apply a diff from stdin to one or more files |
| `nek edit <file>` | Replace exact blocks of lines, from stdin |
| `nek write <file>` | Create or replace a file, from stdin |

`nek --help` lists the options. The [nek reference](docs/nek.md) covers output, limits
and supported languages.

## NekoPi

This repository also holds NekoPi, a flavor of the
[Pi](https://github.com/earendil-works/pi) coding agent whose only tool is `bash`, with
`nek` for source code. It adds a usage dashboard and a personality file.

```sh
npm install --global nekopi
nekopi
```

It includes `nek`, so you do not need both. See the [NekoPi guide](docs/nekopi.md).

In one 300-task SWE-bench Multilingual run with `gpt-6-luna:high` (October 2026, before
1.0.0), its estimated model cost was 20% below plain Pi's (95% interval 16–25%), with no
measurable difference in pass rate: 188 against 185. Results vary by model and workload.

## Safety

`nek` is **not a sandbox**. Its path checks prevent mistakes; the agent's shell can still
do whatever your account can.

[Development](docs/development.md) · [MIT license](LICENSE)
