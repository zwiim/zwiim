// The file drawn small at the right edge: its shape, what changed in it and which part is on screen. A press goes there. It
// is a picture of what the code already says, so a screen reader is not told of it.

import type { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { lineLook } from "./surface";

const WIDTH = 66;
/** A line's height in it, and the strip of that which is drawn. */
const LINE = 3;
const INK = 2;
const EDGE = 8;

/** The first line drawn, so what is on screen stays in view as a file taller than the overview scrolls. */
export function firstDrawn(lines: number, fits: number, scrolled: number): number {
  return lines <= fits ? 0 : Math.round((lines - fits) * Math.min(1, Math.max(0, scrolled)));
}

class Overview {
  readonly canvas = document.createElement("canvas");
  private frame = 0;
  private first = 0;
  private readonly sized: ResizeObserver;
  /** The theme, the palette and the colour vision are set on the page. */
  private readonly themed: MutationObserver;
  constructor(readonly view: EditorView) {
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.className = "absolute inset-y-0 right-0 z-2 cursor-default";
    this.canvas.style.width = `${WIDTH}px`;
    this.canvas.style.height = "100%";
    view.dom.append(this.canvas);
    view.scrollDOM.addEventListener("scroll", this.later, { passive: true });
    this.canvas.addEventListener("pointerdown", this.press);
    this.canvas.addEventListener("pointermove", this.drag);
    this.sized = new ResizeObserver(this.later);
    this.sized.observe(this.canvas);
    this.themed = new MutationObserver(this.later);
    this.themed.observe(document.documentElement, { attributes: true });
    this.later();
  }
  update(u: ViewUpdate) {
    if (u.docChanged || u.geometryChanged || u.startState.facet(lineLook) !== u.state.facet(lineLook)) this.later();
  }
  destroy() {
    cancelAnimationFrame(this.frame);
    this.sized.disconnect();
    this.themed.disconnect();
    this.view.scrollDOM.removeEventListener("scroll", this.later);
    this.canvas.remove();
  }
  private readonly later = () => {
    if (!this.frame) this.frame = requestAnimationFrame(this.draw);
  };
  private readonly go = (y: number) => {
    const { doc } = this.view.state;
    const line = doc.line(Math.max(1, Math.min(doc.lines, this.first + Math.floor((y - EDGE) / LINE) + 1)));
    this.view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
  };
  private readonly press = (e: PointerEvent) => {
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.go(e.offsetY);
  };
  private readonly drag = (e: PointerEvent) => {
    if (this.canvas.hasPointerCapture(e.pointerId)) this.go(e.offsetY);
  };
  private readonly draw = () => {
    this.frame = 0;
    const height = this.canvas.clientHeight;
    const pen = height ? this.canvas.getContext("2d") : null;
    if (!pen) return;
    const scale = window.devicePixelRatio || 1;
    // Sizing it makes it anew, which is too much for every frame of a scroll.
    const size = [Math.round(WIDTH * scale), Math.round(height * scale)] as const;
    if (this.canvas.width !== size[0]) this.canvas.width = size[0];
    if (this.canvas.height !== size[1]) this.canvas.height = size[1];
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, WIDTH, height);
    const { scrollDOM, state } = this.view;
    const look = state.facet(lineLook);
    const style = getComputedStyle(this.canvas);
    const color = (name: string) => style.getPropertyValue(name);
    const fits = Math.floor((height - 2 * EDGE) / LINE);
    const beyond = scrollDOM.scrollHeight - scrollDOM.clientHeight;
    this.first = firstDrawn(state.doc.lines, fits, beyond > 0 ? scrollDOM.scrollTop / beyond : 0);
    const y = (n: number) => EDGE + (n - 1 - this.first) * LINE;
    const lineAtHeight = (h: number) => state.doc.lineAt(this.view.lineBlockAtHeight(h).from).number;
    pen.fillStyle = color("--accent");
    const [top, bottom] = [lineAtHeight(scrollDOM.scrollTop), lineAtHeight(scrollDOM.scrollTop + scrollDOM.clientHeight)];
    pen.fillRect(0, y(top), WIDTH, (bottom - top + 1) * LINE);
    const ink = { plain: color("--faint"), add: color("--done"), del: color("--destructive") };
    for (let n = this.first + 1; n <= Math.min(state.doc.lines, this.first + fits); n++) {
      const { text } = state.doc.line(n);
      const own = look(n - 1);
      const kind = own.changed || own.text?.includes("bg-add") ? "add" : own.text?.includes("bg-del") ? "del" : "plain";
      const from = text.length - text.trimStart().length;
      const width = Math.min(WIDTH - 2 * EDGE - Math.min(from, 24), text.trim().length);
      pen.fillStyle = ink[kind];
      pen.globalAlpha = kind === "plain" ? 0.5 : 0.9;
      if (width > 0) pen.fillRect(EDGE + Math.min(from, 24), y(n), width, INK);
      // A change is seen by more than its colour: it has a mark at the edge too.
      if (kind !== "plain") pen.fillRect(0, y(n), 3, LINE);
    }
    pen.globalAlpha = 1;
  };
}

/** Beside the code, which gives it its width. */
export const overview: Extension = [
  ViewPlugin.define((view) => new Overview(view)),
  // The box under selected lines, as wide as the code that shows, leaves the room out too.
  EditorView.theme({ "&": { "--overview": `${WIDTH}px` }, ".cm-scroller": { marginRight: `${WIDTH}px` } }),
];
