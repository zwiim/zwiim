// Node's own (file-less) localStorage shadows jsdom's; tests get an
// in-memory one, emptied before each test. (Node-environment tests have no
// window.)
import { afterEach, beforeEach } from "vitest";

const storage = new Map<string, string>();
if (typeof window !== "undefined") {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, String(v)),
      removeItem: (k: string) => void storage.delete(k),
      clear: () => storage.clear(),
    },
  });
}
beforeEach(() => storage.clear());

// jsdom's window is 1024 wide, which the shell lays out with drawers. Tests
// start in a desktop window wide enough to dock both sides; one can resize.
if (typeof window !== "undefined") {
  beforeEach(() => Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 }));
}

// Node's object URLs refuse jsdom's Blob; previews make them for images and
// downloads, so tests get stand-ins.
if (typeof window !== "undefined") {
  let next = 0;
  URL.createObjectURL = () => `blob:zwiim-test/${++next}`;
  URL.revokeObjectURL = () => {};
}

// jsdom lays nothing out, so every element is 0px tall and the transcript's
// windowed history would mount no rows. The transcript gets a height (rows
// stay 0px, so all of them fit); a test can set its own on an element.
/** What the Editor's code is drawn in, one text or two. */
const drawsCode = (el: HTMLElement) => el.dataset.code !== undefined || el.classList.contains("monaco-diff-editor");
if (typeof window !== "undefined") {
  const base = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.dataset.testid === "transcript") return 1000;
      // The Editor's code draws the lines it has room for.
      if (drawsCode(this)) return 1000;
      return base?.get?.call(this) ?? 0;
    },
  });
}

if (typeof window !== "undefined") {
  const base = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return drawsCode(this) ? 1000 : (base?.get?.call(this) ?? 0);
    },
  });
}

// jsdom has no matchMedia, so motion code would read "can't tell". Tests run with the system's Reduce motion off,
// as most people's is; a test can stub its own.
if (typeof window !== "undefined" && !window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// A closed dialog plays its exit from a copy for 150ms; the copies of a test's last dialogs go with the test.
if (typeof window !== "undefined") {
  afterEach(() => document.querySelectorAll("[data-dialog-ghost]").forEach((g) => g.remove()));
}

// jsdom has no layout observers; the Agent UI's Radix slider, Embla carousel
// and recharts read them. Quiet stand-ins (a test can install its own).
if (typeof window !== "undefined") {
  class Quiet {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  globalThis.ResizeObserver ??= Quiet as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= Quiet as unknown as typeof IntersectionObserver;
}

// jsdom measures no text; the Editor's code asks a Range for its boxes.
if (typeof window !== "undefined") {
  Range.prototype.getClientRects ??= () => [new DOMRect()] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
}

// jsdom draws nothing: Monaco (the Editor's code) paints its minimap and rulers on a canvas, and asks for these two.
if (typeof window !== "undefined") {
  const pen = new Proxy({} as Record<string | symbol, unknown>, {
    get: (own, key) =>
      key in own
        ? own[key]
        : key === "measureText"
          ? (text: string) => ({ width: text.length * 8 })
          : key === "createImageData" || key === "getImageData"
            ? (...at: number[]) => ({ data: new Uint8ClampedArray(4 * (at.at(-2) || 1) * (at.at(-1) || 1)), width: at.at(-2), height: at.at(-1) })
            : /ratio$/i.test(String(key))
              ? undefined
              : () => undefined,
    set: (own, key, value) => Reflect.set(own, key, value),
  });
  HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === "2d" ? pen : null)) as never;
  document.queryCommandSupported ??= () => false;
  globalThis.CSS ??= {} as typeof CSS;
  CSS.escape ??= (s) => s.replace(/[^\w-]/g, (c) => `\\${c}`);
}

// Nor does it measure letters: Monaco reads how wide each is from rows of 256 it draws off the page, and divides by it.
if (typeof window !== "undefined") {
  const base = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      const off = this.parentElement?.parentElement?.style.top === "-50000px";
      return off ? 8 * 256 : (base?.get?.call(this) ?? 0);
    },
  });
}

// Under Node Monaco asks the process which system this is; the app asks the browser. Told there is no process, so does Monaco.
if (typeof window !== "undefined") Object.assign(globalThis, { vscode: { process: 0 } });
