import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { FileText, Loader2, MessageSquare, Plus, SquareTerminal, X } from "lucide-react";
import { hasCapability, type DiffRequest, type SessionSummary } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { NEW_SESSION, OPEN_TABS, UNTITLED_SESSION } from "@/constants";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { usePresence } from "@/lib/presence";
import { sessionState, STATE_DOT } from "@/lib/session-state";
import { hint, useShortcut, type ShortcutId } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { planCount } from "@/panels/tasks/plan";
import { ProgressRing } from "@/panels/tasks/ProgressRing";

/**
 * A file opened beside the conversation. Its changes show in the panel's Diff
 * tab, never here. `id` stays when the file is renamed, so its tab (and any
 * typing not yet saved) moves with it.
 */
export interface OpenDoc {
  id: string;
  workspaceId: string;
  path: string;
  /** The comparison its changes come from: the Diff list's scope (a commit, the last commit, uncommitted or the
      branch) and whitespace choice. The last ask wins, so a file opened from two scopes never shows a stale one. */
  diff?: DiffRequest;
  /** Where in it to open. */
  at?: OpenAt;
}

/** What an open file is asked to show: its changes or itself ("same" is the one it shows), or a line (1-based); a new `n` asks again. */
export interface OpenAt {
  view?: "file" | "changes" | "same";
  line?: number;
  /** Which of the changes left to review, for one stepped to from another file. */
  change?: "first" | "last";
  n: number;
}

export const docKey = (d: OpenDoc) => d.id;

const NO_SESSIONS: SessionSummary[] = [];

/** The center tab of a worktree's terminals, beside its files' (whose keys are uuids). */
export const TERMINAL_TAB = "terminal";
/** The Editor's tab for the browser, beside its files'. */
export const BROWSER_TAB = "browser";
/** The Editor's tab for Git: the commits and the commit form. */
export const GIT_TAB = "git";
/** The Editor's tabs that are not files, in the order they were opened. */
export type PageTab = typeof BROWSER_TAB | typeof GIT_TAB;
export const PAGE_NAMES: Record<PageTab, string> = { [BROWSER_TAB]: "Browser", [GIT_TAB]: "Git" };

/** ⌘1 to ⌘9: ⌘9 goes to the last tab. */
export const TAB_SHORTCUTS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `tab-${n}` as ShortcutId);

/** A center tab (mockup v24 `.tab`): a 28px pill, filled and medium when it is the one shown. */
export const tabClass = (selected: boolean) =>
  cn(
    "group relative flex h-7 max-w-56 shrink-0 items-center gap-2 rounded-control px-2.5 text-ui transition-colors",
    selected ? "bg-accent text-foreground font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
  );

/** A center tab's ×: 16px, shown on hover and on the tab that is shown. */
export const tabClose = (selected: boolean) =>
  cn(
    "hover:bg-muted -mr-1 rounded-sm p-0.5 opacity-0 transition-[opacity,background-color] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
    // On another tab it lies over the end of the name, so no gap waits for it.
    selected ? "opacity-100" : "bg-background absolute right-2.5 bg-[linear-gradient(var(--muted),var(--muted))]",
  );

/**
 * The workspace's sessions and the files opened beside them, as tabs over the
 * middle column. "+" starts another session in the same workspace.
 */
