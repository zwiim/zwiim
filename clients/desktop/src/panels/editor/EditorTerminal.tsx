import { DRAG_TO_RESIZE, TERMINAL_BAR, TERMINAL_STEP } from "@/constants";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHost } from "@/lib/host-context";
import { TERMINAL_MAX, TERMINAL_MIN, type PanelLayout } from "@/lib/prefs";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { TerminalPanel } from "../TerminalPanel";
import { focusArea } from "./areas";

/** How much of the window's height the terminals take at their largest. */
const MOST_VH = 60;

const clamp = (share: number) => Math.min(TERMINAL_MAX, Math.max(TERMINAL_MIN, share));

/** The worktree has a terminal to show here (one running a slash command shows over the composer instead). */
export const useHasTerminal = (workspaceId: string | null, hidden: ReadonlySet<string>) =>
  useHost((s) => Object.values(s.terminals).some((t) => t.workspace_id === workspaceId && !hidden.has(t.terminal_id)));

/** The worktree's terminals under the Editor's code: open at the height the panel's dock has, or away, with no bar left behind. */
export function EditorTerminal({
  workspaceId,
  hidden,
  remote,
  layout,
  asked,
  onAsked,
  onUse,
  shortcuts,
  onLayout,
}: {
  workspaceId: string;
  hidden: ReadonlySet<string>;
  remote: boolean;
  /** Shared with the panel's dock: folded in one view, folded in the other. */
  layout: PanelLayout;
  /** With no terminal, its bar was asked for. */
  asked: boolean;
  onAsked(asked: boolean): void;
  /** It was asked for, or took focus: what lies over it makes way. */
  onUse(): void;
  /** Its key runs (the Editor is on screen). */
  shortcuts: boolean;
  onLayout: React.Dispatch<React.SetStateAction<PanelLayout>>;
}) {
  const root = useRef<HTMLElement>(null);
  const hasTerminal = useHasTerminal(workspaceId, hidden);
  const bar = layout.terminalCollapsed || !hasTerminal;
  const [dragging, setDragging] = useState(false);
  const fold = (folded: boolean) => onLayout((l) => (l.terminalCollapsed === folded ? l : { ...l, terminalCollapsed: folded }));
  // Away, the code keeps the room; with no terminal yet, asking for it brings a bar with New terminal. Out of sight it stays
  // mounted, so its shells go on and what a start came to is still there to read.
  const away = hasTerminal ? layout.terminalCollapsed : !asked;
  useEffect(() => {
    if (asked) root.current?.querySelector<HTMLElement>("[data-new-terminal]")?.focus();
  }, [asked]);
  const had = useRef(hasTerminal);
  useLayoutEffect(() => {
    if (hasTerminal && asked) onAsked(false);
    // The last one closed, and its bar went with it: focus that was there goes to the code.
    const at = document.activeElement;
    if (had.current && !hasTerminal && (!at || at === document.body || root.current?.contains(at))) focusArea("code");
    had.current = hasTerminal;
  }, [hasTerminal, asked, onAsked]);
  // Put away with focus in it: the code has it next.
  useLayoutEffect(() => {
    if (away && root.current?.contains(document.activeElement)) focusArea("code");
  }, [away]);
  useShortcut(
    "toggle-terminal",
    () => {
      onUse();
      if (hasTerminal) return fold(!layout.terminalCollapsed);
      if (asked && root.current?.contains(document.activeElement)) focusArea("code");
      onAsked(!asked);
    },
    shortcuts,
  );
  return (
    <div className={away ? "hidden" : "flex min-h-0 min-w-0 flex-col"} hidden={away} onFocus={onUse} style={{ gridArea: "term" }} data-editor-area="terminal">
      {bar ? (
        <div className="border-t" />
      ) : (
        <div
          className="hover:bg-sidebar-border focus-visible:bg-sidebar-border h-1 shrink-0 cursor-row-resize border-t transition-colors"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize terminal"
          aria-valuenow={Math.round(layout.terminal * 100)}
          aria-valuemin={Math.round(TERMINAL_MIN * 100)}
          aria-valuemax={Math.round(TERMINAL_MAX * 100)}
          tabIndex={0}
          title={DRAG_TO_RESIZE}
          onKeyDown={(e) => {
            const step = e.key === "ArrowUp" ? TERMINAL_STEP : e.key === "ArrowDown" ? -TERMINAL_STEP : 0;
            if (!step) return;
            e.preventDefault();
            onLayout((l) => ({ ...l, terminal: clamp(l.terminal + step) }));
          }}
          onPointerDown={(e) => {
            setDragging(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const box = root.current?.getBoundingClientRect();
            if (!dragging || !box) return;
            const terminal = clamp((box.bottom - e.clientY) / ((window.innerHeight * MOST_VH) / 100));
            onLayout((l) => ({ ...l, terminal }));
          }}
          onPointerUp={() => setDragging(false)}
        />
      )}
      <section
        ref={root}
        className={cn("min-h-0 shrink-0", !dragging && "ease-std transition-[height] duration-200")}
        style={{ height: bar ? TERMINAL_BAR : `${layout.terminal * MOST_VH}vh` }}
        aria-label="Terminal"
      >
        <TerminalPanel
          workspaceId={workspaceId}
          hidden={hidden}
          remote={remote}
          bar={bar}
          onStarted={() => fold(false)}
          onFold={fold}
          place="dock"
          flush
        />
      </section>
    </div>
  );
}
