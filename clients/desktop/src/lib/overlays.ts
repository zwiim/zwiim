/** A rectangle in the page's viewport coordinates. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A surface open over the page, and whether it is modal. */
export interface OpenOverlay {
  box: Box;
  modal: boolean;
}

/**
 * Popovers and menus (`data-overlay`), tooltips and modal dialogs and
 * drawers open now, in the page. One that is closing (hidden or inert while
 * its exit plays) is not counted. Native views drawn over the page (an MCP
 * App's webview) read these to keep out of their way.
 */
export function openOverlays(root: ParentNode = document): OpenOverlay[] {
  const found = root.querySelectorAll<HTMLElement>('[data-overlay], [role="tooltip"], [aria-modal="true"]');
  return [...found]
    .filter((el) => !el.closest('[aria-hidden="true"], [inert]'))
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { box: { x: r.x, y: r.y, width: r.width, height: r.height }, modal: el.getAttribute("aria-modal") === "true" };
    });
}

/** How far apart the points along an edge are hit-tested, in CSS pixels. */
const EDGE_STEP = 24;

/** Points from `from` to `to`, at most `EDGE_STEP` apart, both ends included. */
function along(from: number, to: number): number[] {
  const steps = Math.max(1, Math.ceil((to - from) / EDGE_STEP));
  return Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps);
}

/**
 * Whether anything in the page draws over part of `el`: a popup that isn't
 * marked as one, another tab or panel in front, a splash. Hit-tests its
 * whole edge, every few pixels, and its middle: whatever reaches over it
 * from outside crosses the edge. What `el` holds doesn't count.
 */
export function covered(el: HTMLElement): boolean {
  if (typeof document.elementFromPoint !== "function") return false;
  const r = el.getBoundingClientRect();
  const inset = 2;
  const [left, right, top, bottom] = [r.left + inset, r.right - inset, r.top + inset, r.bottom - inset];
  const xs = along(left, right);
  const ys = along(top, bottom);
  const points: [number, number][] = [
    ...xs.flatMap((x): [number, number][] => [
      [x, top],
      [x, bottom],
    ]),
    ...ys.flatMap((y): [number, number][] => [
      [left, y],
      [right, y],
    ]),
    [r.left + r.width / 2, r.top + r.height / 2],
  ];
  return points.some(([x, y]) => {
    const hit = document.elementFromPoint(x, y);
    return !hit || !el.contains(hit);
  });
}
