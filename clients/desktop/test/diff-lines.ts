import type { FileLine } from "@zwiim/sdk";

/** Lines as they read in a diff: " kept", "-removed", "+added". */
export function diff(...rows: string[]): FileLine[] {
  let old = 1;
  let now = 1;
  return rows.map((r) =>
    r[0] === "-"
      ? { kind: "del", text: r.slice(1), old: old++, new: null }
      : r[0] === "+"
        ? { kind: "add", text: r.slice(1), old: null, new: now++ }
        : { kind: "ctx", text: r.slice(1), old: old++, new: now++ },
  );
}
/** `n` lines that are the same before and now. */
export const kept = (n: number, word = "line") => Array.from({ length: n }, (_, i) => ` ${word} ${i + 1}`);
