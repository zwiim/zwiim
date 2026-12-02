import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUSY_MS, usePanelBusy } from "@/lib/panel-busy";
import { autoOpenAction } from "@/panels/browser-auto-open";
import { needsYou, pipView, PIP, ZOOM_WIDTH } from "@/panels/BrowserPip";

afterEach(cleanup);

describe("auto-open rule", () => {
  const base = { setting: "show" as const, shown: true, onBrowser: false, busy: false, docked: true };

  it("opens a closed panel on Browser, switches an idle one, and shows it small to a busy person", () => {
    expect(autoOpenAction({ ...base, shown: false })).toBe("open");
    expect(autoOpenAction({ ...base, shown: false, busy: true })).toBe("open");
    expect(autoOpenAction(base)).toBe("switch");
    expect(autoOpenAction({ ...base, busy: true })).toBe("small");
  });

  it("leaves a Browser already on screen alone", () => {
    expect(autoOpenAction({ ...base, onBrowser: true })).toBe("none");
    expect(autoOpenAction({ ...base, onBrowser: true, setting: "small" })).toBe("none");
    // Selected but hidden is not on screen.
    expect(autoOpenAction({ ...base, onBrowser: true, shown: false })).toBe("open");
  });

  it("never opens a drawer over the chat: it shows small", () => {
    expect(autoOpenAction({ ...base, shown: false, docked: false })).toBe("small");
  });

  it("follows the setting: Show it small never switches, Don't does nothing", () => {
    expect(autoOpenAction({ ...base, setting: "small" })).toBe("small");
    expect(autoOpenAction({ ...base, setting: "small", shown: false })).toBe("small");
    expect(autoOpenAction({ ...base, setting: "off" })).toBe("none");
    expect(autoOpenAction({ ...base, setting: "off", shown: false })).toBe("none");
    expect(autoOpenAction({ ...base, setting: "off", busy: true })).toBe("none");
  });
});

describe("busy in the panel", () => {
  function setup() {
    let panel!: HTMLDivElement;
    let outside!: HTMLDivElement;
    const hook = renderHook(() => {
      const ref = useRef<HTMLDivElement>(null);
      return { ref, busy: usePanelBusy(ref) };
    });
    const view = render(
      <>
        <div ref={(n) => void (hook.result.current.ref.current = n)} data-testid="panel">
          <div ref={(n) => void (panel = n!)} />
          <textarea aria-label="Commit message" />
          <input aria-label="Ask about this line" />
          <input type="checkbox" aria-label="Viewed" />
          <div className="xterm">
            <textarea aria-label="Terminal input" />
          </div>
        </div>
        <div ref={(n) => void (outside = n!)} />
        <textarea aria-label="Composer" />
        <textarea data-file-editor="" aria-label="File text" />
      </>,
    );
    return { busy: () => hook.result.current.busy(), panel: () => panel, outside: () => outside, view };
  }

  it("is busy for a few seconds after a press or a key in the panel", () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      expect(s.busy()).toBe(false);
      fireEvent.pointerDown(s.outside());
      expect(s.busy()).toBe(false);
      fireEvent.pointerDown(s.panel());
      expect(s.busy()).toBe(true);
      act(() => vi.advanceTimersByTime(BUSY_MS + 1));
      expect(s.busy()).toBe(false);
      // Typing in the panel (its terminal, say).
      fireEvent.keyDown(s.panel(), { key: "l" });
      expect(s.busy()).toBe(true);
      act(() => vi.advanceTimersByTime(BUSY_MS - 100));
      expect(s.busy()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is busy while typing in a field of the panel, a terminal included, and not in one elsewhere", () => {
    const s = setup();
    for (const name of ["Commit message", "Ask about this line", "Terminal input"]) {
      (s.view.getByLabelText(name) as HTMLElement).focus();
      expect(s.busy(), name).toBe(true);
    }
    (s.view.getByLabelText("Viewed") as HTMLElement).focus();
    expect(s.busy()).toBe(false);
    (s.view.getByLabelText("Composer") as HTMLElement).focus();
    expect(s.busy()).toBe(false);
  });

  it("is busy while a file is being edited", () => {
    const s = setup();
    (s.view.getByLabelText("File text") as HTMLTextAreaElement).focus();
    expect(s.busy()).toBe(true);
    (s.view.getByLabelText("File text") as HTMLTextAreaElement).blur();
    expect(s.busy()).toBe(false);
  });
});

describe("picture-in-picture view", () => {
  it("zooms in where the agent acts, centred and kept inside the page", () => {
    const page = { width: 1280, height: 800 };
    const v = pipView(page, { x: 640, y: 400 });
    expect(v.scale).toBe(PIP.width / ZOOM_WIDTH);
    // The point sits in the card's middle.
    expect(640 * v.scale + v.x).toBeCloseTo(PIP.width / 2);
    expect(400 * v.scale + v.y).toBeCloseTo(PIP.height / 2);
    // Near the corner, the view stops at the page's edge.
    const corner = pipView(page, { x: 10, y: 790 });
    expect(corner.x).toBe(0);
    expect(corner.y).toBeCloseTo(-(800 - PIP.height / corner.scale) * corner.scale);
    expect(corner.map.left).toBe(0);
    expect(corner.map.top + corner.map.height).toBeCloseTo(1);
  });

  it("fits a page to the card's width from its top when the agent has not acted on it", () => {
    const v = pipView({ width: 1280, height: 800 }, null);
    expect(v).toMatchObject({ scale: PIP.width / 1280, x: 0, y: 0 });
    expect(v.map).toMatchObject({ left: 0, top: 0, width: 1 });
  });

  it("shows all of a page narrower than the zoom across the card", () => {
    const v = pipView({ width: 360, height: 2000 }, { x: 100, y: 1000 });
    expect(v.scale).toBe(PIP.width / 360);
    expect(v.x).toBe(0);
    expect(v.map.width).toBe(1);
  });

  it("says what a page waits on in a few words", () => {
    const base = { request_id: "r", tab_id: "t", owner: { kind: "personal" as const } };
    expect(needsYou({ ...base, kind: "auth", origin: "https://github.com", realm: null, proxy: false } as never)).toBe("sign in to github.com");
    expect(needsYou({ ...base, kind: "site", site: "example.com:443", url: "https://example.com/", local: false } as never)).toBe("allow example.com");
    expect(needsYou({ ...base, kind: "select", x: 0, y: 0, width: 1, height: 1, options: [] } as never)).toBeNull();
    expect(needsYou(undefined)).toBeNull();
  });
});
