import { createPortal } from "react-dom";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { hint, shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { changeName } from "./words";

/** Opaque: they lie over the end of a line. */
const PLAIN = "bg-popover enabled:hover:bg-accent";

/** Under each change, at the right edge of the code: Ask, Undo and Keep. Which change it is, is their group's name. */
export function ChangeActions({
  els,
  at,
  asking,
  pinned,
  tight,
  busy,
  cannot,
  cannotUndo,
  onKeep,
  onUndo,
  onAsk,
}: {
  els: readonly HTMLElement[];
  /** The change the caret is at: its Keep is filled, and its buttons show their keys. */
  at: number;
  /** Its box is open under it, in the buttons' place. */
  asking: boolean;
  /** Its end is off screen: its buttons wait at the bottom of the code instead. */
  pinned: boolean;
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
    const here = k === at;
    if (here && asking) return null;
    const action = (label: string, keys: "change-keep" | "change-undo", why: string | null, look: string, run: (k: number) => void) => {
      const button = (
        <Button
          size="xs"
          variant={label === "Keep" && here ? "done" : "outline"}
          aria-label={`${label}, ${name.toLowerCase()}`}
          aria-disabled={!!why || busy || undefined}
          className={cn("shadow-sm aria-disabled:opacity-50", look)}
          onClick={() => !why && !busy && run(k)}
        >
          {label} {here && !tight && <Kbd keys={shortcut(keys).combo} />}
        </Button>
      );
      return why ? <Tooltip content={why}>{button}</Tooltip> : button;
    };
    const buttons = (
      <div key={k} role="group" aria-label={name} data-change={k} className={cn("flex items-center gap-1", here && pinned ? "absolute right-4 bottom-3 z-5" : "pt-0.5")}>
        <Tooltip content={`Ask about this change (${hint("change-ask")})`}>
          <Button size="xs" variant="outline" aria-label={`Ask, ${name.toLowerCase()}`} className={cn(PLAIN, "shadow-sm w-6 px-0")} onClick={() => onAsk(k)}>
            <MessageSquare />
          </Button>
        </Tooltip>
        {action("Undo", "change-undo", cannot ?? cannotUndo, PLAIN, onUndo)}
        {action("Keep", "change-keep", cannot, here ? "" : cn(PLAIN, "text-done"), onKeep)}
      </div>
    );
    return here && pinned ? buttons : createPortal(buttons, el, String(k));
  });
}
