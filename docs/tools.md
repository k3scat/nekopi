# Tools

The default agent-facing tool is Pi's native `bash`. `nek` runs inside it;
`nekocli` is the long name for the same program. Other extensions may add tools.
`nek --help` lists the accepted commands.

Source commands accept `--` to end option parsing. Arguments after it are positional
patterns or paths, even when they start with a dash: `nek read -- -odd-name.ts`.

## grep

```sh
nek grep 'parse|decode' src tests --glob '*.ts' --context 2
nek grep 'items[0]' src -F --files
nek grep -e '--frozen' README.md
nek grep -- '--files' README.md
```

A regex by default; `-F` / `--fixed` searches literal text. An invalid regex such
as `func (.*Host` is retried with its brackets taken literally, and says so. `-i` /
`--ignore-case` ignores case; `-w` matches whole words. Hits are grouped under their
file path and, when available, their enclosing declaration, as `line: text`. Context
rows use `-` instead of `:` after the line number.

`-e PATTERN` / `--regexp PATTERN` selects one pattern explicitly. Its value can
start with a dash or be `--` itself. Combine alternatives with `a|b` rather than
repeating `-e`. Unknown options are rejected. Options can appear before or after
paths, but not after the `--` marker.

Common ripgrep spellings work: `-l` for `--files`, `-A`/`-B`/`-C` for `--context`,
attached values such as `-C3` and `--glob=*.ts`, and combined flags such as `-in`.

`--files` returns paths only. Repeat `--glob` / `-g` for ordered rules;
`!pattern` excludes, and a later rule wins. Traversal follows ripgrep's ignore
rules, including `.gitignore` files in workspaces without Git metadata.
Explicit file paths can bypass ignore/glob filters. Overlapping roots can
repeat hits. A missing root makes the result incomplete while retaining hits
from existing roots.

Unlike `rg`, a search with no match exits zero, so `nek grep ... && nek read ...` runs
both. So does a regex repaired by taking its brackets literally, which the output says.
A missing path or a pattern that cannot be repaired exits nonzero.

`--bodies` shows each function, method or other declaration that contains a match once,
in full, instead of its matching lines. A declaration over 100 lines, and a match outside
any, still show as matching lines. Output stops at 16 KiB; declarations that do not fit are
listed with the arguments to read them. It suits a narrow pattern; a broad one mostly
returns that list.

Limits: 64 paths, 16 glob rules, up to 20 context lines, 100 results by default
(`--limit N` changes this, up to 1000). Output is capped at 48 KiB, or 28 KB under Claude Code; the ripgrep stream at
8 MiB. Long lines are clipped around matches. Declaration labels are attempted
for at most 24 matching files; an absent label is not a classification.

## find

```sh
nek find '*.ts' src tests --limit 50
```

File paths matching a glob, with ignore rules and `.git` excluded. A broad `*`
does not include ignored files. Uses the same scan machinery as grep's file mode;
output is capped at 16 KiB. Quote the glob: paths after it must be directories.

## read

```sh
nek read src/parser.ts
nek read src/parser.ts --lines 20-60,100-120
nek read src/parser.ts src/lexer.ts
nek read src/parser.ts --symbol 'Parser > method parse'
nek read --symbol parse
```

Output is the plain source under a heading that names its lines; `-n` numbers them. A file over 200 lines returns its first 200 and, when a
grammar is available, a symbol map with declaration ranges. Use those ranges rather
than guessing. `--limit N` changes the ordinary read's line limit. `--symbol` does
the same for a declaration over 300 lines, with a map of what is left. `--lines`
returns what it names. A line too long for any output shows its start; use grep to
find text in it.

`--lines` uses inclusive, one-based ranges from one snapshot; overlaps merge.
`--symbol` accepts declaration labels from grep, bare names, or `Owner/member`
and `Owner.member`. An ambiguous match lists candidates. Without a file, a bare
identifier searches candidate files across the workspace, with reported limits.
Use `--lines` or `--symbol`, not both, and with one file. Text output is bounded to
48 KiB, or 28 KB under Claude Code, which hides most of a larger result. Several files
share that limit: one that does not fit beside the others is named, with the command to read it.
Commands chained in one Claude Code call share it too; one with no room left says that it
did not run.

