/** Stable rules for Pi's default prompt. Full user prompt replacements keep priority. */
export const COMPLETION_GUIDELINES = [
  "Before finishing, check the change against the original requirements and any later scope changes, including public interfaces. Focused tests cover only what they check.",
  "Finish the feasible required work. If blocked, name the remaining requirement and the blocker. Honor requests to stop, narrow the scope or give a partial result.",
] as const;

/** Empty sections restore Pi's default, so the replacement must be nonempty. */
export function piDocsSection(packageDir: string): string {
  return "Pi's own documentation, for questions about pi itself: README.md, docs/ and examples/"
    + ` under ${packageDir}. Read it only when the user asks about pi.`;
}

/** Exact upstream guideline removed from ordinary coding prompts. */
export const PI_ENVIRONMENT_RULE =
  "You can inspect PI_* environment variables for current model and session details.";

/** CLI guidance; checked against commands.ts by the surface tests. */
export const NEKOCLI_GUIDANCE = `Use bash for shell work. Source operations are available through \`nek\`, whose output is capped and whose search hits name the symbol that contains them. Prefer it to rg, cat and sed on source files, and chain it with itself and with git or tests in one command.

  nek grep <regex> [paths...] [--glob G] [--context N] [--limit N] [--files]
  nek find <glob> [paths...]
  nek read <files...> [-n] [--lines A-B[,C-D]] [--symbol NAME]
  nek patch              # diff on stdin, several files; \`&& go test ...\` runs only if it applied
  nek edit <file>        # <<<<<<< SEARCH, =======, >>>>>>> REPLACE blocks on stdin
  nek write <file>       # new file or full rewrite, on stdin
  nek --help

A grep regex of the form \`a|b|c\` answers several questions in one call. Use \`patch\` for any change that is multi-line or spans files; it applies them together or not at all, and names the lines a hunk could have meant. Long reads return a preview and symbol map; follow with \`--symbol\` or \`--lines\`. Keep large reads separate.`;

/** `nek --guide`, for an agent instruction file such as AGENTS.md. */
export const AGENT_GUIDE = `## nek

${NEKOCLI_GUIDANCE}

In Claude Code, \`nek read <image>\` shows the picture if its Bash call prints nothing else.`;
