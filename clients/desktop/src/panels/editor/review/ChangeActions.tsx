import { createPortal } from "react-dom";
import { Check, MessageSquare, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { shortcut } from "@/lib/shortcuts";
import { changeName } from "./words";

/** The row over each change: which it is, and Keep, Undo and Ask. */
export function ChangeActions({
  els,
  at,
  tight,
  busy,
  cannot,
  cannotUndo,
  onKeep,
  onUndo,
  onAsk,
}: {
  els: readonly HTMLElement[];
  /** The change the caret is at: its row shows the keys. */
  at: number;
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
  return els.map((el, k) => {
    const name = changeName(k, els.length);
    const action = (label: string, keys: "change-keep" | "change-undo" | "change-ask", icon: React.ReactNode, why: string | null, run: (k: number) => void) => {
      const button = (
        <Button
          size="xs"
          variant={label === "Keep" ? "secondary" : "ghost"}
          aria-label={`${label}, ${name.toLowerCase()}`}
          aria-disabled={!!why || busy || undefined}
          className="aria-disabled:opacity-50"
          onClick={() => !why && !busy && run(k)}
        >
          {icon} {label} {k === at && !tight && <Kbd keys={shortcut(keys).combo} />}
        </Button>
      );
      return why ? <Tooltip content={why}>{button}</Tooltip> : button;
    };
    return createPortal(
      <div
        role="group"
        aria-label={name}
        data-change={k}
        className="bg-card sticky left-(--numbers) flex h-full w-fit max-w-full items-center gap-0.5 rounded-t-md border border-b-0 px-1 font-sans"
      >
        <span className="text-muted-foreground px-1.5 text-xs whitespace-nowrap tabular-nums" aria-hidden={tight || undefined}>
          {tight ? `${k + 1}/${els.length}` : name}
        </span>
        {action("Keep", "change-keep", <Check />, cannot, onKeep)}
        {action("Undo", "change-undo", <Undo2 />, cannot ?? cannotUndo, onUndo)}
        {action("Ask", "change-ask", <MessageSquare />, null, onAsk)}
      </div>,
      el,
      String(k),
    );
  });
}
