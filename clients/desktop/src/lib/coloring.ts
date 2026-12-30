// A text's colors, kept line by line: an edit colors the lines it changes and those after them it bears on, not the
// text again, and a long text is colored a little at a time, so the window never waits for it.

import type { GrammarState } from "shiki/core";
import type { ThemedToken } from "@/lib/highlight";

/** Where the grammar stands between two lines; undefined before the first. */
type State = GrammarState | undefined;
/** Colors `line`, which begins with the grammar at `before`. */
export type ColorLine = (line: string, before: State) => { tokens: ThemedToken[]; after: State };

interface Colored {
  /** Null once what it was colored with is another. */
  line: string | null;
  before: State;
  tokens: ThemedToken[];
  after: State;
}

const same = (a: State, b: State): boolean =>
  a === b || (!!a && !!b && a.themes.every((t) => !!a.getInternalStack(t)?.equals(b.getInternalStack(t)!)));

export class Coloring {
  private lines: string[];
  /** Each line as it was last colored: right while its text is the same and the line before leaves the grammar as it did. */
  private done: (Colored | undefined)[] = [];
  /** Lines before this one are right. */
  private next = 0;
  /** The grammar fails on line `next`: it and those after it stay plain until the text is another. */
  private failed = false;
  private drawn: (ThemedToken[] | undefined)[] | null = null;

  constructor(
    public text: string,
    private readonly color: ColorLine,
  ) {
    this.lines = text.split("\n");
  }

  /** Another of the same text, to go its own way. */
  copy(): Coloring {
    const c = new Coloring(this.text, this.color);
    c.done = [...this.done];
    c.next = this.next;
    return c;
  }

  /** The grammar is another: every line is colored again, and has the colors it had until then. */
  forget(): void {
    this.done = this.done.map((d) => d && { ...d, line: null });
    this.next = 0;
    this.failed = false;
  }

  /** The text is `text` now: its lines before and after what changed keep the colors they had. */
  update(text: string): void {
    if (text === this.text) return;
    const was = this.lines;
    const now = text.split("\n");
    const most = Math.min(was.length, now.length);
    let head = 0;
    while (head < most && was[head] === now[head]) head++;
    let tail = 0;
    while (tail < most - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
    const done = new Array<Colored | undefined>(now.length);
    for (let i = 0; i < head; i++) done[i] = this.done[i];
    for (let i = 1; i <= tail; i++) done[now.length - i] = this.done[was.length - i];
    this.done = done;
    this.text = text;
    this.lines = now;
    this.next = Math.min(this.next, head);
    this.failed = false;
    this.drawn = null;
  }

  get finished(): boolean {
    return this.failed || this.next >= this.lines.length;
  }

  /** Color for about `ms`, and one line at least. */
  work(ms: number): void {
    const { lines, done } = this;
    const end = performance.now() + ms;
    for (let colored = 0; this.next < lines.length; this.next++) {
      const i = this.next;
      const line = lines[i]!;
      const before = done[i - 1]?.after;
      const was = done[i];
      if (was && was.line === line && same(was.before, before)) continue;
      if (colored++ && performance.now() >= end) return;
      try {
        done[i] = { line, before, ...this.color(line, before) };
      } catch {
        this.failed = true;
        return;
      }
      this.drawn = null;
    }
  }

  /** Each line's tokens, as far as they are known; the same array until one of them is another. */
  get tokens(): readonly (ThemedToken[] | undefined)[] {
    return (this.drawn ??= Array.from(this.lines, (_, i) => this.done[i]?.tokens));
  }
}
