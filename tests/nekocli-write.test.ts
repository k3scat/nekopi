import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNekocli } from "../src/nekocli.ts";

test("write cannot follow a file or parent symlink outside the workspace", async () => {
  const parent = await mkdtemp(join(tmpdir(), "nekocli-write-"));
  const cwd = join(parent, "workspace");
  try {
    await mkdir(cwd);
    await writeFile(join(parent, "outside.txt"), "safe\n");
    await symlink(join(parent, "outside.txt"), join(cwd, "file.txt"));
    await symlink(parent, join(cwd, "directory"));
    for (const path of ["file.txt", "directory/outside.txt", "directory/new/file.txt"]) {
      await expect(runNekocli(["write", path], cwd, async () => "changed\n"))
        .rejects.toThrow();
      expect(await readFile(join(parent, "outside.txt"), "utf8")).toBe("safe\n");
    }
    await expect(stat(join(parent, "new"))).rejects.toThrow();
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test("write with empty stdin creates a file but never erases one", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-write-empty-"));
  try {
    await writeFile(join(cwd, "kept.txt"), "kept\n");
    await expect(runNekocli(["write", "kept.txt"], cwd, async () => "")).rejects.toThrow("left unchanged");
    expect(await readFile(join(cwd, "kept.txt"), "utf8")).toBe("kept\n");
    for (let round = 0; round < 2; round++) await runNekocli(["write", "__init__.py"], cwd, async () => "");
    expect(await readFile(join(cwd, "__init__.py"), "utf8")).toBe("");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("edit names the replacement shape it needs instead of crashing on another", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-edit-shape-"));
  const edit = (text: string) => runNekocli(["edit", "a.txt"], cwd, async () => text);
  try {
    await writeFile(join(cwd, "a.txt"), "old\n");
    for (const text of ['[{"old_string":"old","new_string":"new"}]', '[{"oldText":"old"}]', "[]", "[null]"]) {
      await expect(edit(text)).rejects.toThrow("edit needs string oldText and newText");
    }
    await expect(edit('[{"oldText":"old","newText":"new")]')).rejects.toThrow(/as JSON: .+\. Use patch/u);
    expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("old\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("CLI edit refuses absolute, parent and symlink escapes but allows internal symlinks", async () => {
  const parent = await mkdtemp(join(tmpdir(), "nekocli-edit-"));
  const cwd = join(parent, "workspace");
  const edit = (path: string) => runNekocli(["edit", path], cwd,
    async () => '[{"oldText":"safe","newText":"changed"}]');
  try {
    await mkdir(cwd);
    await writeFile(join(parent, "outside.txt"), "safe\n");
    await symlink(join(parent, "outside.txt"), join(cwd, "file.txt"));
    await symlink(parent, join(cwd, "directory"));
    for (const path of ["../outside.txt", join(parent, "outside.txt"), "file.txt", "directory/outside.txt"]) {
      await expect(edit(path)).rejects.toThrow("inside the workspace");
      expect(await readFile(join(parent, "outside.txt"), "utf8")).toBe("safe\n");
    }
    await mkdir(join(cwd, "@.."));
    await writeFile(join(cwd, "@..", "outside.txt"), "safe\n");
    await writeFile(join(cwd, "file\u00a0name.txt"), "safe\n");
    await symlink(join(parent, "outside.txt"), join(cwd, "file name.txt"));
    for (const path of ["@../outside.txt", "file\u00a0name.txt"]) {
      // Pi before 1.11 rewrites these names, so the edit is refused there instead of taken literally.
      await edit(path).catch(() => undefined);
      expect(await readFile(join(parent, "outside.txt"), "utf8")).toBe("safe\n");
    }
    await writeFile(join(cwd, "local.txt"), "safe\n");
    await expect(edit(join(cwd, "local.txt"))).rejects.toThrow("inside the workspace");
    await symlink(join(cwd, "local.txt"), join(cwd, "alias.txt"));
    await edit("alias.txt");
    expect(await readFile(join(cwd, "local.txt"), "utf8")).toBe("changed\n");
  } finally { await rm(parent, { recursive: true, force: true }); }
});

const block = (old: string, fresh: string, size = 7) =>
  `${"<".repeat(size)} SEARCH\n${old}${"=".repeat(size)}\n${fresh}${">".repeat(size)} REPLACE\n`;

test("edit applies SEARCH/REPLACE blocks literally, all or none", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-edit-blocks-"));
  const file = join(cwd, "a.ts");
  const edit = (text: string) => runNekocli(["edit", "a.ts"], cwd, async () => text);
  const source = 'const re = /\\d+"\\n/;\nlet a = 1;\nlet b = 2;\nx();\nx();\n';
  try {
    await writeFile(file, source);
    const refused = async (text: string, why: string) => {
      const { text: said, failed } = await edit(text);
      expect(failed).toBe(true);
      expect(said).toContain(why);
      expect(await readFile(file, "utf8")).toBe(source);
    };
    await refused(block("let a = 1;\n", "let a = 9;\n") + block("let c = 3;\n", "\n"), "block 2: its text is not in the file");
    await refused(block("x();\n", "y();\n"), "appears 2 times, at line 4, 5. Add neighbouring lines");
    await refused(block("let a = 1;\nlet b = 2;\n", "\n") + block("let b = 2;\n", "\n"), "two blocks change line 3");
    await refused(block("let a = 1;\n", "let a = 1;\n"), "already has");

    const { text } = await edit(`${block("let b = 2;\n", "")}\n${block('const re = /\\d+"\\n/;\n', 'const re = /\\w+"\\t$&/;\n')}`);
    expect(text).toBe("Edited a.ts: 2 block(s) at line 1, 3");
    expect(await readFile(file, "utf8")).toBe('const re = /\\w+"\\t$&/;\nlet a = 1;\nx();\nx();\n');
    expect((await edit(block("let a = 1;\n", "let a = (1;\n"))).text).toContain("Syntax check: a.ts:2: 1 new parser error");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("edit names the malformed marker, and longer markers carry text that contains the usual ones", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-edit-markers-"));
  const file = join(cwd, "a.md");
  const edit = (text: string) => runNekocli(["edit", "a.md"], cwd, async () => text);
  const conflict = "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\n";
  try {
    await writeFile(file, `Title\n${conflict}`);
    await expect(edit(block(conflict, "ours\n"))).rejects.toThrow('block 1 has 2 "=======" lines');
    await expect(edit("<<<<<<< SEARCH\nTitle\n>>>>>>> REPLACE\n")).rejects.toThrow('no "=======" line');
    await expect(edit("<<<<<<< SEARCH\nTitle\n=======\nNew\n")).rejects.toThrow('no ">>>>>>> REPLACE" line');
    await expect(edit(`${block("Title\n", "New\n")}stray\n`)).rejects.toThrow('at input line 6, not "stray"');
    await expect(edit(`a.md\n${block("Title\n", "New\n")}`)).rejects.toThrow('at input line 1, not "a.md"');
    await expect(runNekocli(["edit", "docs/a.md"], cwd, async () => block("Title\n", "New\n")))
      .rejects.toThrow("ENOENT: no such file: docs/a.md\nFiles with that name: a.md");
    expect(await readFile(file, "utf8")).toBe(`Title\n${conflict}`);
    await edit(block(conflict, "ours\n", 9));
    expect(await readFile(file, "utf8")).toBe("Title\nours\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
