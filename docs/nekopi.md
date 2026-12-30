# NekoPi guide

NekoPi runs [Pi](https://github.com/earendil-works/pi) with one tool, `bash`, and
[`nek`](nek.md) for source code. Pi still owns the agent loop, models, logins, sessions,
themes and extensions.

## Start

```sh
npm install --global nekopi
nekopi doctor
nekopi
```

It needs Node.js 22.19 or newer, Git and ripgrep. In a session, use `/login`, then
`/model`. NekoPi shares Pi's directory, normally `~/.pi/agent`, so an existing login
works. Pi's options pass through, such as `-p` and `--model`.

To use it in a Pi you already have, load the package as an extension:
`pi -e /path/to/nekopi`. Do not load two copies.

`nekopi update` updates a global npm installation, and `nek` with it. Other
installations get manual instructions. Updates never run by themselves.

## Commands

| Command | Shows |
| --- | --- |
| `nekopi doctor` | Whether everything NekoPi needs is installed |
| `nekopi inspect` | Settings in effect, and where each comes from |
| `nekopi dashboard --open` | Usage across all Pi sessions |
| `/nekopi config`, `/nekopi prompt` | Settings, or the full system prompt, in a session |

## Settings

Settings are strict JSON in `~/.pi/agent/nekopi.json`, then `.pi/nekopi.json` in a project
that Pi trusts. Use `/reload` after a change.

| Setting | Default | Effect |
| --- | --- | --- |
| `nekocli.enabled` | `true` | Give the agent `bash` and `nek`; `false` keeps Pi's own tools |

`PI_CODING_AGENT_DIR` moves the whole directory. To hide the startup header, set
`"quietStartup": true` in Pi's `settings.json`.

## Personality

`~/.pi/agent/PERSONA.md` replaces the agent's opening identity, and nothing else in its
prompt:

```markdown
You are Neko, a calm ship engineer with dry humor.
Speak in character. Keep technical explanations and tool results accurate.
```

In a trusted project, the nearest `PERSONA.md` above the working directory wins, and an
empty one turns the personality off there. A custom system prompt takes priority over
both. Files are UTF-8, up to 64 KiB, and read again after `/reload`.

## Dashboard

`nekopi dashboard --open` serves `http://127.0.0.1:4747`: cost, tokens, cache hits, tool
calls, errors and speed, by session, day, model and project. It reads Pi's session files,
so it covers plain Pi too, and it writes nothing. `--dir`, `--agent-dir` and `--port`
change what it reads and where it listens.

Costs are Pi's figures: billed where the provider reports it, otherwise estimated. The page
is served to this computer only, and shows each session's first prompt as its title.

## Bash feedback

NekoPi adds short notes to Bash results: a missing script or Python path after a failure,
test runs that executed nothing or failed with exit code zero, and shorter previews of
repeated Vitest errors. Timeouts are capped at 1,000 seconds. No note is proof of success.
