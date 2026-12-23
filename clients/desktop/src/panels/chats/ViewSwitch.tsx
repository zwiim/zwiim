import { useEffect, useRef, useState } from "react";
import { SegmentedControl } from "@/components/ui/segmented";
import { useHost } from "@/lib/host-context";
import type { SidebarView } from "@/lib/prefs";
import { ChatAnnouncements } from "./ChatAnnouncements";

const NAMES: Record<SidebarView, string> = { workspaces: "Workspaces", chats: "Chats" };

/**
 * "Workspaces | Chats" under the sidebar's header. Chats carries how many chats wait on the person;
 * a change says itself politely, since the keys that make it (⌥⌘1, ⌥⌘2) show nothing at the switch.
 */
export function ViewSwitch({ view, onChange }: { view: SidebarView; onChange(view: SidebarView): void }) {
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
          { value: "workspaces", label: NAMES.workspaces },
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
