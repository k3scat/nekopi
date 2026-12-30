# nek reference

`nek --help` lists every command and option. This page covers what they do with
unusual input, and their limits. `nekocli` is another name for `nek` in NekoPi.

Options can come before or after paths. `--` ends them, so that a pattern or path can
start with a dash: `nek read -- -odd-name.ts`. Unknown options are rejected.

## Output limits

Output stops at 48 KiB, or 28 KB under Claude Code, which hides most of a larger result.
There, commands chained in one Bash call share the limit, and one with no room left says
that it did not run. Whatever is left out is named, with a way to get it.

## grep

```sh
nek grep 'parse|decode' src tests --glob '*.ts' --context 2
nek grep 'items[0]' src --fixed --files
nek grep -e '--frozen' README.md
```

Takes one regex; combine alternatives as `a|b`. Hits are grouped under their file and
enclosing declaration, as `line: text`, and context rows use `-` instead of `:`.

| Option | Effect |
| --- | --- |
| `--files`, `-l` | List matching files only |
| `--glob G`, `-g G` | Filter files; repeatable, `!G` excludes, and a later rule wins |
| `--context N`, `-C N` | Show surrounding lines, up to 20 (`-A` and `-B` do the same) |
| `--limit N` | Return up to N matches: 100 by default, at most 1000 |
| `--fixed`, `-F` | Search for literal text |
| `--ignore-case`, `-i` and `-w` | Ignore case; match whole words |
| `--regexp P`, `-e P` | Give a pattern that starts with a dash |

Ignore files such as `.gitignore` apply, unless you name a file directly. A regex with a
stray bracket, such as `func (.*Host`, is retried with its brackets taken literally, and
says so. Up to 24 files get declaration labels, so a missing label means nothing.

**No match exits zero**, unlike `rg`, so `nek grep … && nek read …` runs both. A missing
path or a broken pattern exits nonzero, after any hits from the other paths.

## find

```sh
nek find '*.ts' src tests --limit 50
```

Lists files that match a quoted glob, without ignored files and `.git`. `--limit` works as
in `grep`. Output stops at 16 KiB.

## read

```sh
nek read src/parser.ts src/lexer.ts
nek read src/parser.ts --lines 20-60,100-120
nek read src/parser.ts --symbol 'Parser > method parse'
nek read --symbol parse
```

Prints plain source under a heading that names its lines; `-n` numbers them. A file over
200 lines returns its first 200 and a symbol map. `--limit N` changes that number and
leaves out the map. A line too long to show is cut to its start.

`--lines` and `--symbol` take one file, and not each other. `--symbol` accepts a name,
`Owner/member`, or a label from `grep`; an ambiguous one lists its candidates. Without a
file, it searches the project for the declaration.

Symbols work in TypeScript, JavaScript, JSX, Python, Go, Rust, Java, C#, C, C++ and
shell, in files up to 2 MiB. Everything else reads as text.

PDFs and other binary files are refused. Claude Code shows an image if its Bash call
prints nothing else, and NekoPi always does; elsewhere, reading one is an error.

## patch

```sh
nek patch --check < fix.diff
nek patch < fix.diff && npm test
```

Applies a diff to one or more files, all or nothing. It accepts:

- a unified diff, even with wrong or missing line counts;
- the `*** Begin Patch` format, which can also add and delete files.

A diff that Git cannot place by its line numbers is placed by its text. Lines must match
whole, apart from whitespace at their ends. A repeated hunk goes by its order beside a
certain one, and the result names the other places it could have meant. `@@ 246` pins a
hunk to a line. A diff without line counts cannot delete or rename a file.

`--check` (or `--dry-run`, `-n`) reports without writing. Your staged changes are never
touched. When hunks were placed by text, the result also reports new syntax errors.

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

`edit` takes one or more blocks for one file, and applies all or none. Each SEARCH text must
be whole lines found in exactly one place. An empty replacement deletes them. If the
text contains a marker line, make all three markers of that block longer.

`write` creates a file and its folders, or **replaces** an existing file, and says which.
Empty input creates an empty file but never empties an existing one.

`patch`, `edit` and `write` accept relative and absolute paths, but only inside the
current directory. They do not follow a symlink out of it.
