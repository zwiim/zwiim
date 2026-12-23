import { useEffect, useRef, useState } from "react";
import { useHost } from "@/lib/host-context";
import { summaryState, type SessionState } from "@/lib/session-state";
import { UNTITLED_CHAT } from "@/constants";

/** What a chat's change says, once: it started working, it replied (stopped working and waits for nothing), or it waits on you. */
function said(before: SessionState | undefined, now: SessionState): string | null {
  if (before === undefined || before === now) return null;
  if (now === "working") return "working";
  if (now === "needs you") return "waiting on you";
  if (now === "failed") return "failed";
  return before === "working" || before === "needs you" ? "replied" : null;
}

/**
 * A polite live region for the chats with no workspace, whichever view shows: "<title>: working", "<title>: replied".
 * A chat seen for the first time is not news. Nothing is drawn.
 */
export function ChatAnnouncements() {
  const chats = useHost((s) => s.freeSessions);
  const seen = useRef(new Map<string, SessionState>());
  const [line, setLine] = useState("");
  useEffect(() => {
    const lines: string[] = [];
    const now = new Map<string, SessionState>();
    for (const c of chats) {
      const state = summaryState(c);
      now.set(c.session_id, state);
      const words = said(seen.current.get(c.session_id), state);
      if (words) lines.push(`${c.title || UNTITLED_CHAT}: ${words}`);
    }
    seen.current = now;
    if (lines.length > 0) setLine(lines.join(". "));
  }, [chats]);
  return (
    <p className="sr-only" aria-live="polite" aria-atomic data-testid="chat-announcement">
      {line}
    </p>
  );
}
