/** Limits and lists both apps' Agent UI drawings share. */

/** Deeper than any real layout; a guard against a reference loop the Host missed. */
export const MAX_DEPTH = 64;

/** The kinds a Chart draws; anything else draws as a bar chart. */
export const CHART_KINDS = ["bar", "line", "area", "pie", "donut", "scatter", "radar"] as const;
