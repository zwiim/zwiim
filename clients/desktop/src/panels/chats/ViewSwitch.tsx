import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { SegmentedControl } from "@/components/ui/segmented";
import { draggedChat, useDraggedChat } from "@/lib/chat-drag";
import { useHost } from "@/lib/host-context";
import type { SidebarView } from "@/lib/prefs";
import { ChatAnnouncements } from "./ChatAnnouncements";

const NAMES: Record<SidebarView, string> = { workspaces: "Workspaces", chats: "Chats" };

/**
 * "Workspaces | Chats" under the sidebar's header. Chats carries how many chats wait on the person;
 * a change says itself politely, since the keys that make it (⌥⌘1, ⌥⌘2) show nothing at the switch.
 */
export function ViewSwitch({
  view,
  onChange,
  onMoveChat,
}: {
  view: SidebarView;
  onChange(view: SidebarView): void;
  /** A chat was dropped on Workspaces: move it to a worktree. */
  onMoveChat(id: string): void;
}) {
  // While a chat is dragged, Workspaces is where it can be dropped.
  const dragging = useDraggedChat() !== null;
  const [over, setOver] = useState(false);
  const waiting = useHost((s) => s.freeSessions.filter((x) => x.attention === "needs_you").length);
  const [said, setSaid] = useState("");
  const first = useRef(true);
  useEffect(() => {
    // What the window opens on is not news.
    if (first.current) first.current = false;
    else setSaid(`Showing ${NAMES[view]}`);
  }, [view]);
  return (
    <>
      <SegmentedControl
        size="sm"
        stretch
        label="Show"
        value={view}
        options={[
          {
            value: "workspaces",
            label: dragging ? "Drop to move" : NAMES.workspaces,
            optionProps: {
              className: dragging ? cn("outline-brand outline-1 -outline-offset-2 outline-dashed", over ? "bg-brand-soft text-brand" : "text-brand") : undefined,
              onDragEnter: (e) => draggedChat() && (e.preventDefault(), setOver(true)),
              onDragOver: (e) => draggedChat() && e.preventDefault(),
              onDragLeave: () => setOver(false),
              onDrop: (e) => {
                const id = draggedChat();
                setOver(false);
                if (!id) return;
                e.preventDefault();
                onMoveChat(id);
              },
            },
          },
          { value: "chats", label: NAMES.chats, badge: waiting },
        ]}
        onChange={onChange}
      />
      <p className="sr-only" aria-live="polite" aria-atomic data-testid="view-announcement">
        {said}
      </p>
      <ChatAnnouncements />
    </>
  );
}
