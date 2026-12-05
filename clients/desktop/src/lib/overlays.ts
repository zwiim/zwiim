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

/**
 * Whether anything in the page draws over part of `el`: a popup that isn't
 * marked as one, another tab or panel in front, a splash. Hit-tests its
 * corners, edges and middle; what `el` holds doesn't count.
 */
export function covered(el: HTMLElement): boolean {
  if (typeof document.elementFromPoint !== "function") return false;
  const r = el.getBoundingClientRect();
  const inset = 2;
  const xs = [r.left + inset, r.left + r.width / 2, r.right - inset];
  const ys = [r.top + inset, r.top + r.height / 2, r.bottom - inset];
  return xs.some((x) =>
    ys.some((y) => {
      const top = document.elementFromPoint(x, y);
      return !top || !el.contains(top);
    }),
  );
}
