// A change to a file, moved onto what the file has become: how Undo takes back the agent's lines and leaves the person's.

import { diffRuns } from "@/panels/files/line-diff";

/** What turned `base` into `mine`, done to `theirs`; null where both changed the same lines, or lines that touch. */
export function rebase(base: string, mine: string, theirs: string): string | null {
  if (mine === theirs || base === theirs) return mine;
  // Split at "\n" alone, so a "\r" and the last newline are part of what is compared, and come back as they were.
  const [from, to, now] = [base, mine, theirs].map((t) => t.split("\n")) as [string[], string[], string[]];
  const ours = diffRuns(from, to);
  const others = diffRuns(from, now);
  const out: string[] = [];
  let at = 0;
  let shift = 0;
  let next = 0;
  for (const { a, b } of ours) {
    // Theirs that end before this one starts only move it.
    while (next < others.length && others[next]!.a[1] < a[0]) {
      const o = others[next++]!;
      shift = o.b[1] - o.a[1];
    }
    if (next < others.length && others[next]!.a[0] <= a[1]) return null;
    out.push(...now.slice(at, a[0] + shift), ...to.slice(b[0], b[1]));
    at = a[1] + shift;
  }
  out.push(...now.slice(at));
  return out.join("\n");
}

/** Where line `n` (1-based) of `base` is in `mine`; for one that changed, the first line that took its place. */
export function movedLine(base: string, mine: string, n: number): number {
  let shift = 0;
  for (const { a, b } of diffRuns(base.split("\n"), mine.split("\n"))) {
    if (n - 1 < a[0]) break;
    if (n - 1 < a[1]) return b[0] + 1;
    shift = b[1] - a[1];
  }
  return n + shift;
}
