import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Whether `path` stays within `root`. Both are resolved paths. */
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Shorten an absolute path inside the workspace to a relative one. Others are returned unchanged.
 *
 * Only the parent is resolved, so a symlink stays visible to callers that refuse one.
 */
export function workspaceRelative(cwd: string, path: string): string {
  if (!isAbsolute(path)) return path;
  try {
    const root = realpathSync(cwd);
    let parent = dirname(path);
    try { parent = realpathSync(parent); } catch { /* A parent still to be created is taken as written. */ }
    const full = join(parent, basename(path));
    return inside(root, full) ? relative(root, full) || "." : path;
  } catch { return path; }
}

interface WorkspaceFile {
  /** The workspace root, with symlinks resolved. */
  root: string;
  /** The requested file, with symlinks resolved. */
  absolute: string;
  /** The path to show the model, relative to the root. */
  display: string;
}

/**
 * Resolve a workspace-relative path, or refuse it.
 *
 * Two checks, and the order is the point. The requested path is rejected
 * before the filesystem is touched, so an absolute path or a `..` escape
 * never becomes a syscall. The resolved path is rejected after, because a
 * symlink that lives inside the workspace can still point out of it.
 *
 * Refusal is `undefined` rather than an exception, so each caller words its
 * own message or stays silent; the rule itself lives here, once, instead of
 * in every tool that accepts a path.
 */
export async function resolveInside(cwd: string, requested: string): Promise<WorkspaceFile | undefined> {
  try {
    const root = await realpath(resolve(cwd));
    if (isAbsolute(requested) || !inside(root, resolve(root, requested))) return undefined;
    const absolute = await realpath(resolve(root, requested));
    if (!inside(root, absolute)) return undefined;
    return { root, absolute, display: relative(root, absolute) };
  } catch {
    return undefined;
  }
}
