import { useId } from "react";
import { MoveUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { MOVE_LABEL } from "@/constants";
import { useMoveBlocked } from "@/lib/move-chat";

/**
 * "Move to worktree…" in the chat bar. When the chat cannot move now it stays, `aria-disabled`, and says why on
 * hover and to a screen reader; it is never hidden.
 */
export function MoveButton({ chatId, onMove }: { chatId: string; onMove(id: string): void }) {
  const why = useMoveBlocked(chatId);
  const reason = useId();
  const button = (
    <Button
      size="sm"
      variant="outline"
      className="my-auto shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      aria-disabled={why !== null || undefined}
      aria-describedby={why ? reason : undefined}
      onClick={() => why === null && onMove(chatId)}
    >
      <MoveUpRight />
      {MOVE_LABEL}
    </Button>
  );
  return (
    <>
      {why ? <Tooltip content={why}>{button}</Tooltip> : button}
      {why && (
        <span id={reason} className="sr-only">
          {why}
        </span>
      )}
    </>
  );
}
