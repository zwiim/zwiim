/**
 * One Agent UI surface: the person's copy of its data, and its components
 * drawn from the root. Everything recomputes from that copy on each change,
 * so a slider moves the totals and chart with no call to the agent.
 */

import { useCallback, useMemo, useState, type FocusEvent } from "react";
import { Node, SurfaceContext, type SurfaceAction } from "./components";
import { applyMessages, setPointer } from "./store";
import type { A2uiMessage, SurfaceState } from "./types";

export type { SurfaceAction };

/**
 * The person's copy of a surface. `applyUpdate` applies the agent's update
 * messages on top of it, so values they set and the agent didn't touch stay;
 * `replace` starts again from the Host's copy.
 */
export function useSurfaceState(initial: SurfaceState) {
  const [state, setState] = useState(initial);
  const setValue = useCallback(
    (pointer: string, value: unknown) => setState((s) => ({ ...s, data: setPointer(s.data, pointer, value) })),
    [],
  );
  const applyUpdate = useCallback(
    (messages: readonly A2uiMessage[], version: number) => setState((s) => applyMessages(s, messages, version)),
    [],
  );
  const replace = useCallback((next: SurfaceState) => setState(next), []);
  return { state, setValue, applyUpdate, replace };
}

export interface SurfaceHandlers {
  onAction(action: SurfaceAction): void;
  /** A link the person clicked; the caller confirms before opening it. */
  onOpenUrl(url: string): void;
}

/** Draws `state` from its `root` component; inputs write through `setValue`. */
export function SurfaceView({
  state,
  setValue,
  onAction,
  onOpenUrl,
}: SurfaceHandlers & { state: SurfaceState; setValue(pointer: string, value: unknown): void }) {
  const ctx = useMemo(() => ({ state, setValue, onAction, onOpenUrl }), [state, setValue, onAction, onOpenUrl]);
  return (
    <SurfaceContext.Provider value={ctx}>
      <div className="text-ui flex flex-col gap-3" data-a2ui-surface onFocus={holdHeight} onBlur={letGo}>
        <Node id="root" />
      </div>
    </SurfaceContext.Provider>
  );
}

/** What a person types into; a search narrowing a table is the case in mind. */
const TYPED = "input:not([type=checkbox]):not([type=radio]), textarea";

/**
 * While the person types in a field, the surface keeps the height it had: a
 * search that narrows a table would otherwise resize the chat's row on every
 * key, and the chat measures and redraws its rows each time. It settles when
 * they leave the field.
 */
function holdHeight(e: FocusEvent<HTMLDivElement>) {
  if (e.target instanceof Element && e.target.matches(TYPED)) e.currentTarget.style.minHeight = `${e.currentTarget.offsetHeight}px`;
}

function letGo(e: FocusEvent<HTMLDivElement>) {
  e.currentTarget.style.minHeight = "";
}

/** A surface that keeps its own copy, from `initial`. */
export function Surface({ initial, ...handlers }: SurfaceHandlers & { initial: SurfaceState }) {
  const { state, setValue } = useSurfaceState(initial);
  return <SurfaceView state={state} setValue={setValue} {...handlers} />;
}
