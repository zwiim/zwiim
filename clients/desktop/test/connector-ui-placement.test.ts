import { afterEach, describe, expect, it } from "vitest";
import { openOverlays } from "@/lib/overlays";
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
