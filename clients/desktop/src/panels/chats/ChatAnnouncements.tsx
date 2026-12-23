import { useEffect, useRef, useState } from "react";
import { useHost } from "@/lib/host-context";
import { summaryState, type SessionState } from "@/lib/session-state";
import { UNTITLED_CHAT } from "@/constants";
import { placeName } from "@/lib/move-chat";

/** What a chat's change says, once: it started working, it replied (stopped working and waits for nothing), or it waits on you. */
function said(before: SessionState | undefined, now: SessionState): string | null {
  if (before === undefined || before === now) return null;
  if (now === "working") return "working";
  if (now === "needs you") return "waiting on you";
  if (now === "failed") return "failed";
  return before === "working" || before === "needs you" ? "replied" : null;
}

/** What the person is told of a chat that moved. */
const movedWords = (place: string) => `moved to ${place}`;

/**
 * A polite live region for the chats with no workspace, whichever view shows: "<title>: working", "<title>: replied".
 * A chat seen for the first time is not news. Nothing is drawn.
 */
export function ChatAnnouncements() {
  const chats = useHost((s) => s.freeSessions);
  const workspaces = useHost((s) => s.workspaces);
  const seen = useRef(new Map<string, { state: SessionState; moved: boolean }>());
  const [line, setLine] = useState("");
  useEffect(() => {
    const lines: string[] = [];
    const now = new Map<string, { state: SessionState; moved: boolean }>();
    for (const c of chats) {
      const state = summaryState(c);
      const moved = !!c.moved_to;
      now.set(c.session_id, { state, moved });
      const before = seen.current.get(c.session_id);
      const words = moved && before && !before.moved ? movedWords(placeName(c.moved_to!.workspace_id, workspaces)) : said(before?.state, state);
      if (words) lines.push(`${c.title || UNTITLED_CHAT}: ${words}`);
    }
    seen.current = now;
    if (lines.length > 0) setLine(lines.join(". "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chats]);
  return (
    <p className="sr-only" aria-live="polite" aria-atomic data-testid="chat-announcement">
      {line}
    </p>
  );
}
