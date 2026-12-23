import { useMemo, useRef, useState } from "react";
import { MoreHorizontal, MoveUpRight, Pin, PinOff, Trash2 } from "lucide-react";
import type { SessionSummary } from "@zwiim/sdk";
import { MOVE_LABEL, MOVED_TO, OPEN_CHATS, UNAVAILABLE, UNTITLED_CHAT } from "@/constants";
import { AgentIcon } from "@/components/AgentIcon";
import { StatusMark } from "@/components/StatusMark";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useHost } from "@/lib/host-context";
import { chatDragProps } from "@/lib/chat-drag";
import { placeName, useMoveBlocked } from "@/lib/move-chat";
import { pinnedChats, togglePinnedChat } from "@/lib/prefs";
import { summaryState } from "@/lib/session-state";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { relativeTime } from "@/panels/git/status";
import { useDeleteSession } from "@/panels/center/tabs";
import { HOVER_ACTION } from "@/panels/Sidebar";
import { chatTime, groupChats } from "./groups";

/**
 * The sidebar's Chats: the sessions that have no workspace, under Pinned, Today and Earlier. A row is a main
 * button and, beside it, a ⋯ button (never one control inside another); the menu (Pin, Delete) also opens on a
 * right-click and on ⇧F10. A pin is a preference of this computer.
 */
