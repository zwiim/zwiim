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
