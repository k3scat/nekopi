import { search, type SearchOptions } from "../../src/tools/search/core.ts";

/** Search one directory with fixed options, as the CLI does. */
export function searcher(cwd: string, options?: SearchOptions) {
  return (args: unknown, signal?: AbortSignal) => search(cwd, args, options, signal);
}