Syntax support covers TypeScript, TSX/JSX, JavaScript, Python, Go, Rust, Java,
C#, C/C++ and shell. Files above 2 MiB are not parsed. Missing grammars remove
labels and maps; ordinary text operations still work. A map shows at most 48
symbols and two levels, not every declaration or local variable.

PDFs and other binary files are refused, not printed. Notebooks print as their JSON
source, whose text `patch` and `edit` have to match.

In NekoPi, images are attached as Pi image blocks, not base64 shell output. A heavily
truncated shell chain can lose an image outside the bridge's first/last 2 MiB
scan windows. If an attachment is missing, run `nek read path.png` alone.

Under Claude Code, an image is printed as a bare `data:` URI, which Claude Code shows
as a picture only when the Bash call prints nothing else. Read one image per call and
chain nothing to it. Anywhere else, reading an image is an error.

## patch

```sh
nek patch --check < fix.diff
nek patch < fix.diff && npm test
```

Reads a multi-file unified diff from stdin and applies it with `git apply`.
`--check` (`-n`, `--dry-run`) checks without writing. Moved context and incorrect
hunk counts have recovery paths, and `--check` tries the same ones. When Git finds no
place for a diff, its hunks are placed by their text, as in an envelope; a stale hunk
needs a corrected diff, not a blind retry. A diff that reaches outside
the current directory is refused whole, and recovery never changes what is staged.

The `*** Begin Patch` envelope is also accepted, including add/delete operations.
A unified diff whose `@@` lines have no line counts is treated the same way,
except that it cannot delete or rename. So is one with no context below a change,
unless its line numbers are exact: Git would try that hunk only at the end of the
file. A hunk that only adds lines needs at least one line of context. `@@ 246` pins a hunk to a line in both.
Envelope hunks match whole lines, allowing for dropped edge whitespace, and are
placed before changes are written; an unresolved hunk prevents application. A
repeated hunk is placed by its order beside a certain one, and the result names
the other lines it matched; with no certain hunk in the file it is refused. After an envelope patch, syntax comparison can report new parser
errors in up to eight changed files. It does not reject the edit or replace a
compiler/test run. Unified diffs do not get that comparison.

A successful patch exits zero. That means the patch applied, not that it is right.

## edit and write

```sh
nek edit src/answer.ts <<'EOF'
<<<<<<< SEARCH
export const answer = 41;
=======
export const answer = 42;
>>>>>>> REPLACE
EOF
printf '%s\n' 'export const answer = 42;' | nek write src/answer.ts
```

`edit` reads one or more SEARCH/REPLACE blocks for one file, with nothing to
escape. The old text must be whole lines found in exactly one place, allowing for
dropped edge whitespace; every block applies or none does. An empty replacement
deletes the lines. If the text itself contains a marker line, lengthen all three
markers of that block. The syntax comparison above applies here too.

`edit` also accepts `[{"oldText": "...", "newText": "..."}]`, which goes to Pi's
native editor and can match part of a line. When a match is missing or ambiguous,
NekoPi adds candidate locations from the pre-attempt buffer when possible.
Use `patch` for multi-line or multi-file changes.

`write` reads file contents from stdin, creates parents, and **overwrites** an
existing regular file. The result says whether it created the file or replaced one, and
how long the old one was. Empty stdin creates an empty file but never erases one.

Paths can be relative or absolute, but `edit`, `write`, `patch` and `read --symbol`
only accept ones inside the workspace. `edit` rejects symlinks escaping it and native
path-expansion tricks; `write` refuses file symlinks. These checks do not restrict
Bash itself.

## Bash feedback

NekoPi uses Pi's Bash implementation. Hooks on the built-in tool can add:

- Missing script/config names, or a workspace `.venv` Python path, after relevant failures.
- Notes for recognized test summaries with zero executed cases, interrupted pytest
  collection, or reported failures despite shell exit zero.
- A shorter visible preview for repeated Vitest errors, retaining Pi's full-log path.

Recognition handles supported runners and simple shell chains, not arbitrary
shell programs. Pipelines, redirections and other complex forms may be skipped.
No annotation is proof of success; a focused test is not a project-wide check.
Successful summaries add metadata rather than extra prose. User-defined Bash
replacements do not receive these hooks.

Built-in Bash timeouts are capped at 1,000 seconds. Two completion guidelines ask the agent to check scope and finish
feasible work or name a blocker. These are instructions, not verification.
