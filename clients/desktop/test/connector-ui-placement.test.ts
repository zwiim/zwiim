import { afterEach, describe, expect, it } from "vitest";
import { covered, openOverlays } from "@/lib/overlays";
import { appBounds } from "@/panels/connector-ui/placement";

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const viewport = box(0, 100, 800, 600);
const slot = box(20, 200, 700, 360);

describe("appBounds", () => {
  it("places the app over its slot while the whole slot is in view", () => {
    expect(appBounds(slot, viewport, [])).toEqual(slot);
  });

  it("hides it while any of the slot is out of view, at either edge", () => {
    expect(appBounds(box(20, 90, 700, 360), viewport, [])).toBeNull();
    expect(appBounds(box(20, 400, 700, 360), viewport, [])).toBeNull();
  });

  it("hides it under an open menu over the slot, not one beside it", () => {
    const menu = { box: box(600, 300, 200, 150), modal: false };
    expect(appBounds(slot, viewport, [menu])).toBeNull();
    const beside = { box: box(730, 300, 60, 100), modal: false };
    expect(appBounds(slot, viewport, [beside])).toEqual(slot);
  });

  it("hides it while any dialog is open", () => {
    expect(appBounds(slot, viewport, [{ box: box(2000, 2000, 10, 10), modal: true }])).toBeNull();
  });
});

describe("openOverlays", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("finds open popovers, tooltips and dialogs, not closing ones", () => {
    document.body.innerHTML = `
      <div data-overlay role="menu" id="menu"></div>
      <div role="tooltip" id="tip"></div>
      <div role="dialog" aria-modal="true" id="dialog"></div>
      <div data-overlay aria-hidden="true" id="closing"></div>
      <div aria-hidden="true"><div role="dialog" aria-modal="true" id="ghost"></div></div>
    `;
    expect(openOverlays().map((o) => o.modal)).toEqual([false, false, true]);
  });
});

describe("covered", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  /** Hit-tests as a page would: `cover`'s box draws over everything else. */
  const page = (cover: { x: number; y: number; width: number; height: number } | null) => {
    document.body.innerHTML = `<div id="slot"><span id="note">Opening</span></div><div id="cover"></div>`;
    const slotEl = document.getElementById("slot")!;
    const coverEl = document.getElementById("cover")!;
    slotEl.getBoundingClientRect = () => DOMRect.fromRect(slot);
    const hits = (b: typeof slot, x: number, y: number) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;
    document.elementFromPoint = (x: number, y: number) =>
      cover && hits(cover, x, y) ? coverEl : hits(slot, x, y) ? document.getElementById("note") : document.body;
    return slotEl;
  };

  it("is clear while the slot, or what is in it, is on top", () => {
    expect(covered(page(null))).toBe(false);
  });

  it("is covered by anything drawn over any part of it: a menu, another tab, a splash", () => {
    expect(covered(page(box(600, 300, 200, 150)))).toBe(true);
    expect(covered(page(box(0, 0, 2000, 2000)))).toBe(true);
    expect(covered(page(box(340, 350, 60, 60)))).toBe(true);
  });

  it("is covered by a menu reaching over any stretch of its edge", () => {
    // A menu opened under the card, its top over the slot's bottom edge, clear of the corners and middle.
    expect(covered(page(box(100, 540, 150, 80)))).toBe(true);
    expect(covered(page(box(500, 150, 40, 60)))).toBe(true);
    expect(covered(page(box(690, 420, 80, 30)))).toBe(true);
  });

  it("is clear of what is only beside it", () => {
    expect(covered(page(box(730, 200, 60, 360)))).toBe(false);
  });
});
