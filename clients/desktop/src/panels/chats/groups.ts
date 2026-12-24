import type { SessionSummary } from "@zwiim/sdk";

export interface ChatGroup {
  id: "pinned" | "today" | "earlier";
  label: string;
  chats: SessionSummary[];
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * The chats as the sidebar lists them: Pinned (in the order pinned), then Today and Earlier, newest first.
 * A group with no chat is left out.
 */
export function groupChats(chats: readonly SessionSummary[], pinned: readonly string[], now = new Date()): ChatGroup[] {
  const newest = [...chats].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const pins = pinned.flatMap((id) => newest.find((c) => c.session_id === id) ?? []);
  const rest = newest.filter((c) => !pinned.includes(c.session_id));
  const today = rest.filter((c) => sameDay(new Date(c.updated_at), now));
  const groups: ChatGroup[] = [
    { id: "pinned", label: "Pinned", chats: pins },
    { id: "today", label: "Today", chats: today },
    { id: "earlier", label: "Earlier", chats: rest.filter((c) => !today.includes(c)) },
  ];
  return groups.filter((g) => g.chats.length > 0);
}

/** A row's time: "now", "5m", "2h" today, the weekday within a week, else "Dec 19". */
export function chatTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (Number.isNaN(minutes) || minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (sameDay(at, now)) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 7 * 24 * 60) return at.toLocaleDateString("en-US", { weekday: "short" });
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
