// jsdom cannot render xterm: stand-ins for it and its addons that keep what
// the app wrote and asked, for tests to read. Mock with
//   vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));

type Listener<T> = (e: T) => void;

function emitter<T>() {
  const listeners = new Set<Listener<T>>();
  const on = (l: Listener<T>) => {
    listeners.add(l);
    return { dispose: () => listeners.delete(l) };
  };
  return { on, fire: (e: T) => listeners.forEach((l) => l(e)) };
}

export const xterms: FakeTerminal[] = [];

export class FakeTerminal {
  options: Record<string, unknown>;
  lines: string[] = [""];
  cleared = 0;
  focused = 0;
  selection = "";
  keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
  linkProviders: { provideLinks(y: number, cb: (links: any[] | undefined) => void): void }[] = [];
  private selectionChanged = emitter<void>();
  constructor(options: Record<string, unknown> = {}) {
    this.options = { ...options };
    xterms.push(this);
  }
  get buffer() {
    const lines = this.lines;
    return {
      active: {
        length: lines.length,
        getLine: (i: number) =>
          i < lines.length ? { isWrapped: false, translateToString: () => lines[i] ?? "" } : undefined,
      },
    };
  }
  loadAddon() {}
  open() {}
  focus() {
    this.focused++;
  }
  reset() {
    this.lines = [""];
  }
  clear() {
    this.cleared++;
    this.lines = [""];
  }
  write(data: string) {
    const parts = data.split(/\r?\n/);
    this.lines[this.lines.length - 1] += parts[0];
    this.lines.push(...parts.slice(1));
  }
  dispose() {}
  onData() {
    return { dispose() {} };
  }
  onResize() {
    return { dispose() {} };
  }
  onSelectionChange(l: () => void) {
    return this.selectionChanged.on(l);
  }
  hasSelection() {
    return this.selection !== "";
  }
  getSelection() {
    return this.selection;
  }
  clearSelection() {
    this.select("");
  }
  /** The person selects `text` (test helper). */
  select(text: string) {
    this.selection = text;
    this.selectionChanged.fire();
  }
  attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) {
    this.keyHandler = h;
  }
  registerLinkProvider(p: FakeTerminal["linkProviders"][number]) {
    this.linkProviders.push(p);
    return { dispose: () => {} };
  }
  /** The links xterm would draw on buffer line `y` (1-based). */
  linksAt(y: number): any[] {
    let found: any[] = [];
    for (const p of this.linkProviders) p.provideLinks(y, (links) => (found = [...found, ...(links ?? [])]));
    return found;
  }
}

export const searches: FakeSearchAddon[] = [];

export class FakeSearchAddon {
  asked: { query: string; backwards: boolean }[] = [];
  /** What the next search reports. */
  results = { resultIndex: 0, resultCount: 0 };
  private changed = emitter<{ resultIndex: number; resultCount: number }>();
  constructor() {
    searches.push(this);
  }
  onDidChangeResults = (l: Listener<{ resultIndex: number; resultCount: number }>) => this.changed.on(l);
  findNext(query: string) {
    this.asked.push({ query, backwards: false });
    this.changed.fire(this.results);
    return this.results.resultCount > 0;
  }
  findPrevious(query: string) {
    this.asked.push({ query, backwards: true });
    this.changed.fire(this.results);
    return this.results.resultCount > 0;
  }
  clearDecorations() {}
  clearActiveDecoration() {}
}

export const webLinks: FakeWebLinksAddon[] = [];

export class FakeWebLinksAddon {
  constructor(
    public handler: (e: MouseEvent, uri: string) => void,
    public options: unknown,
  ) {
    webLinks.push(this);
  }
}
