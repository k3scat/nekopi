# Development

This repository ships two things from one source tree:

- **`nek`**, a standalone CLI, as `nek.tgz` on each GitHub release.
- **`nekopi`**, an npm package with the Pi extension, its launcher and `nek`.

## Work on it

Use Bun 1.2.18, Node.js 22.19 or newer, Git and ripgrep.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
node bin/nekocli.mjs --help   # nek
node bin/nekopi.mjs           # NekoPi
bun run check                 # before handing off a change
```

`check` lints, builds, type-checks, and runs all tests and a smoke test. It never calls a
model. Build first, because some tests use `dist` and `nek.tgz`.

To try the standalone build, run `sh install.sh nek.tgz`. To time `nek`, run
`node scripts/profile-cli.mjs`, with `--cli` for another build. For the dashboard UI, run
`node bin/nekopi.mjs dashboard` beside `bunx next dev dashboard --port 3000`.

## Code map

| Location | Responsibility |
| --- | --- |
| [src/nekocli.ts](../src/nekocli.ts), [commands.ts](../src/tools/commands.ts) | `nek`: arguments, commands and help |
| [search/](../src/tools/search/), [find/](../src/tools/find/) | ripgrep scans, limits and labels |
| [read/](../src/tools/read/), [syntax/](../src/tools/syntax/) | Files, ranges, symbols and grammars |
| [patch.ts](../src/tools/patch.ts), [patch/](../src/tools/patch/), [edit/](../src/tools/edit/) | Diffs, blocks and their placement |
| [src/prompt.ts](../src/prompt.ts) | Instructions for agents, shared by `nek --guide` and NekoPi |
| [install.sh](../install.sh), [build-nek.ts](../scripts/build-nek.ts) | Standalone package |
| [src/index.ts](../src/index.ts), [bash/](../src/tools/bash/) | Pi extension, Bash feedback and image bridge |
| [src/cli.ts](../src/cli.ts), [cli-main.ts](../src/cli-main.ts), [update.ts](../src/update.ts) | NekoPi launcher and updates |
| [src/dashboard/](../src/dashboard/), [dashboard/](../dashboard/) | Usage dashboard: server and UI |

## Rules

- **`nek` does not depend on Pi.** The one exception scales images inside a NekoPi
  session. The install test runs every command with Pi out of reach.
- **Make what agents already do cheaper.** New flags that need new habits have gone
  unused. Add one only with evidence, and remove it if agents ignore it.
- Keep instructions small; put the rest in `--help`. Say when output is cut, and how to
  continue. Missing grammars remove detail, never a working command.
- Use Pi's public APIs. Keep a host's own tools, selections and prompts working.
- Do not install tools, change credentials or update anything silently.

`bun run budget` measures what NekoPi adds to every request, against
[prompt-budget.json](prompt-budget.json). Save a new baseline with `--save` only when the
growth is intended. A smaller prompt does not prove cheaper or better work.

Each fact lives in one place: the README gets people started, [nek.md](nek.md) covers the
CLI, [nekopi.md](nekopi.md) the Pi flavor, and this page the internals.

## Releases

Pull requests run the [checks](../.github/workflows/check.yml). A push to `main` with
something to release waits for approval, is tested once more, and is released by
semantic-release: npm package, Git tag, and a GitHub release with `nek.tgz`, which is then
published to npm as `@k3scat/nek`. Versions are not committed. Do not publish or tag by hand.

| Commit | Release |
| --- | --- |
| `fix: …` | Patch |
| `feat: …` | Minor |
| Any with a `BREAKING CHANGE:` footer | Major |
| `docs:`, `test:`, `chore:` | None |

Use the same format for the title of a squash-merged pull request. The checks run on both
ends of the supported Node.js range; the job for the newest Pi may fail, as an early
warning.

Both packages use npm trusted publishing from `check.yml` in the `npm` environment, so
there is no npm token to store. That environment should deploy only from `main`.
