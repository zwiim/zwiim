/**
 * A surface's components and data, and how A2UI values read from them
 * (bindings, function calls, template items). Pure: every change returns a
 * new state, so React redraws what read it.
 */

import { A2uiEvalError, MAX_CALL_DEPTH, callFunction, type FunctionContext } from "./functions";
import type { A2uiComponent, A2uiMessage, Scope, SurfaceState } from "./types";

export function createSurfaceState(
  surfaceId: string,
  components: readonly A2uiComponent[],
  data: unknown,
  version: number,
  locale: string,
): SurfaceState {
  return { surfaceId, components: new Map(components.map((c) => [c.id, c])), data: data ?? {}, version, locale };
}

const unescape = (token: string) => token.replace(/~1/g, "/").replace(/~0/g, "~");

function tokens(pointer: string): string[] {
  if (pointer === "" || pointer === "/") return [];
  return pointer.replace(/^\//, "").split("/").map(unescape);
}

/** The value at JSON Pointer `pointer`, or `undefined`. */
export function getPointer(data: unknown, pointer: string): unknown {
  let at = data;
  for (const token of tokens(pointer)) {
    if (at === null || typeof at !== "object" || !Object.prototype.hasOwnProperty.call(at, token)) return undefined;
    at = (at as Record<string, unknown>)[token];
  }
  return at;
}

/** `data` with `value` at `pointer` (removed when `value` is `undefined`), parents made as needed. */
export function setPointer(data: unknown, pointer: string, value: unknown): unknown {
  const path = tokens(pointer);
  const put = (at: unknown, i: number): unknown => {
    if (i === path.length) return value;
    const key = path[i]!;
    if (Array.isArray(at)) {
      const copy = [...at];
      const index = key === "-" ? copy.length : Number(key);
      if (i === path.length - 1 && value === undefined) copy.splice(index, 1);
      else copy[index] = put(copy[index], i + 1);
      return copy;
    }
    const copy: Record<string, unknown> = at !== null && typeof at === "object" ? { ...(at as object) } : {};
    if (i === path.length - 1 && value === undefined) delete copy[key];
    else copy[key] = put(copy[key], i + 1);
    return copy;
  };
  return put(data, 0);
}

/** A template item's pointer joined with a relative one. */
export function absolute(pointer: string, scope: Scope | undefined): string {
  if (pointer.startsWith("/") || !scope) return pointer.startsWith("/") ? pointer : `/${pointer}`;
  return pointer === "" ? scope.path : `${scope.path}/${pointer}`;
}

/** Applies the agent's update messages to the person's copy, as A2UI says: each touches only what it names. */
export function applyMessages(state: SurfaceState, messages: readonly A2uiMessage[], version: number): SurfaceState {
  let next: SurfaceState = { ...state, version };
  for (const message of messages) {
    if ("createSurface" in message) {
      const created = message.createSurface;
      next = createSurfaceState(created.surfaceId, created.components ?? [], created.dataModel, version, state.locale);
    } else if ("updateComponents" in message) {
      const components = new Map(next.components);
      for (const c of message.updateComponents.components) components.set(c.id, c);
      next = { ...next, components };
    } else if ("updateDataModel" in message) {
      const { path = "/", value } = message.updateDataModel;
      next = { ...next, data: tokens(path).length === 0 ? (value ?? {}) : setPointer(next.data, path, value) };
    } else if ("deleteSurface" in message) {
      next = { ...next, deleted: true };
    }
  }
  return next;
}

/**
 * What an A2UI value is now: literals as they are, `{"@path"}` read from the
 * data, `{"@call"}` worked out (args first), objects and lists member by member.
 */
export function resolve(value: unknown, state: SurfaceState, scope?: Scope, depth = 0): unknown {
  if (Array.isArray(value)) return value.map((v) => resolve(v, state, scope, depth));
  if (value === null || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  if (typeof obj["@path"] === "string") return getPointer(state.data, absolute(obj["@path"], scope));
  if (typeof obj["@call"] === "string") {
    const name = obj["@call"];
    if (name === "@index") {
      if (!scope) throw new A2uiEvalError("EXECUTION_ERROR", "@index is only for list templates.");
      return scope.index;
    }
    if (depth + 1 > MAX_CALL_DEPTH) {
      throw new A2uiEvalError("EXECUTION_ERROR", `Calls nest at most ${MAX_CALL_DEPTH} deep.`);
    }
    const args = resolve(obj.args ?? {}, state, scope, depth + 1) as Record<string, unknown>;
    const ctx: FunctionContext = {
      locale: state.locale,
      read: (pointer) => getPointer(state.data, absolute(pointer, scope)),
    };
    return callFunction(name, args, ctx);
  }
  return Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [k.startsWith("@@") ? k.slice(1) : k, resolve(v, state, scope, depth)]),
  );
}