export function CenterTabs({
  workspaceId,
  sessionId,
  removed,
  docs,
  active,
  onSelectSession,
  onSelectDoc,
  onCloseDoc,
  terminal = false,
  leading,
  trailing,
  shortcuts,
}: {
  workspaceId: string;
  sessionId: string | null;
  removed: boolean;
  docs: OpenDoc[];
  /** The worktree's terminals show as a tab (key `TERMINAL_TAB`), after the files. */
  terminal?: boolean;
  /** The open file showing; null when a session shows. */
  active: string | null;
  onSelectSession(id: string | null): void;
  onSelectDoc(key: string): void;
  onCloseDoc(key: string): void;
  /** Before the tabs: the ☰ that opens the sidebar when it has no column. */
  leading?: React.ReactNode;
  /** After the tabs, at the end of the bar: the pull request's pill while the panel is closed. */
  trailing?: React.ReactNode;
  /** The tabs' shortcuts run (they are on screen). */
  shortcuts: boolean;
}) {
  const listed = useHost((s) => s.sessionsByWorkspace[workspaceId] ?? NO_SESSIONS);
  // The host lists newest first; tabs open left to right.
  const sessions = [...listed].reverse();
  const drafting = sessionId === null && !removed;
  // The shown tab scrolls into view: a shortcut or a new session can pick one past the strip's edge.
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active, sessionId]);
  const deleting = useDeleteSession(deleted);

  // The tabs left to right, as the shortcuts count them: sessions, the new one, then files.
  const order: { show(): void; active: boolean }[] = [
    ...sessions.map((s) => ({
      show: () => onSelectSession(s.session_id),
      active: active === null && sessionId === s.session_id,
    })),
    ...(drafting ? [{ show: () => onSelectSession(null), active: active === null }] : []),
    ...docs.map((d) => ({ show: () => onSelectDoc(docKey(d)), active: active === docKey(d) })),
    ...(terminal ? [{ show: () => onSelectDoc(TERMINAL_TAB), active: active === TERMINAL_TAB }] : []),
  ];
  const at = order.findIndex((t) => t.active);
  const cycle = (by: 1 | -1) => {
    if (order.length === 0) return;
    order[at === -1 ? (by === 1 ? 0 : order.length - 1) : (at + by + order.length) % order.length]!.show();
  };
  // A fixed list, so the hooks run in the same order every render.
  for (const [i, id] of TAB_SHORTCUTS.entries()) {
    useShortcut(id, () => order[i === 8 ? order.length - 1 : i]?.show(), shortcuts);
  }
  useShortcut("next-tab", () => cycle(1), shortcuts);
  useShortcut("prev-tab", () => cycle(-1), shortcuts);
  useShortcut("new-session", () => onSelectSession(null), shortcuts && !removed);
  useShortcut("new-chat", () => onSelectSession(null), shortcuts && !removed);
  // A session's × deletes it, so ⌘W closes only a file (or puts the terminals back); off otherwise, as its menu item is.
  useShortcut("close-tab", () => active && onCloseDoc(active), shortcuts && !!active);

  /** After a delete, the tab beside the deleted one shows (or a new session). */
  function deleted(id: string) {
    if (id !== sessionId) return;
    const at = sessions.findIndex((s) => s.session_id === id);
    onSelectSession((sessions[at + 1] ?? sessions[at - 1])?.session_id ?? null);
  }

  return (
    <>
      <nav ref={strip} className="flex h-11 shrink-0 items-center gap-0.5 overflow-x-auto border-b px-2" aria-label="Open tabs">
        {leading}
        {sessions.map((s) => (
          <SessionTab
            key={s.session_id}
            session={s}
            selected={active === null && sessionId === s.session_id}
            onSelect={() => onSelectSession(s.session_id)}
            onDelete={(anchor) => deleting.ask(s, anchor)}
          />
        ))}
        {drafting && (
          <button
            className={tabClass(active === null)}
            aria-current={active === null ? "page" : undefined}
            onClick={() => onSelectSession(null)}
          >
            <MessageSquare className="size-3.5 shrink-0" />
            <span className="truncate">{NEW_SESSION}</span>
          </button>
        )}
        {!removed && (
          <Button
            className="text-muted-foreground my-auto shrink-0"
            size="icon-sm"
            variant="ghost"
            title={`${NEW_SESSION} (${hint("new-session")})`}
            aria-label={NEW_SESSION}
            onClick={() => onSelectSession(null)}
          >
            <Plus />
          </Button>
        )}
        {(docs.length > 0 || terminal) && <span className="bg-border mx-1.5 h-4 w-px shrink-0" aria-hidden />}
        {docs.map((d) => {
          const key = docKey(d);
          const name = d.path.split("/").pop() || d.path;
          return (
            <div
              key={key}
              className={tabClass(active === key)}
              title={d.path}
              onAuxClick={(e) => e.button === 1 && onCloseDoc(key)}
            >
              <button
                className="flex min-w-0 items-center gap-2"
                aria-current={active === key ? "page" : undefined}
                onClick={() => onSelectDoc(key)}
              >
                <FileText className="size-3.5 shrink-0" />
                <span className="truncate">{name}</span>
              </button>
              <button
                className={tabClose(active === key)}
                aria-label={`Close ${name}`}
                title="Close"
                onClick={() => onCloseDoc(key)}
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}
        {terminal && (
          <div className={tabClass(active === TERMINAL_TAB)}>
            <button
              className="flex min-w-0 items-center gap-2"
              aria-current={active === TERMINAL_TAB ? "page" : undefined}
              onClick={() => onSelectDoc(TERMINAL_TAB)}
            >
              <SquareTerminal className="size-3.5 shrink-0" />
              <span className="truncate">Terminal</span>
            </button>
            <button
              className={tabClose(active === TERMINAL_TAB)}
              aria-label="Back to the panel"
              title="Back to the panel"
              onClick={() => onCloseDoc(TERMINAL_TAB)}
            >
              <X className="size-3" />
            </button>
          </div>
        )}
        {trailing && (
          <>
            <span className="flex-1" />
            {trailing}
          </>
        )}
      </nav>
      {deleting.confirm}
    </>
  );
}

/** A session's tab: a dot for its state (working, needs you, failed), its title, and delete. */
export function SessionTab({
  session,
  selected,
  onSelect,
  onDelete,
}: {
  session: SessionSummary;
  selected: boolean;
  onSelect(): void;
  onDelete(anchor: DOMRect): void;
}) {
  const view = useHost((s) => s.sessions[session.session_id]);
  const progress = useHost((s) => hasCapability(s.connection.compat, "agent.progress"));
  const state = sessionState(session, view);
  const dot = STATE_DOT[state];
  const label = session.title || UNTITLED_SESSION;
  // While the agent works through a plan: its ring and tasks left of the total, as the Tasks button shows.
  const count = progress && state === "working" ? planCount(view) : null;
  const tasks = count && !count.done && !count.stopped ? count : null;
  const said = tasks ? `${state}, ${tasks.left} of ${tasks.total} tasks left` : state;
  return (
    <div className={tabClass(selected)} title={dot ? `${label} · ${said}` : (session.title ?? undefined)}>
      <button
        className="flex min-w-0 items-center gap-2"
        aria-label={dot ? `${label}, ${said}` : undefined}
        aria-current={selected ? "page" : undefined}
        onClick={onSelect}
      >
        {tasks ? (
          <ProgressRing done={tasks.total - tasks.left} total={tasks.total} className="text-muted-foreground size-3" />
        ) : (
          dot && <span className={cn("size-2 shrink-0 rounded-full", dot)} aria-hidden />
        )}
        <span className="truncate">{label}</span>
        {tasks && (
          <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums" data-testid="tab-tasks">
            {`${tasks.left}/${tasks.total}`}
          </span>
        )}
      </button>
      <button
        className={tabClose(selected)}
        aria-label={`Delete ${label}`}
        title="Delete session"
        onClick={(e) => onDelete(e.currentTarget.getBoundingClientRect())}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

/**
 * The delete confirm: `ask` opens it for a session under `anchor`, `confirm` is what to render. It stays mounted
 * through its exit, showing the session it asked about; `onDeleted` runs once the Host has deleted it.
 */
export function useDeleteSession(onDeleted: (id: string) => void, tabs = OPEN_TABS) {
  const [deleting, setDeleting] = useState<{ session: SessionSummary; anchor: DOMRect } | null>(null);
  const presence = usePresence(deleting !== null);
  const last = useRef(deleting);
  if (deleting) last.current = deleting;
  const confirming = deleting ?? last.current;
  return {
    ask: (session: SessionSummary, anchor: DOMRect) => setDeleting({ session, anchor }),
    confirm: presence.mounted && confirming && (
      <DeleteSession
        key={confirming.session.session_id}
        session={confirming.session}
        anchor={confirming.anchor}
        state={presence.state}
        tabs={tabs}
        onClose={() => setDeleting(null)}
        onDeleted={() => {
          setDeleting(null);
          onDeleted(confirming.session.session_id);
        }}
      />
    ),
  };
}

/** What the question takes under what asked it, at its tallest (px). */
const ROOM_UNDER = 160;

/**
 * Confirm deleting a session, under its tab. The host refuses while the
 * agent is working; nothing is retried.
 */
export function DeleteSession({
  session,
  anchor,
  state,
  tabs = OPEN_TABS,
  onClose,
  onDeleted,
}: {
  session: SessionSummary;
  anchor: DOMRect;
  state: "open" | "closed";
  /** The tab strip focus goes to once what opened this is gone. */
  tabs?: string;
  onClose(): void;
  onDeleted(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = state === "open";
  // What opened it (the tab's ×), read before Cancel takes focus.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  // Closed, focus goes back to the ×; after a delete, to the tab now shown. Left on the closing popup, it falls to
  // nothing.
  useEffect(() => {
    if (open) return;
    const back = opener?.isConnected
      ? opener
      : document.querySelector<HTMLElement>(`nav[aria-label="${tabs}"] [aria-current="page"]`);
    back?.focus({ preventScroll: true });
  }, [open, opener, tabs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, pending, onClose]);

  async function remove() {
    setPending(true);
    setError(null);
    try {
      await controller.deleteSession(session.session_id);
      onDeleted();
    } catch (e) {
      const busy = e && typeof e === "object" && "code" in e && e.code === "turn_in_progress";
      setError(busy ? "The agent is still working. Stop it, then delete the session." : errorMessage(e));
      setPending(false);
    }
  }

  // In the window, not in the bar that asked: that may be a container, which `fixed` would be placed in.
  return createPortal(
    <>
      {open && <div className="fixed inset-0 z-40" onPointerDown={() => !pending && onClose()} />}
      <div
        role="alertdialog"
        aria-label="Delete session"
        className="bg-card presence-pop shadow-pop fixed z-50 flex w-72 origin-top-right flex-col gap-2 rounded-lg border p-3 text-xs"
        data-state={state}
        aria-hidden={!open || undefined}
        inert={!open}
        // Tab stays on its two buttons, never into the chat behind it.
        onKeyDown={(e) => {
          // Its Esc closes it, and nothing it was asked from.
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (!pending) onClose();
          }
          if (e.key !== "Tab") return;
          const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          const edge = e.shiftKey ? buttons[0] : buttons[buttons.length - 1];
          if (buttons.length && document.activeElement !== edge) return;
          e.preventDefault();
          (e.shiftKey ? buttons[buttons.length - 1] : buttons[0])?.focus();
        }}
        style={{
          // Asked from the foot of the window, it opens upward.
          ...(anchor.bottom + ROOM_UNDER > window.innerHeight ? { bottom: window.innerHeight - anchor.top + 6 } : { top: anchor.bottom + 6 }),
          left: Math.max(8, Math.min(anchor.right - 288, window.innerWidth - 296)),
        }}
      >
        <p>
          Delete <span className="font-medium">{session.title || UNTITLED_SESSION}</span>? Its conversation will no
          longer be available.
        </p>
        {error && <p className="text-destructive">{error}</p>}
        <div className="flex justify-end gap-1.5">
          {/* Focus lands on the safe choice, never the destructive one. */}
          <Button size="xs" variant="ghost" autoFocus disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button size="xs" variant="destructive" disabled={pending || !online} onClick={() => void remove()}>
            Delete
          </Button>
        </div>
      </div>
    </>,
    document.body,
  );
}
