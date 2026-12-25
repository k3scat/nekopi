import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNekocli } from "../src/nekocli.ts";

const patch = (cwd: string, text: string, check = false) =>
  runNekocli(check ? ["patch", "--check"] : ["patch"], cwd, async () => text);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

test("concurrent patches in one process never share another caller's diff", async () => {
  const root = await mkdtemp(join(tmpdir(), "nekocli-concurrent-patches-"));
  const now = Date.now;
  try {
    const dirs = Array.from({ length: 6 }, (_, i) => join(root, String(i)));
    for (const cwd of dirs) {
      await mkdir(cwd);
      await writeFile(join(cwd, "source.txt"), "before\n");
    }
    // Every call starts in the same clock tick; isolation must not depend on timing.
    Date.now = () => 1_700_000_000_000;
    const results = await Promise.all(dirs.map((cwd, i) => patch(cwd,
      `--- a/source.txt\n+++ b/source.txt\n@@ -1 +1 @@\n-before\n+after-${i}\n`)));
    Date.now = now;
    for (const [i, cwd] of dirs.entries()) {
      expect(results[i]!.failed).toBeUndefined();
      expect(await readFile(join(cwd, "source.txt"), "utf8")).toBe(`after-${i}\n`);
    }
  } finally { Date.now = now; await rm(root, { recursive: true, force: true }); }
});

async function threeWayCase(base: string, wanted: string, current: string) {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-threeway-"));
  git(cwd, "init", "-q");
  git(cwd, "config", "user.name", "Nekopi test");
  git(cwd, "config", "user.email", "nekopi@example.test");
  await writeFile(join(cwd, "source.txt"), base);
  git(cwd, "add", "source.txt");
  git(cwd, "commit", "-qm", "base");
  await writeFile(join(cwd, "source.txt"), wanted);
  const diff = git(cwd, "diff", "--", "source.txt");
  await writeFile(join(cwd, "source.txt"), current);
  git(cwd, "add", "source.txt");
  git(cwd, "commit", "-qm", "current");
  return { cwd, diff };
}

