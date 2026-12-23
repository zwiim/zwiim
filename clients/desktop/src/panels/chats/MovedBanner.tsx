import { MoveUpRight } from "lucide-react";
import type { MovedTo } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { MOVED_TO } from "@/constants";
import { useHost } from "@/lib/host-context";
import { placeName } from "@/lib/move-chat";

/** Above a chat that moved: where it went, and a way there. The chat itself stays as it was. */
export function MovedBanner({ moved, onOpen }: { moved: MovedTo; onOpen?(workspaceId: string, sessionId: string): void }) {
  const place = useHost((s) => placeName(moved.workspace_id, s.workspaces));
  return (
    <div className="bg-brand-soft text-ui flex items-center gap-2 rounded-card px-3 py-2" role="status" data-testid="moved-banner">
      <MoveUpRight className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        {MOVED_TO} <span className="font-mono text-xs">{place}</span>
      </span>
      {onOpen && (
        <Button size="xs" variant="ghost" className="text-brand" onClick={() => onOpen(moved.workspace_id, moved.session_id)}>
          Open
        </Button>
      )}
    </div>
  );
}
