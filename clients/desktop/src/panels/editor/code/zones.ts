// Something of the app's between two lines of code: room for it among the lines, and over that room the element itself, since
// what stands under the text takes no presses. It scrolls with the lines, not sideways with them.

import type { editor } from "monaco-editor/editor/editor.api.js";
import type { CodeEditor } from "./monaco";

export interface Between {
  /** Stand after this line (1-based; 0 is before the first). */
  move(afterLine: number): void;
  resize(height: number): void;
  readonly height: number;
  remove(): void;
}

let made = 0;

/**
 * `el` after line `afterLine`, as wide as the code that shows. Without a `height` it is as tall as what is in it. Null for
 * `el` leaves the room empty. A lower `ordinal` stands higher, of what is after the same line.
 */
export function putBetween(on: CodeEditor, { afterLine, el, height, ordinal, onTall }: { afterLine: number; el: HTMLElement | null; height?: number; ordinal?: number; onTall?(): void }): Between {
  let id = "";
  let gone = false;
  const place = document.createElement("div");
  place.style.cssText = "position:absolute;container-type:inline-size";
  if (el) place.append(el);
  const zone: editor.IViewZone = {
    afterLineNumber: afterLine,
    heightInPx: height ?? 0,
    ordinal,
    domNode: document.createElement("div"),
    marginDomNode: null,
    onDomNodeTop: (top) => (place.style.top = `${top}px`),
  };
  const widget: editor.IOverlayWidget = { getId: () => widgetId, getDomNode: () => place, getPosition: () => null };
  const widgetId = `zwiim.between.${++made}`;
  const change = (run: (zones: editor.IViewZoneChangeAccessor) => void) => {
    // With its editor gone, so are its zones.
    if (!gone && on.getModel()) on.changeViewZones(run);
  };
  const fit = () => {
    const { contentLeft, contentWidth } = on.getLayoutInfo();
    place.style.left = `${contentLeft}px`;
    place.style.width = `${contentWidth}px`;
  };
  const resize = (next: number) => {
    if (zone.heightInPx === next) return;
    zone.heightInPx = next;
    change((zones) => zones.layoutZone(id));
    onTall?.();
  };
  if (el) {
    fit();
    on.addOverlayWidget(widget);
  }
  change((zones) => (id = zones.addZone(zone)));
  const layout = on.onDidLayoutChange(fit);
  const sized = el && height === undefined ? new ResizeObserver(() => resize(Math.ceil(el.getBoundingClientRect().height))) : null;
  if (el) sized?.observe(el);
  return {
    move(line) {
      // Said again even when it is the same: Monaco moves it with the lines put in above it, and does not tell.
      zone.afterLineNumber = line;
      change((zones) => zones.layoutZone(id));
    },
    resize,
    get height() {
      return zone.heightInPx ?? 0;
    },
    remove() {
      if (gone) return;
      change((zones) => zones.removeZone(id));
      gone = true;
      sized?.disconnect();
      layout.dispose();
      if (el) on.removeOverlayWidget(widget);
    },
  };
}
