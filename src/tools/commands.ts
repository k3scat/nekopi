/** Shared command metadata for CLI help and prompt-surface checks. */

export interface Command {
  name: string;
  /** Positional arguments, as `--help` shows them. */
  args: string;
  /** Every flag this command accepts. */
  flags?: readonly string[];
  /** Flags that consume the next token, even when it starts with a dash. */
  valueFlags?: readonly string[];
  /** What `--help` adds after the flags. */
  note?: string;
}

export const COMMANDS: readonly Command[] = [
  { name: "grep", args: "[pattern] [paths...]",
    flags: ["--glob", "-g", "--context", "-C", "-A", "-B", "--limit", "--files", "-l", "--bodies", "-i", "--ignore-case",
      "-F", "--fixed", "-w", "-e", "--regexp", "-n"],
    valueFlags: ["--glob", "-g", "--context", "-C", "-A", "-B", "--limit", "-e", "--regexp"],
    note: "one pattern, positional or -e/--regexp; -F/--fixed searches literal text; --bodies shows whole matching functions" },
  { name: "find", args: "<glob> [paths...]", flags: ["--limit"], valueFlags: ["--limit"] },
  { name: "read", args: "[files...]", flags: ["--lines", "--symbol", "--limit", "-n"],
    valueFlags: ["--lines", "--symbol", "--limit"],
    note: "-n numbers the lines; --symbol accepts grep declaration labels with a file; without a file, searches bare names" },
  { name: "patch", args: "[--check]", flags: ["--check", "-n", "--dry-run"],
    note: "unified diff on stdin; several files in one call; \"@@ 246\" pins a hunk to a line" },
  { name: "edit", args: "<file>", note: "SEARCH/REPLACE blocks on stdin, or [{\"oldText\": \"...\", \"newText\": \"...\"}]" },
  { name: "write", args: "<file>", note: "new file or full rewrite, on stdin" },
];

export const COMMAND_NAMES: readonly string[] = COMMANDS.map(command => command.name);

/** Flags shown beside a command in `--help`, which omits the aliases. */
const SHOWN: Record<string, string> = {
  grep: "[-e PATTERN|--regexp PATTERN] [--glob G|-g G] [--context N] [--limit N] [--files|--bodies] [-i] [-F] [-w]",
  find: "[--limit N]",
  read: "[-n] [--lines A-B[,C-D]] [--symbol NAME] [--limit N]",
};

/** `nek --help`: every command, aligned. */
export function usage(): string {
  const left = COMMANDS.map(command => `  ${command.name} ${command.args}`);
  const width = Math.max(...left.map(text => text.length)) + 1;
  const rows = COMMANDS.map((command, index) => {
    const tail = [SHOWN[command.name], command.note].filter(Boolean).join("  ");
    return tail ? `${left[index]!.padEnd(width)}${tail}` : left[index]!;
  });
  return `nek <command> [...]\n\n${rows.join("\n")}\n\nUse -- before positional patterns or paths that start with "-".\nOutput is capped and search hits name the symbol containing them.`;
}
