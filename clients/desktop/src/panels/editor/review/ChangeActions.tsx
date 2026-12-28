import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { hint, shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { ROW } from "./marks";
import { changeName } from "./words";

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
}) {
  const box = useRef<HTMLSpanElement>(null);
  /** The button with focus: its row is made again as it moves to the top of the code and back, and it keeps the focus. */
  const held = useRef<{ k: number; action: string } | null>(null);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (!held.current || (at && at !== document.body)) return;
    const { k, action } = held.current;
    const row = els[k]?.querySelector(`[data-change="${k}"]`) ?? box.current?.nextElementSibling;
    row?.querySelector<HTMLElement>(`[data-action="${action}"]`)?.focus({ preventScroll: true });
  }, [past, at, els]);
  const rows = els.map((el, k) => {
    const name = changeName(k, els.length);
    const here = k === at;
    const { added, removed } = counts[k] ?? { added: 0, removed: 0 };
    const action = (label: string, keys: "change-ask" | "change-undo" | "change-keep", why: string | null, look: string, run: (k: number) => void) => (
      <Tooltip content={why ?? `${label} (${hint(keys)})`}>
        <Button
          size="xs"
          variant={label === "Keep" && here ? "done" : "ghost"}
          aria-label={`${label}, ${name.toLowerCase()}`}
          data-action={label}
          onFocus={() => (held.current = { k, action: label })}
          onBlur={(e) => {
            // Taken off the page with the focus in it, it is about to be there again.
            const el = e.currentTarget;
            queueMicrotask(() => el.isConnected && document.activeElement !== el && (held.current = null));
          }}
          aria-disabled={!!why || (busy && label !== "Ask") || undefined}
          className={cn("aria-disabled:opacity-50", look)}
          onClick={() => !why && !(busy && label !== "Ask") && run(k)}
        >
          {label} {here && !tight && label !== "Ask" && <Kbd keys={shortcut(keys).combo} />}
        </Button>
      </Tooltip>
    );
    const open = here && asking;
    const row = (
      <div
        key={k}
        {...(!open && { role: "group", "aria-label": name })}
        data-change={k}
        className={cn(
          "text-muted-foreground flex items-center gap-1 pr-2 pl-3 text-xs",
          here && "text-foreground shadow-[inset_3px_0_var(--brand)]",
          here && past ? "bg-card absolute inset-x-0 top-0 z-6 border-b" : "h-full",
        )}
        style={here && past ? { height: ROW } : undefined}
      >
        <span className="truncate font-medium">{name}</span>
        <span className="ml-1 flex shrink-0 gap-1.5 tabular-nums">
          {added > 0 && <span className="text-done">+{added}</span>}
          {removed > 0 && <span className="text-destructive">−{removed}</span>}
        </span>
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
    return here && past ? row : createPortal(row, el, String(k));
  });
  return (
    <>
      <span ref={box} hidden />
      {rows}
    </>
  );
}
