// The line a file goes to: the one it was opened at, or the one the agent just changed. Each has a number, and is gone to
// once; numbers below zero are for what no `OpenAt` asked for.

import { useEffect, useState } from "react";
import type { FileLine } from "@zwiim/sdk";
import type { OpenAt } from "../center/tabs";
import { writingAt } from "../editor/review/writing";

export interface GoTo {
  line: number;
  n: number;
}

let flashes = 0;
const goTos = new Map<string, number>();
function numberOf(key: string): number {
  let n = goTos.get(key);
  if (n === undefined) goTos.set(key, (n = -1 - goTos.size));
  return n;
}

/** Following the text as it is written: a line each, below every other number to go to. */
const WRITING_GOES = -1e6;

/** Where the agent is in what it writes. */
export function toWriting(lines: readonly FileLine[]): GoTo | undefined {
  const line = writingAt(lines);
  return line ? { line, n: WRITING_GOES - line } : undefined;
}

/** The first line that changed in what takes a file's place, which `key` names; the one now there where lines were only taken out. */
export function toFirstChange(lines: readonly FileLine[], key: string): GoTo {
  const at = lines.findIndex((l) => l.kind !== "ctx");
  const line = lines.slice(at).find((l) => l.new !== null)?.new ?? Math.max(1, lines.filter((l) => l.new !== null).at(-1)?.new ?? 1);
  return { line, n: numberOf(key) };
}

export function useGoTo({
  openAt,
  ready,
  follow,
  flash,
  caughtUp,
}: {
  openAt: OpenAt | undefined;
  /** What is drawn has the line it was opened at. */
  ready: boolean;
  /** Goes to the lines that change on disk. */
  follow: boolean;
  /** Lines that just changed. */
  flash: { lines: ReadonlySet<number> } | null;
  /** What is drawn has them. */
  caughtUp: boolean;
}): GoTo | undefined {
  const [changed, setChanged] = useState<(GoTo & { openAt?: number }) | null>(null);
  useEffect(() => {
    if (!follow || !flash || !caughtUp) return;
    setChanged({ line: Math.min(...flash.lines) + 1, n: numberOf(`flash-${++flashes}`), openAt: openAt?.n });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash, caughtUp]);
  if (changed && changed.openAt === openAt?.n) return changed;
  return openAt?.line && ready ? { line: openAt.line, n: openAt.n } : undefined;
}