export function ChatList({
  openId,
  onOpen,
  onMove,
  onDeleted,
}: {
  /** The chat shown in the middle. */
  openId: string | null;
  onOpen(id: string): void;
  /** "Move to worktree…" for chat `id`. */
  onMove(id: string): void;
  /** The Host deleted a chat. */
  onDeleted(id: string): void;
}) {
  const chats = useHost((s) => s.freeSessions);
  const hostId = useHost((s) => s.host?.host_id ?? null);
  const agents = useHost((s) => s.agents);
  // A string, so the pref re-reads only when the pins change.
  const pins = usePref(() => (hostId ? pinnedChats(hostId).join("\n") : ""));
  const groups = useMemo(() => groupChats(chats, pins ? pins.split("\n") : []), [chats, pins]);
  const [menu, setMenu] = useState<string | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  // The menu stays mounted on its row through its exit, so it fades out as every menu does.
  const lastMenu = useRef(menu);
  if (menu) lastMenu.current = menu;
  const deleting = useDeleteSession((id) => {
    if (hostId && pins.split("\n").includes(id)) togglePinnedChat(hostId, id);
    onDeleted(id);
  }, OPEN_CHATS);

  if (chats.length === 0) {
    return <p className="text-muted-foreground px-2 text-xs">No chats yet. Start one with New chat.</p>;
  }
  const open = (id: string, el: HTMLElement) => {
    anchor.current = el;
    setMenu(id);
  };
  return (
    <nav className="animate-fade-in -mx-2 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2" aria-label="Chats" data-testid="chat-list">
      {groups.map((g) => (
        <div key={g.id} role="group" aria-label={g.label} className="flex flex-col gap-px">
          <h3 className="text-muted-foreground text-2xs mt-1.5 flex h-6 shrink-0 items-center px-2 font-semibold tracking-wide uppercase">
            {g.label}
          </h3>
          {g.chats.map((c) => {
            const pinned = pins.split("\n").includes(c.session_id);
            const name = agents?.find((a) => a.agent === c.agent)?.name ?? c.agent ?? "Agent";
            return (
              <ChatRow
                key={c.session_id}
                chat={c}
                agentName={name}
                selected={openId === c.session_id}
                menuOpen={menu === c.session_id}
                onOpen={() => onOpen(c.session_id)}
                onMenu={(el) => open(c.session_id, el)}
              >
                {(menu ?? lastMenu.current) === c.session_id && (
                  <Menu
                    open={menu === c.session_id}
                    anchor={anchor}
                    side="bottom"
                    align="start"
                    label={c.title || UNTITLED_CHAT}
                    className="left-8"
                    onClose={() => setMenu(null)}
                  >
                    <MoveItem chatId={c.session_id} onMove={onMove} />
                    {hostId && (
                      <MenuItem onSelect={() => togglePinnedChat(hostId, c.session_id)}>
                        {pinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
                        {pinned ? "Unpin" : "Pin"}
                      </MenuItem>
                    )}
                    <div className="bg-border my-1 h-px" role="separator" />
                    <MenuItem
                      className="text-destructive"
                      onSelect={() => deleting.ask(c, (anchor.current ?? document.body).getBoundingClientRect())}
                    >
                      <Trash2 className="size-4" aria-hidden />
                      Delete…
                    </MenuItem>
                  </Menu>
                )}
              </ChatRow>
            );
          })}
        </div>
      ))}
      {deleting.confirm}
    </nav>
  );
}

/** The row menu's move item: when the chat cannot move it stays, `aria-disabled`, and says why. */
function MoveItem({ chatId, onMove }: { chatId: string; onMove(id: string): void }) {
  const why = useMoveBlocked(chatId);
  return (
    <MenuItem aria-disabled={why !== null || undefined} title={why ?? undefined} onSelect={() => onMove(chatId)}>
      <MoveUpRight className="size-4" aria-hidden />
      {MOVE_LABEL}
      {why && (
        <>
          <span className="text-muted-foreground ml-auto text-xs" aria-hidden>
            {UNAVAILABLE.toLowerCase()}
          </span>
          <span className="sr-only">{`, ${UNAVAILABLE.toLowerCase()}: ${why}`}</span>
        </>
      )}
    </MenuItem>
  );
}

function ChatRow({
  chat,
  agentName,
  selected,
  menuOpen,
  onOpen,
  onMenu,
  children,
}: {
  chat: SessionSummary;
  agentName: string;
  selected: boolean;
  menuOpen: boolean;
  onOpen(): void;
  /** Open the row's menu, from the element that asked. */
  onMenu(from: HTMLElement): void;
  /** The menu, when it is open: placed against the row. */
  children?: React.ReactNode;
}) {
  const title = chat.title || UNTITLED_CHAT;
  const state = summaryState(chat);
  const idle = state === "idle";
  // A chat that moved stays, dimmed, with an arrow; the words say where.
  const moved = chat.moved_to ?? null;
  const place = useHost((s) => (moved ? placeName(moved.workspace_id, s.workspaces) : null));
  return (
    <div
      className={cn(
        "group rounded-control relative flex h-8 shrink-0 items-center transition-colors duration-120",
        selected ? "bg-accent" : "hover:bg-muted focus-within:bg-muted",
      )}
      {...chatDragProps(chat.session_id)}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.currentTarget.querySelector<HTMLElement>("[data-chat-main]") ?? e.currentTarget);
      }}
    >
      <button
        type="button"
        data-chat-main=""
        className={cn(
          "rounded-control text-ui flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left",
          selected && "font-medium",
          moved && "text-muted-foreground",
        )}
        aria-current={selected ? "true" : undefined}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
            e.preventDefault();
            onMenu(e.currentTarget);
          }
        }}
      >
        {chat.agent && (
          <span className={cn("shrink-0", moved && "opacity-50")}>
            <AgentIcon agent={chat.agent} name={agentName} size={16} />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate" title={title}>
          {title}
        </span>
        {moved ? (
          <MoveUpRight className="size-3.5 shrink-0" aria-hidden />
        ) : idle ? (
          <span className="text-muted-foreground shrink-0 text-xs" aria-hidden>
            {chatTime(chat.updated_at)}
          </span>
        ) : (
          <StatusMark state={state} />
        )}
        {/* The words behind the short time, and the agent that works the chat. */}
        <span className="sr-only">{`${agentName}${moved ? `, ${MOVED_TO.toLowerCase()} ${place}` : idle ? `, ${relativeTime(chat.updated_at)}` : ""}`}</span>
      </button>
      <Tooltip content="More">
        <button
          type="button"
          className={cn(
            "text-muted-foreground hover:bg-accent hover:text-foreground rounded-chip mr-1 grid size-6 shrink-0 place-items-center transition-[opacity,background-color,color]",
            HOVER_ACTION,
            (selected || menuOpen) && "opacity-100",
          )}
          aria-label={`More for ${title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => onMenu(e.currentTarget)}
        >
          <MoreHorizontal className="size-3.5" aria-hidden />
        </button>
      </Tooltip>
      {children}
    </div>
  );
}
