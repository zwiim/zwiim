import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import type { SessionSummary } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import type { Side } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { NEW_SESSION, SESSIONS_LABEL, UNTITLED_SESSION } from "@/constants";
import { useHost } from "@/lib/host-context";
import { STATE_DOT, summaryState, type SessionState } from "@/lib/session-state";
import { hint, shortcut } from "@/lib/shortcuts";
import { cn, plural } from "@/lib/utils";
import { useDeleteSession } from "@/panels/center/tabs";
import { relativeTime } from "@/panels/git/status";
import { focusArea } from "./areas";

const NO_SESSIONS: SessionSummary[] = [];

/** A session was chosen here. Docked, the picker is made again with it, so the new one takes over the focus. */
let chosen = false;
const titleOf = (s: SessionSummary) => s.title || UNTITLED_SESSION;

const Dot = ({ state }: { state: SessionState }) => (
  <span className={cn("size-2 shrink-0 rounded-full", STATE_DOT[state])} aria-hidden />
);

/**
 * The worktree's sessions in the Editor: the one that shows, by its title, and a list of all of them under it. A column this
 * narrow has no room for tabs whose words can be read.
 */
export function SessionPicker({
  workspaceId,
  sessionId,
  side,
  plus = true,
  className,
  onSelect,
}: {
  workspaceId: string;
  /** The session showing; null is a new one. */
  sessionId: string | null;
  /** Where its list opens. */
  side: Side;
  /** New session beside it too; without room for it, it is in the list. */
  plus?: boolean;
  className?: string;
  onSelect(id: string | null): void;
}) {
  const sessions = useHost((s) => s.sessionsByWorkspace[workspaceId] ?? NO_SESSIONS);
  const states = useHost((s) => (s.sessionsByWorkspace[workspaceId] ?? NO_SESSIONS).map((x) => summaryState(x, s.sessions[x.session_id])).join("|")).split("|") as SessionState[];
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const deleting = useDeleteSession((id) => {
    if (id !== sessionId) return;
    const at = sessions.findIndex((s) => s.session_id === id);
    choose((sessions[at + 1] ?? sessions[at - 1])?.session_id ?? null);
  }, SESSIONS_LABEL);
  function choose(id: string | null) {
    chosen = true;
    onSelect(id);
  }
  useLayoutEffect(() => {
    if (!chosen) return;
    chosen = false;
    // A new one is for writing to.
    if (sessionId === null && focusArea("composer")) return;
    if (!document.activeElement || document.activeElement === document.body) button.current?.focus();
  }, [sessionId]);
  const stateOf = (s: SessionSummary): SessionState => states[sessions.indexOf(s)] ?? "idle";
  const shown = sessions.find((s) => s.session_id === sessionId);
  const title = shown ? titleOf(shown) : NEW_SESSION;
  const state = shown ? stateOf(shown) : "idle";
  const waiting = sessions.filter((s) => s.session_id !== sessionId && stateOf(s) === "needs you").length;
  return (
    <nav aria-label={SESSIONS_LABEL} className={cn("flex min-w-0 items-center gap-0.5", className)}>
      <div className="relative flex min-w-0">
        <button
          ref={button}
          type="button"
          className={cn(
            "hover:bg-muted text-ui flex h-7 min-w-0 items-center gap-2 rounded-control px-2 font-medium transition-colors",
            open && "bg-muted",
          )}
          aria-current="page"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={[`Session: ${title}`, state !== "idle" && state, waiting > 0 && `${plural(waiting, "other needs", "others need")} you`].filter(Boolean).join(", ")}
          title={title}
          onClick={() => setOpen(!open)}
        >
          {STATE_DOT[state] && <Dot state={state} />}
          <span className="truncate">{title}</span>
          {waiting > 0 && (
            <span className="bg-warn/15 text-warn-text grid h-4 min-w-4 shrink-0 place-items-center rounded-full px-1 text-2xs font-semibold tabular-nums">
              {waiting}
            </span>
          )}
          <ChevronDown className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
        </button>
        <Menu open={open} anchor={button} side={side} label={SESSIONS_LABEL} className={side === "bottom" ? "w-[min(20rem,calc(100cqw-1rem))]" : "w-80"} onClose={() => setOpen(false)}>
          <div className="flex max-h-[min(24rem,50vh)] flex-col gap-0.5 overflow-y-auto overscroll-contain">
            {sessions.map((s) => {
              const is = stateOf(s);
              const when = Date.parse(s.updated_at) ? relativeTime(s.updated_at) : "";
              return (
                <MenuItem
                  key={s.session_id}
                  checked={s.session_id === sessionId}
                  title={titleOf(s)}
                  className={cn("h-auto min-h-8 py-1.5 focus-visible:-outline-offset-2", s.session_id === sessionId && "bg-accent font-medium")}
                  onSelect={() => choose(s.session_id)}
                >
                  <span className="grid w-2 shrink-0 place-items-center">{STATE_DOT[is] && <Dot state={is} />}</span>
                  <span className="line-clamp-2 min-w-0 flex-1">{titleOf(s)}</span>{" "}
                  <span className="text-muted-foreground shrink-0 text-xs font-normal">{is === "idle" ? when : is[0]!.toUpperCase() + is.slice(1)}</span>
                </MenuItem>
              );
            })}
          </div>
          <div role="separator" className="bg-border -mx-1 my-0.5 h-px shrink-0" />
          <MenuItem shortcut={shortcut("new-session").combo} onSelect={() => choose(null)}>
            <Plus className="size-3.5" /> {NEW_SESSION}
          </MenuItem>
          {shown && (
            <MenuItem className="text-destructive" onSelect={() => button.current && deleting.ask(shown, button.current.getBoundingClientRect())}>
              <Trash2 className="size-3.5" /> Delete this session…
            </MenuItem>
          )}
        </Menu>
      </div>
      {plus && (
        <Tooltip content={`${NEW_SESSION} (${hint("new-session")})`}>
          <Button className="text-muted-foreground" size="icon-sm" variant="ghost" aria-label={NEW_SESSION} onClick={() => choose(null)}>
            <Plus />
          </Button>
        </Tooltip>
      )}
      {deleting.confirm}
    </nav>
  );
}
