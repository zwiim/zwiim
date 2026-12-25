import { Button } from "@/components/ui/button";

/**
 * The agent refused a typed `/clear` (or `/reset`, `/new`): this chat keeps its
 * context, and a clear one is a new chat. Where no new chat can be shown it only
 * says why the turn stopped.
 */
export function NewChatCard({ message, onNewChat }: { message: string; onNewChat?(): void }) {
  return (
    <div
      // `surface` card with the 3pt `err` rule on its leading edge.
      className="bg-card animate-enter flex flex-col gap-2 rounded-xl p-4 shadow-[inset_3px_0_0_var(--destructive)] motion-reduce:animate-none"
      data-testid="new-chat-card"
      role="alert"
    >
      <p className="text-sm">{message}</p>
      {onNewChat && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={onNewChat}>
            Start new chat →
          </Button>
        </div>
      )}
    </div>
  );
}
