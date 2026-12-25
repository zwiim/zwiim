import { useEffect, useRef, useState } from "react";
import { Globe, MessageSquare, Plus, X } from "lucide-react";
import type { OptionsRequest } from "@zwiim/sdk";
import { NEW_CHAT, OPEN_CHATS, UNTITLED_CHAT, WIDE_CHAT } from "@/constants";
import { AgentIcon } from "@/components/AgentIcon";
import { StatusMark, statusLabel } from "@/components/StatusMark";
import { Button } from "@/components/ui/button";
import { useDrawer } from "@/components/ui/drawer";
import { useHost } from "@/lib/host-context";
import { summaryState } from "@/lib/session-state";
import type { PanelMode } from "@/lib/shell";
import { hint, useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { BrowserPanel } from "@/panels/BrowserPanel";
import { TAB_SHORTCUTS, tabClass, tabClose } from "@/panels/center/tabs";
import { MoveButton } from "./MoveButton";
import { SessionPanel, type NewChatSeed } from "@/panels/SessionPanel";

/** What `ChatsCenter` shows the Browser in: docked beside the chat, or a drawer over it (`shellMode`). */
export interface ChatsPanel {
  mode: PanelMode;
  width: number;
}

/**
 * The middle while the sidebar lists chats: the open chats as tabs, the chat shown (a new one when none is),
 * and the Browser from a button in the bar. A chat has no workspace, so no Files, Diff, Git or terminal.
 * A tab's × closes the tab; deleting a chat is the list's.
 */
export function ChatsCenter({
  chatId,
  tabs,
  onSelect,
  onClose,
  onStarted,
  seed,
  onNewChat,
  arrived,
  onArrive,
  newChatAsks,
  onMove,
  onOpenSession,
  panel,
  wide,
  onWide,
  leading,
  strip,
  shortcuts,
}: {
  /** The chat shown; null: a new one, started from its composer. */
  chatId: string | null;
  /** The open chats, left to right. */
  tabs: readonly string[];
  onSelect(id: string | null): void;
  onClose(id: string): void;
  /** A new chat's first message went: it is open now, or, with the worktree it was started in, a session there. */
  onStarted(id: string, workspaceId?: string): void;
  /** What a new chat starts with, from the model picker's "new chat with another agent". */
  seed: NewChatSeed | null;
  onNewChat(agent: string, request: OptionsRequest): void;
  /** See `SessionPanel`'s `arrived`. */
  arrived: string | null;
  onArrive(id: string | null): void;
  /** Counts each ask for a new chat; the landing shown already takes focus again. */
  newChatAsks: number;
  /** "Move to worktree…" for chat `id`. */
  onMove(id: string): void;
  /** Open a session that may be in a worktree: where a moved chat went. */
  onOpenSession(workspaceId: string | null, id: string): void;
  panel: ChatsPanel;
  /** The Browser fills the middle beside a narrow chat (Expand), and the sidebar folds. */
  wide: boolean;
  onWide(wide: boolean): void;
  /** Before the tabs: the ☰ that opens the sidebar when it has no column. */
  leading?: React.ReactNode;
  /** Under the bar: the connection's strip. */
  strip?: React.ReactNode;
  /** The tabs' shortcuts run (they are on screen). */
  shortcuts: boolean;
}) {
  const [browser, setBrowser] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const asked = useRef(newChatAsks);
  useEffect(() => {
    if (asked.current === newChatAsks) return;
    asked.current = newChatAsks;
    // After the landing, if the ask made one, has drawn.
    const frame = requestAnimationFrame(() => body.current?.querySelector("textarea")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [newChatAsks]);
  const drafting = chatId === null;
  // The shown tab scrolls into view: a shortcut or a new chat can pick one past the strip's edge.
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    bar.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [chatId]);

  // The tabs left to right, as the shortcuts count them: the chats, then the new one.
  const order = [...tabs, ...(drafting ? [null] : [])];
  const at = order.indexOf(chatId);
  const cycle = (by: 1 | -1) => {
    if (order.length > 0) onSelect(order[(at + by + order.length) % order.length]!);
  };
  // A fixed list, so the hooks run in the same order every render.
  for (const [i, id] of TAB_SHORTCUTS.entries()) {
    useShortcut(id, () => onSelect(order[i === 8 ? order.length - 1 : i] ?? null), shortcuts && (i === 8 ? order.length > 0 : order.length > i));
  }
  useShortcut("next-tab", () => cycle(1), shortcuts);
  useShortcut("prev-tab", () => cycle(-1), shortcuts);
  useShortcut("new-session", () => onSelect(null), shortcuts);
  useShortcut("close-tab", () => chatId && onClose(chatId), shortcuts && chatId !== null);
  useShortcut("show-browser", () => setBrowser(true), shortcuts);

  const docked = panel.mode === "docked";
  // Wide holds only while the Browser shows docked; a drawer has no room to widen into.
  const expanded = wide && browser && docked;
  useEffect(() => {
    if (wide && !expanded) onWide(false);
  }, [wide, expanded, onWide]);
  const sheet = useDrawer({
    open: browser,
    enabled: !docked,
    side: "right",
    width: panel.width,
    label: "Browser",
    onClose: () => setBrowser(false),
  });
  const toggle = (
    <Button
      size="sm"
      variant="ghost"
      className={cn("my-auto shrink-0", browser && "bg-accent text-foreground")}
      aria-pressed={browser}
      title={`Browser (${hint("show-browser")})`}
      onClick={() => setBrowser((b) => !b)}
    >
      <Globe />
      Browser
    </Button>
  );

  return (
    <>
      <nav ref={bar} className="flex h-11 shrink-0 items-center gap-0.5 overflow-x-auto border-b px-2" aria-label={OPEN_CHATS}>
        {leading}
        {tabs.map((id) => (
          <ChatTab key={id} id={id} selected={chatId === id} onSelect={() => onSelect(id)} onClose={() => onClose(id)} />
        ))}
        {drafting && (
          <button className={tabClass(true)} aria-current="page" onClick={() => onSelect(null)}>
            <MessageSquare className="size-3.5 shrink-0" />
            <span className="truncate">{NEW_CHAT}</span>
          </button>
        )}
        <Button
          className="text-muted-foreground my-auto shrink-0"
          size="icon-sm"
          variant="ghost"
          title={`${NEW_CHAT} (${hint("new-session")})`}
          aria-label={NEW_CHAT}
          onClick={() => onSelect(null)}
        >
          <Plus />
        </Button>
        <span className="flex-1" />
        {chatId && <MoveButton chatId={chatId} onMove={onMove} />}
        {toggle}
      </nav>
      {strip}
      <div className="flex min-h-0 flex-1">
        <div ref={body} className="relative min-h-0 min-w-0 flex-1">
          <SessionPanel
            workspaceId={null}
            sessionId={chatId}
            onSessionStarted={onStarted}
            onNewChat={onNewChat}
            onOpenSession={onOpenSession}
            newChat={seed}
            arrived={arrived}
            onArrive={onArrive}
          />
        </div>
        {(browser || !docked) && (
          <>
            {sheet.scrim}
            <aside
              ref={sheet.ref}
              {...sheet.props}
              aria-label="Browser"
              className={cn(
                "bg-sidebar border-sidebar-border",
                docked ? "relative flex shrink-0 flex-col border-l" : cn(sheet.props.className, "flex flex-col"),
              )}
              style={docked ? { width: expanded ? `calc(100% - ${WIDE_CHAT}px)` : panel.width } : sheet.props.style}
            >
              {/* Docked, it is the worktree's Browser: its tabs on the top line, closed from the bar's Browser button.
                  A drawer keeps a header with ×, as it has no bar beside it. */}
              {!docked && (
                <div className="flex h-11 shrink-0 items-center justify-between border-b pr-2 pl-3.5">
                  <span className="text-ui font-medium">Browser</span>
                  <Button size="icon-sm" variant="ghost" title="Close browser" aria-label="Close browser" onClick={() => setBrowser(false)}>
                    <X />
                  </Button>
                </div>
              )}
              <div className="relative min-h-0 flex-1">
                {browser && (
                  <BrowserPanel
                    workspaceId={null}
                    sessionId={chatId}
                    active
                    wide={expanded}
                    onWide={docked ? () => onWide(!expanded) : undefined}
                  />
                )}
              </div>
            </aside>
          </>
        )}
      </div>
    </>
  );
}

/** An open chat's tab: its agent, or a mark while it works, waits or failed; its title; and × to close the tab. */
function ChatTab({ id, selected, onSelect, onClose }: { id: string; selected: boolean; onSelect(): void; onClose(): void }) {
  const chat = useHost((s) => s.freeSessions.find((x) => x.session_id === id));
  const agentName = useHost((s) => s.agents?.find((a) => a.agent === chat?.agent)?.name ?? chat?.agent ?? "Agent");
  const title = chat?.title || UNTITLED_CHAT;
  const state = chat ? summaryState(chat) : "idle";
  return (
    <div className={tabClass(selected)} title={title}>
      <button
        className="flex min-w-0 items-center gap-2"
        aria-label={statusLabel(state) ? `${title}, ${statusLabel(state)}` : undefined}
        aria-current={selected ? "page" : undefined}
        onClick={onSelect}
      >
        {state === "idle" ? chat?.agent && <AgentIcon agent={chat.agent} name={agentName} size={16} /> : <StatusMark state={state} />}
        <span className="truncate">{title}</span>
      </button>
      <button className={tabClose(selected)} aria-label={`Close ${title}`} title="Close tab" onClick={onClose}>
        <X className="size-3" />
      </button>
    </div>
  );
}
