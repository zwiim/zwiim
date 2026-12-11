/** Limits and lists both apps' Agent UI drawings share. */

/** Deeper than any real layout; a guard against a reference loop the Host missed. */
export const MAX_DEPTH = 64;

/** The kinds a Chart draws; anything else draws as a bar chart. */
export const CHART_KINDS = ["bar", "line", "area", "pie", "donut", "scatter", "radar"] as const;

/** How many surfaces' person-set values an app keeps while it runs. */
export const MAX_KEPT_SURFACES = 100;

/** A Grid's column width, in points or pixels: its default and its bounds. */
export const GRID_COLUMN = { default: 200, min: 120, max: 480 } as const;

/** A Rating's stars: its default count and the most it shows. */
export const RATING_STARS = { default: 5, max: 10 } as const;

/** A Sparkline's drawing box (0..100 wide), and the band its line keeps to. */
export const SPARKLINE = { width: 100, height: 30, top: 4, bottom: 28 } as const;

/**
 * The A2UI icon names Zwiim's catalog takes. Each app maps every one to its
 * own Lucide icon (`Record<IconName, …>`), so the two maps can't drift.
 */
export const ICON_NAMES = [
  "accountCircle",
  "person",
  "add",
  "arrowBack",
  "arrowForward",
  "attachFile",
  "calendarToday",
  "event",
  "call",
  "phone",
  "camera",
  "photo",
  "check",
  "close",
  "delete",
  "download",
  "upload",
  "edit",
  "error",
  "warning",
  "info",
  "help",
  "favorite",
  "folder",
  "home",
  "locationOn",
  "lock",
  "mail",
  "menu",
  "moreHoriz",
  "moreVert",
  "notifications",
  "pause",
  "play",
  "payment",
  "refresh",
  "search",
  "send",
  "settings",
  "share",
  "shoppingCart",
  "star",
  "visibility",
  "visibilityOff",
] as const;

export type IconName = (typeof ICON_NAMES)[number];
