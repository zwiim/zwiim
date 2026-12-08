import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { throttledStore } from "../src/host/throttle";

function source(initial: number) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set(next: number) {
      state = next;
      for (const l of [...listeners]) l();
    },
    listeners,
  };
}

describe("throttledStore", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("tells a change after a quiet spell at once", () => {
    const s = source(0);
    const c = throttledStore(s, 100);
    const heard = vi.fn();
    c.subscribe(heard);
    s.set(1);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(c.getState()).toBe(1);
  });

  it("tells a burst of changes once more, with the last state, after the interval", () => {
    const s = source(0);
    const c = throttledStore(s, 100);
    const heard = vi.fn();
    c.subscribe(heard);
    s.set(1);
    s.set(2);
    s.set(3);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(c.getState()).toBe(1);
    vi.advanceTimersByTime(100);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(c.getState()).toBe(3);
  });

  it("reads the source while nothing listens", () => {
    const s = source(0);
    const c = throttledStore(s, 100);
    s.set(5);
    expect(c.getState()).toBe(5);
  });

  it("lets go of the source and a pending tell when the last listener leaves", () => {
    const s = source(0);
    const c = throttledStore(s, 100);
    const heard = vi.fn();
    const off = c.subscribe(heard);
    s.set(1);
    s.set(2);
    off();
    vi.advanceTimersByTime(100);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(s.listeners.size).toBe(0);
  });
});
