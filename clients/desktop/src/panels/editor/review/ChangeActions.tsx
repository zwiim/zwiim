import { useId, useLayoutEffect, useRef, type FocusEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";
import type { ReviewReason } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { hint, shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { ROW } from "./marks";
import { hasMore, Reason, Said } from "./Reason";
import { ASK_WHY, ASKED_WHY, BEFORE_LAST_EDIT, changeName } from "./words";

/** What the agents say of the changes. */
export interface Why {
  /** One for each change. */
  reasons: readonly (ReviewReason | null)[];
  /** The change that is open to why it was made. */
  opened: number | null;
  onToggle(k: number): void;
  /** An agent's name, by its id. */
  agent(id: string): string;
  tests: readonly string[] | null;
  /** Ask the agent of a change it said nothing of; null while it may still say it, or without a session. */
  onAsk: ((k: number) => void) | null;
  asked(k: number): boolean;
  /** How much taller the row of the open change is. */
  onHeight(height: number): void;
}

/** Over each change, a row that says which it is, with Ask, Undo and Keep. */
export function ChangeActions({
  els,
  counts,
  at,
  asking,
  past,
  tight,
  busy,
  cannot,
  cannotUndo,
  onKeep,
  onUndo,
  onAsk,
  why = null,
}: {
  els: readonly HTMLElement[];
  /** How many lines each adds and removes. */
  counts: readonly { added: number; removed: number }[];
  /** The change the caret is at: its Keep is filled, and its buttons show their keys. */
  at: number;
  /** Its box is open under it, in the buttons' place. */
  asking: boolean;
  /** Its row has scrolled off the top: it stands at the top of the code instead. */
  past: boolean;
  /** Side by side there is half the room. */
  tight: boolean;
  busy: boolean;
  /** Why nothing can be decided now. */
  cannot: string | null;
  cannotUndo: string | null;
  onKeep(k: number): void;
  onUndo(k: number): void;
  onAsk(k: number): void;
  /** Null while the agents are not asked to explain (Settings, off at first), and on a Host that keeps no reasons. */
  why?: Why | null;
}) {
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  /** The button with focus: its row is made again as it moves to the top of the code and back, and it keeps the focus. */
  const held = useRef<{ k: number; action: string } | null>(null);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (!held.current || (at && at !== document.body)) return;
    const { k, action } = held.current;
    const row = els[k]?.querySelector(`[data-change="${k}"]`) ?? box.current?.nextElementSibling;
    // Answered, there may be nothing left to ask or open: the row's next button has it.
    (row?.querySelector<HTMLElement>(`[data-action="${action}"]`) ?? row?.querySelector<HTMLElement>("[data-action]"))?.focus({ preventScroll: true });
  }, [past, at, els, why?.reasons]);
  /** Marks a button of change `k`, for its focus. */
  const holds = (k: number, action: string) => ({
    "data-action": action,
    onFocus: () => void (held.current = { k, action }),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      // Taken off the page with the focus in it, it is about to be there again.
      const el = e.currentTarget;
      queueMicrotask(() => el.isConnected && document.activeElement !== el && (held.current = null));
    },
  });
  const all = els.map((el, k) => {
    const name = changeName(k, els.length);
    const here = k === at;
    const { added, removed } = counts[k] ?? { added: 0, removed: 0 };
    const action = (label: string, keys: "change-ask" | "change-undo" | "change-keep", no: string | null, look: string, run: (k: number) => void) => (
      <Tooltip content={no ?? `${label} (${hint(keys)})`}>
        <Button
          size="xs"
          variant={label === "Keep" && here ? "done" : "ghost"}
          aria-label={`${label}, ${name.toLowerCase()}`}
          {...holds(k, label)}
          aria-disabled={!!no || (busy && label !== "Ask") || undefined}
          className={cn("aria-disabled:opacity-50", look)}
          onClick={() => !no && !(busy && label !== "Ask") && run(k)}
        >
          {label} {here && !tight && label !== "Ask" && <Kbd keys={shortcut(keys).combo} />}
        </Button>
      </Tooltip>
    );
    const open = here && asking;
    const reason = why?.reasons[k] ?? null;
    const shown = why?.opened === k && hasMore(reason);
    const pinned = here && past;
    const row = (
      <div
        key={k}
        {...(!open && { role: "group", "aria-label": name })}
        data-change={k}
        className={cn(
          "text-muted-foreground flex items-center gap-1 pr-2 text-xs",
          hasMore(reason) ? "pl-1.5" : "pl-3",
          here && "text-foreground shadow-[inset_3px_0_var(--brand)]",
          pinned && "bg-card absolute inset-x-0 top-0 z-6 border-b",
        )}
        style={{ height: ROW }}
      >
        {why && hasMore(reason) && (
          <Tooltip content={`Why (${hint("change-why")})`}>
            <Button size="icon-sm" variant="ghost" className="size-6" {...holds(k, "Why")} aria-label={`Why, ${name.toLowerCase()}`} aria-expanded={shown} aria-controls={shown ? `${id}-${k}` : undefined} onClick={() => why.onToggle(k)}>
              <ChevronRight className={cn("transition-transform", shown && "rotate-90")} />
            </Button>
          </Tooltip>
        )}
        {reason ? (
          <span className="min-w-0 truncate" title={reason.what} data-testid="change-what">
            {reason.edited && <span className="text-muted-foreground">{BEFORE_LAST_EDIT} </span>}
            <Said text={reason.what} />
          </span>
        ) : (
          <span className="truncate font-medium">{name}</span>
        )}
        <span className="ml-1 flex shrink-0 gap-1.5 tabular-nums">
          {added > 0 && <span className="text-done">+{added}</span>}
          {removed > 0 && <span className="text-destructive">−{removed}</span>}
        </span>
        {why && !reason && !open && (why.onAsk || why.asked(k)) && (
          <Button
            size="xs"
            variant="ghost"
            className="shrink-0 aria-disabled:opacity-50"
            {...holds(k, "Why")}
            aria-label={`${why.asked(k) ? ASKED_WHY : ASK_WHY}, ${name.toLowerCase()}`}
            aria-disabled={busy || why.asked(k) || undefined}
            onClick={() => !busy && !why.asked(k) && why.onAsk?.(k)}
          >
            {why.asked(k) ? ASKED_WHY : ASK_WHY}
          </Button>
        )}
        <span className="flex-1" />
        {!open && (
          <span className="flex shrink-0 items-center gap-1">
            {action("Ask", "change-ask", null, "", onAsk)}
            {action("Undo", "change-undo", cannot ?? cannotUndo, "", onUndo)}
            {action("Keep", "change-keep", cannot, here ? "" : "text-done", onKeep)}
          </span>
        )}
      </div>
    );
    const under = createPortal(
      <>
        {pinned ? <div style={{ height: ROW }} /> : row}
        {shown && <Reason id={`${id}-${k}`} reason={reason} agent={why!.agent(reason.agent)} tests={why!.tests} onHeight={why!.onHeight} />}
      </>,
      el,
      `at ${k}`,
    );
    return { pinned: pinned ? row : null, under };
  });
  return (
    <>
      <span ref={box} hidden />
      {all.map((r) => r.pinned)}
      {all.map((r) => r.under)}
    </>
  );
}
