import { SessionPicker } from "./SessionPicker";

/** The Editor's bar over the conversation beside the code: which session shows, and a new one. */
export function ChatHead({
  workspaceId,
  sessionId,
  onSelectSession,
}: {
  workspaceId: string;
  /** The session showing; null is a new one. */
  sessionId: string | null;
  onSelectSession(id: string | null): void;
}) {
  return (
    // Over the conversation, which its list opens onto.
    <div className="bg-sidebar @container/switch z-20 flex min-w-0 shrink-0 items-center border-b border-l px-2" style={{ gridArea: "head" }}>
      <SessionPicker workspaceId={workspaceId} sessionId={sessionId} side="bottom" className="flex-1 justify-between" onSelect={onSelectSession} />
    </div>
  );
}
