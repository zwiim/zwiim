import { PanelRightClose } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { SessionPicker } from "./SessionPicker";
import { SwitchView } from "./SwitchView";

/** The Editor's bar over the conversation beside the code: which session shows, a new one, and what puts the conversation away. */
export function ChatHead({
  workspaceId,
  sessionId,
  onSelectSession,
  onHide,
  onBackToChat,
}: {
  workspaceId: string;
  /** The session showing; null is a new one. */
  sessionId: string | null;
  onSelectSession(id: string | null): void;
  onHide(): void;
  onBackToChat(): void;
}) {
  return (
    // Over the conversation, which its list opens onto.
    <div className="@container/switch z-20 flex h-11 min-w-0 shrink-0 items-center gap-1 border-b border-l px-2" style={{ gridArea: "head" }}>
      <SessionPicker workspaceId={workspaceId} sessionId={sessionId} side="bottom" className="flex-1" onSelect={onSelectSession} />
      <Tooltip content="Hide conversation">
        <Button className="text-muted-foreground" size="icon-sm" variant="ghost" aria-label="Hide conversation" onClick={onHide}>
          <PanelRightClose />
        </Button>
      </Tooltip>
      <SwitchView to="chat" onClick={onBackToChat} />
    </div>
  );
}