test("a unified diff without line counts is placed by its text, like an envelope", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-patch-"));
  const read = (name: string) => readFile(join(cwd, name), "utf8");
  try {
    await writeFile(join(cwd, "a.txt"), "one\n\ntwo\nthree\ntwo\n");
    const diff = "diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@\n one\n\n-two\n+TWO\n@@ 5\n-two\n"
      + "+last\n\n--- /dev/null\n+++ b/b.txt\n@@\n+new\n*** End Patch\n";
    expect((await patch(cwd, diff, true)).text).toStartWith("Would apply:");
    expect(await read("a.txt")).toContain("two\nthree\ntwo");
    expect((await patch(cwd, diff)).text).toContain("Patched 2 file(s)");
    expect(await read("a.txt")).toBe("one\n\nTWO\nthree\nlast\n");
    expect(await read("b.txt")).toBe("new\n");

    const stale = await patch(cwd, "--- a/a.txt\n+++ b/a.txt\n@@\n-absent\n+x\n");
    expect(stale.failed).toBe(true);
    expect(stale.text).toContain("a.txt hunk 1: its text is not in the file");
    await expect(patch(cwd, "--- a/a.txt\n+++ b/c.txt\n@@\n-one\n+x\n")).rejects.toThrow("delete or rename");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("envelope markers count only at the start of a line", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-patch-markers-"));
  const file = join(cwd, "doc.md");
  const source = "Example:\n*** Begin Patch\nold\n*** End Patch\n";
  try {
    await writeFile(file, source);
    const body = " Example:\n *** Begin Patch\n-old\n+new\n *** End Patch\n";
    for (const diff of [`--- a/doc.md\n+++ b/doc.md\n@@ -1,4 +1,4 @@\n${body}`,
      `*** Begin Patch\n*** Update File: doc.md\n@@\n${body}*** End Patch\n`,
      // A leftover closing line is dropped.
      `--- a/doc.md\n+++ b/doc.md\n@@ -1,4 +1,4 @@\n${body}*** End Patch\n`]) {
      await writeFile(file, source);
      expect((await patch(cwd, diff)).failed).toBeUndefined();
      expect(await readFile(file, "utf8")).toBe(source.replace("old", "new"));
    }
    const same = await patch(cwd, "*** Begin Patch\n*** Update File: doc.md\n@@\n-new\n+new\n*** End Patch\n");
    expect(same.failed).toBe(true);
    expect(same.text).toContain("Nothing was applied. The new text is what the file already has.");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a conflicting three-way retry leaves the working tree unchanged", async () => {
  const current = "a\nother change\nc\n";
  const { cwd, diff } = await threeWayCase("a\nb\nc\n", "a\npatch change\nc\n", current);
  try {
    expect((await patch(cwd, diff)).failed).toBe(true);
    expect(await readFile(join(cwd, "source.txt"), "utf8")).toBe(current);
    expect(git(cwd, "status", "--porcelain")).toBe("");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a clean three-way retry still applies the patch", async () => {
  const { cwd, diff } = await threeWayCase("a\nb\nc\nd\ne\n", "a\npatch change\nc\nd\ne\n",
    "a\nb\nc\nd\nother change\n");
  try {
    const result = await patch(cwd, diff);
    expect(result.failed).not.toBe(true);
    expect(result.text).toContain("three-way merge");
    expect(result.text).toStartWith("Patched 1 file(s):\nsource.txt\n");
    expect(await readFile(join(cwd, "source.txt"), "utf8")).toBe("a\npatch change\nc\nd\nother change\n");
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("--check accepts what a recovery would apply, and writes nothing", async () => {
  const base = "a\nb\nc\nd\ne\n", current = "a\nb\nc\nd\nother change\n";
  const { cwd, diff } = await threeWayCase(base, "a\npatch change\nc\nd\ne\n", current);
  const miscounted = "--- a/source.txt\n+++ b/source.txt\n@@ -1,9 +1,9 @@\n a\n-b\n+B\n c\n";
  try {
    for (const [text, recovery] of [[diff, "three-way merge"], [miscounted, "recounting"]] as const) {
      const checked = await patch(cwd, text, true);
      expect(checked.failed).toBeUndefined();
      expect(checked.text).toStartWith("Would apply:\n");
      expect(checked.text).toContain(recovery);
      expect(await readFile(join(cwd, "source.txt"), "utf8")).toBe(current);
      expect(git(cwd, "status", "--porcelain")).toBe("");
      expect((await patch(cwd, text)).failed).toBeUndefined();
      git(cwd, "checkout", "-q", ".");
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a patch run from a subdirectory applies everything or nothing", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-subdirectory-"));
  const sub = join(cwd, "sub");
  try {
    await mkdir(sub);
    for (const path of ["top.txt", "sub/inner.txt"]) await writeFile(join(cwd, path), "old\n");
    await writeFile(join(sub, "empty.txt"), "");
    git(cwd, "init", "-q");
    git(cwd, "add", ".");
    for (const path of ["top.txt", "sub/inner.txt"]) await writeFile(join(cwd, path), "new\n");
    const diff = git(cwd, "diff");
    git(cwd, "checkout", "-q", ".");

    for (const check of [true, false]) {
      const refused = await patch(sub, diff, check);
      expect(refused.failed).toBe(true);
      expect(refused.text).toContain("Outside the current directory: top.txt.");
    }
    expect(git(cwd, "status", "--porcelain", "--untracked-files=no").replace(/^A .*\n/gmu, "")).toBe("");

    // Envelope paths are relative to the directory the patch runs in.
    const removed = await patch(sub, "*** Begin Patch\n*** Delete File: empty.txt\n*** End Patch\n");
    expect(removed.failed).toBeUndefined();
    expect(git(cwd, "ls-files", "--deleted")).toBe("sub/empty.txt\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("an envelope checks adds and updates together before changing any file", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-patch-"));
  try {
    await writeFile(join(cwd, "first.txt"), "before\n");
    await writeFile(join(cwd, "exists.txt"), "keep\n");
    const text = "*** Begin Patch\n*** Update File: first.txt\n@@\n-before\n+after\n"
      + "*** Add File: exists.txt\n+clobber\n*** End Patch\n";
    expect((await patch(cwd, text, true)).failed).toBe(true);
    expect((await patch(cwd, text)).failed).toBe(true);
    expect(await readFile(join(cwd, "first.txt"), "utf8")).toBe("before\n");
    expect(await readFile(join(cwd, "exists.txt"), "utf8")).toBe("keep\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("an envelope refuses paths outside the workspace, including symlinks", async () => {
  const parent = await mkdtemp(join(tmpdir(), "nekocli-patch-"));
  const cwd = join(parent, "workspace");
  try {
    await writeFile(join(parent, "outside.txt"), "before\n");
    await mkdir(cwd);
    await symlink(parent, join(cwd, "escape"));
    for (const path of ["../outside.txt", "escape/outside.txt"]) {
      const text = `*** Begin Patch\n*** Update File: ${path}\n@@\n-before\n+after\n*** End Patch\n`;
      expect((await patch(cwd, text)).failed).toBe(true);
      expect(await readFile(join(parent, "outside.txt"), "utf8")).toBe("before\n");
    }
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test("an envelope applies an add, update and delete as one git patch", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-patch-"));
  try {
    await writeFile(join(cwd, "old.txt"), "old\n");
    await writeFile(join(cwd, "delete.txt"), "gone\n");
    const text = "*** Begin Patch\n*** Update File: old.txt\n@@\n-old\n+new\n"
      + "*** Add File: new.txt\n+added\n*** Delete File: delete.txt\n*** End Patch\n";
    expect((await patch(cwd, text, true)).failed).not.toBe(true);
    expect(await readFile(join(cwd, "old.txt"), "utf8")).toBe("old\n");
    expect((await patch(cwd, text)).failed).not.toBe(true);
    expect(await readFile(join(cwd, "old.txt"), "utf8")).toBe("new\n");
    expect(await readFile(join(cwd, "new.txt"), "utf8")).toBe("added\n");
    await expect(readFile(join(cwd, "delete.txt"), "utf8")).rejects.toThrow();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a malformed envelope does not apply its valid prefix", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-patch-"));
  try {
    await writeFile(join(cwd, "source.txt"), "old\n");
    const malformed = [
      "*** Begin Patch\n*** Update File: source.txt\n@@\n-old\n+new\nmissing prefix\n*** End Patch\n",
      "*** Begin Patch\n*** Update File: source.txt\n@@\n-old\n+new\n",
      "*** Begin Patch\n*** Add File: new.txt\n+first\nmissing prefix\n*** End Patch\n",
    ];
    for (const text of malformed) {
      await expect(patch(cwd, text)).rejects.toThrow("invalid patch envelope");
      expect(await readFile(join(cwd, "source.txt"), "utf8")).toBe("old\n");
      await expect(readFile(join(cwd, "new.txt"), "utf8")).rejects.toThrow();
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("complete consecutive envelopes still apply together", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-patch-"));
  try {
    await writeFile(join(cwd, "first.txt"), "before\n");
    await writeFile(join(cwd, "second.txt"), "old\n");
    const text = "*** Begin Patch\n*** Update File: first.txt\n@@\n-before\n+after\n*** End Patch\n"
      + "*** Begin Patch\n*** Update File: second.txt\n@@\n-old\n+new\n*** End Patch\n";
    expect((await patch(cwd, text)).failed).not.toBe(true);
    expect(await readFile(join(cwd, "first.txt"), "utf8")).toBe("after\n");
    expect(await readFile(join(cwd, "second.txt"), "utf8")).toBe("new\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("empty-file deletes stay atomic with other envelope changes and dry runs", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-empty-delete-"));
  try {
    await writeFile(join(cwd, "empty space.txt"), "");
    await writeFile(join(cwd, "source.txt"), "before\n");
    const text = "*** Begin Patch\n*** Delete File: empty space.txt\n*** Update File: source.txt\n@@\n-before\n+after\n*** End Patch\n";
    expect((await patch(cwd, text, true)).failed).not.toBe(true);
    expect(await readFile(join(cwd, "empty space.txt"), "utf8")).toBe("");
    expect(await readFile(join(cwd, "source.txt"), "utf8")).toBe("before\n");
    expect((await patch(cwd, text.replace("-before", "-missing"))).failed).toBe(true);
    expect(await readFile(join(cwd, "empty space.txt"), "utf8")).toBe("");
    expect((await patch(cwd, text)).failed).not.toBe(true);
    await expect(readFile(join(cwd, "empty space.txt"), "utf8")).rejects.toThrow();
    expect(await readFile(join(cwd, "source.txt"), "utf8")).toBe("after\n");
    await writeFile(join(cwd, "only.txt"), "");
    expect((await patch(cwd, "*** Begin Patch\n*** Delete File: only.txt\n*** End Patch\n")).failed)
      .not.toBe(true);
    await expect(readFile(join(cwd, "only.txt"), "utf8")).rejects.toThrow();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a hunk with no context below its change goes where it says, not to the end of the file", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-open-ended-"));
  const before = "a {\n  one\n}\nb {\n  two\n}\nc {\n  three\n}\n";
  const run = async (hunks: string, check = false) => {
    await writeFile(join(cwd, "f.txt"), before);
    const result = await patch(cwd, `--- a/f.txt\n+++ b/f.txt\n${hunks}`, check);
    return { ...result, after: await readFile(join(cwd, "f.txt"), "utf8") };
  };
  try {
    const brace = before.replace("}\nb", "};\nb");
    expect((await run("@@ -3 +3 @@\n-}\n+};\n")).after).toBe(brace);
    expect((await run("@@ -3 +3,2 @@\n }\n+new\n")).after).toBe(before.replace("}\nb", "}\nnew\nb"));
    expect((await run("@@ -2 +2 @@\n-  one\n+  1\n@@ -8 +8 @@\n-  three\n+  3\n")).after)
      .toBe(before.replace("one", "1").replace("three", "3"));
    expect((await run("@@ -5 +4,0 @@\n-  two\n")).after).toBe(before.replace("  two\n", ""));
    expect((await run("@@ -9 +9,2 @@\n }\n+end\n")).after).toBe(`${before}end\n`);

    const checked = await run("@@ -3 +3 @@\n-}\n+};\n", true);
    expect(checked.text).toStartWith("Would apply:");
    expect(checked.after).toBe(before);

    for (const hunk of ["@@ -3,0 +4 @@\n+new\n", "@@ -0,0 +1 @@\n+new\n"]) {
      const refused = await run(hunk);
      expect(refused.failed).toBe(true);
      expect(refused.text).toContain("Give it a line of surrounding context");
      expect(refused.after).toBe(before);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("an exact diff that ends at the end of a file still applies beside a delete and a rename", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-end-of-file-"));
  try {
    git(cwd, "init", "-q");
    for (const name of ["grow.txt", "gone.txt", "old.txt"]) await writeFile(join(cwd, name), `${name}\n`);
    await writeFile(join(cwd, "bare.txt"), "bare");
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "base");
    await writeFile(join(cwd, "grow.txt"), "grow.txt\nmore\n");
    await writeFile(join(cwd, "bare.txt"), "bare\n");
    git(cwd, "rm", "-q", "gone.txt");
    git(cwd, "mv", "old.txt", "new.txt");
    const diff = git(cwd, "diff", "-M", "HEAD");
    git(cwd, "reset", "-q", "--hard");
    expect((await patch(cwd, diff)).failed).toBeUndefined();
    git(cwd, "add", "-A");
    expect(git(cwd, "diff", "--cached", "-M")).toBe(diff);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("wrong line counts in one file do not stop a patch to several, and a stale hunk is named", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-miscounted-"));
  const diff = (last: string) => ["a", "b"].map(name =>
    `--- a/${name}.txt\n+++ b/${name}.txt\n@@ -1,9 +1,9 @@\n one\n-${name === "b" ? last : "two"}\n+TWO\n three\n`).join("");
  try {
    for (const name of ["a", "b"]) await writeFile(join(cwd, `${name}.txt`), "one\ntwo\nthree\n");
    const stale = await patch(cwd, diff("missing"));
    expect(stale.failed).toBe(true);
    expect(stale.text).toContain('b.txt hunk 1: its text is not in the file as whole lines. The file has no "missing".');
    expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");
    expect((await patch(cwd, diff("two"))).failed).toBeUndefined();
    for (const name of ["a", "b"]) expect(await readFile(join(cwd, `${name}.txt`), "utf8")).toBe("one\nTWO\nthree\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a file header without its --- line is refused, not added as text", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nekocli-lone-header-"));
  const head = "--- a/a.txt\n+++ b/a.txt\n";
  try {
    for (const name of ["a", "b"]) await writeFile(join(cwd, `${name}.txt`), "one\n");
    for (const [diff, line] of [
      [`${head}@@\n one\n+++ b/a.txt\n`, 5],
      [`${head}@@ -1 +1,2 @@\n one\n+++ b/a.txt\n`, 5],
      [`${head}@@\n one\n+two\n+++ b/b.txt\n@@\n-one\n+uno\n`, 6],
    ] as const) await expect(patch(cwd, diff)).rejects.toThrow(`nothing was applied: line ${line} of the patch`);
    expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("one\n");

    // C source can add a line that starts with ++, and a saved diff holds such headers.
    await patch(cwd, `${head}@@ -1 +1,3 @@\n one\n+++ b;\n++++ b/x.txt\n`);
    expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("one\n++ b;\n+++ b/x.txt\n");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
