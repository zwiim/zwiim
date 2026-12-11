/**
 * The person's copy of each Agent UI surface while the app runs, by session,
 * surface and when it was shown. The chat card and the full-screen view draw
 * the same copy, so values follow the person between them and outlive a card
 * the list recycled. A restart starts again from the agent's values.
 */

import {
  applyMessages,
  createSurfaceState,
  MAX_KEPT_SURFACES,
  setPointer,
  type A2uiComponent,
  type A2uiMessage,
  type SurfaceState,
} from "@zwiim/agent-ui";
import type { AgentUiCard, AgentUiEvent, AgentUiOpened } from "@zwiim/sdk";

/** Where a surface's copy is kept. A surface deleted and made again is a new one. */
export const copyKey = (sessionId: string, card: Pick<AgentUiCard, "surface_id" | "shown_at">) =>
  `${sessionId}/${card.surface_id}/${card.shown_at}`;

/** What an agent's event did to a copy. */
export type EventStep = "applied" | "reread" | "ignored";

export class SurfaceCopies {
  private readonly copies = new Map<string, SurfaceState>();
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(private readonly max = MAX_KEPT_SURFACES) {}

  get(key: string): SurfaceState | undefined {
    const state = this.copies.get(key);
    if (state) this.keep(key, state);
    return state;
  }

  /**
   * The Host's copy, read with `agent_ui.open`: it becomes the copy unless
   * the person's is as new (same version or later). The new copy, or null
   * when the person's stays.
   */
  open(key: string, opened: AgentUiOpened, locale: string): SurfaceState | null {
    const copy = this.copies.get(key);
    if (copy && opened.version <= copy.version) return null;
    const fresh = createSurfaceState(
      opened.surface_id,
      opened.components as A2uiComponent[],
      opened.data_model,
      opened.version,
      locale,
    );
    this.put(key, fresh);
    return fresh;
  }

  /** A value the person set. */
  setValue(key: string, pointer: string, value: unknown) {
    const copy = this.copies.get(key);
    if (copy) this.put(key, { ...copy, data: setPointer(copy.data, pointer, value) });
  }

  /**
   * An agent's update: the next version applies on top of the person's
   * values; a gap means one was missed, so the surface is read again.
   */
  event(key: string, event: Pick<AgentUiEvent, "version" | "change" | "messages">): EventStep {
    const copy = this.copies.get(key);
    if (!copy || event.change !== "updated" || event.version <= copy.version) return "ignored";
    if (event.version !== copy.version + 1 || !event.messages) return "reread";
    this.put(key, applyMessages(copy, event.messages as unknown as A2uiMessage[], event.version));
    return "applied";
  }

  /** Calls `listener` whenever the copy at `key` changes; returns the way to stop. */
  subscribe(key: string, listener: () => void): () => void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(key);
    };
  }

  private put(key: string, state: SurfaceState) {
    this.keep(key, state);
    if (this.copies.size > this.max) this.copies.delete(this.copies.keys().next().value!);
    for (const l of [...(this.listeners.get(key) ?? [])]) l();
  }

  private keep(key: string, state: SurfaceState) {
    this.copies.delete(key);
    this.copies.set(key, state);
  }
}

/** The app's copies. */
export const surfaceCopies = new SurfaceCopies();
