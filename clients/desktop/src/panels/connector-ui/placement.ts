import type { Box, OpenOverlay } from "@/lib/overlays";

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const inside = (a: Box, b: Box) =>
  a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;

/**
 * Where an MCP App's webview goes: over its `slot`, or nowhere (`null`). A
 * native view can't be clipped by the page, so it shows only while the whole
 * slot is inside the transcript's `viewport`, no open menu, popover or
 * tooltip overlaps it, and no dialog is open (Connector UI design §5.5).
 */
export function appBounds(slot: Box, viewport: Box, overlays: readonly OpenOverlay[]): Box | null {
  if (!inside(slot, viewport)) return null;
  if (overlays.some((o) => o.modal || overlaps(o.box, slot))) return null;
  return slot;
}
