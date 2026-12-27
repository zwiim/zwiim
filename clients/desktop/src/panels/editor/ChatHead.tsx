import { useEffect, useRef } from "react";
import { MessageSquare, PanelRightClose, Plus, X } from "lucide-react";
import type { SessionSummary } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { NEW_SESSION, SESSIONS_LABEL } from "@/constants";
import { useHost } from "@/lib/host-context";
import { hint } from "@/lib/shortcuts";
import { SessionTab, tabClass, useDeleteSession } from "@/panels/center/tabs";
import { SwitchView } from "./SwitchView";

const NO_SESSIONS: SessionSummary[] = [];

/** The Editor's bar over the conversation: the worktree's sessions, a new one, and what puts the conversation away. */
export function ChatHead({
  workspaceId,
  sessionId,
  place,
  onSelectSession,
  onHide,
  onBackToChat,
}: {
  workspaceId: string;
  /** The session showing; null is a new one. */
  sessionId: string | null;
  /** A column beside the code, or the top of the conversation opened over it. */
  place: "beside" | "overlay";
  onSelectSession(id: string | null): void;
  onHide(): void;
  /** Absent over the code: the files' bar has it. */
  onBackToChat?(): void;
}) {
  const listed = useHost((s) => s.sessionsByWorkspace[workspaceId] ?? NO_SESSIONS);
  // The host lists newest first; tabs open left to right.
  const sessions = [...listed].reverse();
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [sessionId]);
  const deleting = useDeleteSession((id) => {
    if (id !== sessionId) return;
    const at = sessions.findIndex((s) => s.session_id === id);
    onSelectSession((sessions[at + 1] ?? sessions[at - 1])?.session_id ?? null);
  }, SESSIONS_LABEL);
  return (
    <>
      <div
        className="@container/switch flex h-11 min-w-0 shrink-0 items-center gap-1 border-b px-2"
        style={place === "beside" ? { gridArea: "head" } : undefined}
      >
        <nav ref={strip} className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" aria-label={SESSIONS_LABEL}>
          {sessions.map((s) => (
            <SessionTab
              key={s.session_id}
              session={s}
              selected={sessionId === s.session_id}
              onSelect={() => onSelectSession(s.session_id)}
              onDelete={(anchor) => deleting.ask(s, anchor)}
            />
          ))}
          {sessionId === null && (
            <button className={tabClass(true)} aria-current="page" onClick={() => onSelectSession(null)}>
              <MessageSquare className="size-3.5 shrink-0" />
              <span className="truncate">{NEW_SESSION}</span>
            </button>
          )}
        </nav>
        <Tooltip content={`${NEW_SESSION} (${hint("new-session")})`}>
          <Button
            className="text-muted-foreground"
            size="icon-sm"
            variant="ghost"
            aria-label={NEW_SESSION}
            onClick={() => onSelectSession(null)}
          >
            <Plus />
          </Button>
        </Tooltip>
        <Tooltip content="Hide conversation">
          <Button className="text-muted-foreground" size="icon-sm" variant="ghost" aria-label="Hide conversation" onClick={onHide}>
            {place === "beside" ? <PanelRightClose /> : <X />}
          </Button>
        </Tooltip>
        {onBackToChat && <SwitchView to="chat" onClick={onBackToChat} />}
      </div>
      {deleting.confirm}
    </>
  );
}
