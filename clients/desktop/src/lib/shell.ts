// The shell's frame (DESIGN.md "Shell and widths"): the side columns' sizes,
// and how the window's width decides whether each one docks or opens as a drawer.

import { useEffect, useState } from "react";

/** The sidebar's width: where it starts, and how far a drag takes it. */
export const SIDEBAR = { initial: 240, min: 200, max: 360 } as const;
/** The right panel's width. */
export const PANEL = { initial: 360, min: 300, max: 720 } as const;
/** The center never narrows past this beside a docked panel. */
export const CENTER_MIN = 480;
/** Between 1100 and 1439 the panel docks only if the chat keeps this much. */
export const CHAT_KEEP = 560;

/** Docked beside the center, a 41px rail that opens as a drawer, or no column and a ☰. */
export type SideMode = "docked" | "rail" | "overlay";
/** Docked beside the center, or a drawer over it (overlay: the narrowest windows). */
export type PanelMode = "docked" | "drawer" | "overlay";

/**
 * The widest the panel can be and still dock beside the center, with `sidebar`
 * the width the docked sidebar takes. Under 1100 it never docks.
 */
export function panelRoom(window: number, sidebar: number): number {
  if (window < 1100) return 0;
  // 1100–1439 the chat keeps 560; wider, the center keeps 480.
  return window - sidebar - (window >= 1440 ? CENTER_MIN : CHAT_KEEP);
}

/**
 * The width table: `window` is the window's width, `sidebar` what the sidebar
 * takes when docked, `panel` the panel's stored width. From 1100 the panel
 * docks wherever the room left for it holds its minimum, at its stored width
 * or the room, whichever is less; `panelWidth` is the width it shows at
 * (docked, the narrower of the two; otherwise the stored width). The stored
 * width itself stays, for a wider window.
 */
export function shellMode({ window, sidebar, panel }: { window: number; sidebar: number; panel: number }): {
  sidebar: SideMode;
  panel: PanelMode;
  panelWidth: number;
} {
  if (window < 860) return { sidebar: "overlay", panel: "overlay", panelWidth: panel };
  const room = panelRoom(window, sidebar);
  const docks = room >= PANEL.min;
  return {
    sidebar: window >= 1100 ? "docked" : "rail",
    panel: docks ? "docked" : "drawer",
    panelWidth: docks ? Math.min(panel, room) : panel,
  };
}

/** The Editor's tool rail. */
export const EDITOR_RAIL = 64;
/** The Editor's Explorer: where its width starts, and how far a drag takes it. */
export const EXPLORER = { initial: 264, min: 200, max: 420 } as const;
/** The conversation beside the Editor's code. */
export const EDITOR_CHAT = { initial: 400, min: 320, max: 560 } as const;
/** Under this the Explorer has no column: it opens as a drawer from the rail. */
export const EXPLORER_DOCKS = 900;

/**
 * The Editor's width table. The conversation sits beside the code while the
 * code keeps `CENTER_MIN` next to a conversation of its minimum or more, at its
 * stored width or the room, whichever is less; otherwise only the composer
 * docks, under the code. `chatWidth` is the width it shows at (docked under
 * the code, the stored width, for a wider window), and `explorerWidth` the
 * Explorer's: a wide one gives way before the code does.
 */
export function editorMode({
  window,
  explorer,
  chat,
  explorerHidden,
  chatHidden,
}: {
  window: number;
  explorer: number;
  chat: number;
  explorerHidden: boolean;
  chatHidden: boolean;
}): { explorer: "docked" | "drawer"; chat: "side" | "dock"; chatWidth: number; explorerWidth: number } {
  const docks = window >= EXPLORER_DOCKS;
  const beyond = window - EDITOR_RAIL - CENTER_MIN;
  const explorerWidth = docks ? Math.max(EXPLORER.min, Math.min(explorer, beyond)) : explorer;
  const room = beyond - (docks && !explorerHidden ? explorerWidth : 0);
  // Too narrow for the Explorer is too narrow for the conversation, though its column went.
  const beside = docks && !chatHidden && room >= EDITOR_CHAT.min;
  return {
    explorer: docks ? "docked" : "drawer",
    chat: beside ? "side" : "dock",
    chatWidth: beside ? Math.min(chat, room) : chat,
    explorerWidth,
  };
}

/** The window's width, following resizes at most once a frame. */
export function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setWidth(window.innerWidth);
      });
    };
    window.addEventListener("resize", onResize);
    // A resize between the first render and this effect still counts.
    setWidth(window.innerWidth);
    return () => {
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(frame);
    };
  }, []);
  return width;
}
