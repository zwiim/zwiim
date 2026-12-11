/** How a surface's components hang together: children, bindings and checks. */

import { asBoolean, displayValue } from "./functions";
import { absolute, getPointer, resolve } from "./store";
import type { A2uiComponent, Scope, SurfaceState } from "./types";

/**
 * The nodes a `children` prop names: its ids, or its template's component once per item of the
 * list at its path (each in its item's scope). A template that isn't one names none.
 */
export function childNodes(list: unknown, state: SurfaceState, scope?: Scope): { id: string; scope?: Scope }[] {
  if (Array.isArray(list)) return list.map((id) => ({ id: String(id), scope }));
  if (list && typeof list === "object") {
    const { componentId, path } = list as { componentId?: unknown; path?: unknown };
    if (typeof componentId !== "string" || typeof path !== "string") return [];
    const at = absolute(path, scope);
    const items = getPointer(state.data, at);
    if (!Array.isArray(items)) return [];
    return items.map((_, index) => ({ id: componentId, scope: { path: `${at}/${index}`, index } }));
  }
  return [];
}

/** A prop's binding pointer, when its value is `{"@path"}`. */
export function pointerOf(value: unknown, scope?: Scope): string | null {
  return value && typeof value === "object" && typeof (value as { "@path"?: unknown })["@path"] === "string"
    ? absolute((value as { "@path": string })["@path"], scope)
    : null;
}

/** The messages of the `@checks` that fail now. */
export function failedChecks(c: A2uiComponent, state: SurfaceState, scope?: Scope): string[] {
  const checks = c["@checks"];
  if (!Array.isArray(checks)) return [];
  return checks.flatMap((check: { condition?: unknown; message?: unknown }) =>
    asBoolean(resolve(check.condition, state, scope)) ? [] : [displayValue(resolve(check.message, state, scope))],
  );
}
