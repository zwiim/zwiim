// The follow-ups waiting for the agent's running turn to end, as chips inside
// the composer above the message. The Host keeps the queue, so every device
// shows and changes the same one; it sends them in order as turns end, and
// holds them after a stopped or failed turn until the user sends one.

import { useEffect, useRef, useState } from "react";
import { Clock, Paperclip, X } from "lucide-react";
import type { QueuedFollowUp } from "@zwiim/sdk";

import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { MentionText, mentionPlain } from "@/components/MentionText";
import { errorMessage, useController } from "@/lib/host-context";

/** The start of a queued message, for the names of its chip's buttons. */
function start(f: QueuedFollowUp): string {
  const text = mentionPlain(f.text).trim();
  if (!text) return "Attachments only";
  if (text.length <= 40) return text;
  // Cut at a word where one ends late enough.
  const cut = text.slice(0, 40);
  const space = cut.lastIndexOf(" ");
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function QueueChips({
  sessionId,
  items,
  running,
  disabled,
  onPull,
}: {
  sessionId: string;
  items: readonly QueuedFollowUp[];
  /** The agent is in a turn: the first goes out when it ends. */
  running: boolean;
  disabled: boolean;
  /** Puts a message taken out of the queue into the box, to edit and send again. */
  onPull(text: string): void;
}) {
  const controller = useController();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Whether it went through; what went wrong shows under the chips. */
  async function act(run: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await run();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const alert = error && (
    <p className="text-destructive pt-1.5 text-xs" role="alert">
      {error}
    </p>
  );
  // What went wrong still says so once the queue it was about has gone.
  if (items.length === 0) return alert ? <div className="px-4 pt-2">{alert}</div> : null;
  return (
    <div className="px-3 pt-3" data-testid="queued">
      <div
        className="flex flex-wrap gap-1.5"
        role="list"
        aria-label={running ? "Sends when the agent finishes" : "Held until you send one"}
      >
        {items.map((f, i) => (
          <QueueChip
            key={f.follow_up_id}
            item={f}
            next={running && i === 0}
            running={running}
            disabled={disabled || busy}
            onPull={() =>
              void act(async () => {
                await controller.removeFollowUp(sessionId, f.follow_up_id);
                // As it reads: the composer links its mentions again on send.
                onPull(mentionPlain(f.text));
              })
            }
            onEdit={(text) => act(() => controller.editFollowUp(sessionId, f.follow_up_id, text))}
            onRemove={() => void act(() => controller.removeFollowUp(sessionId, f.follow_up_id))}
            onSend={() => void act(() => controller.sendQueuedFollowUp(sessionId, f.follow_up_id))}
          />
        ))}
      </div>
      {alert}
    </div>
  );
}

/**
 * One queued message: a clock, its text (the full text in the tooltip) and ×. Clicking the text takes it
 * out of the queue into the box; one with files is edited in place instead, so its files stay with it.
 * Its context menu sends it next.
 */
function QueueChip({
  item,
  next,
  running,
  disabled,
  onPull,
  onEdit,
  onRemove,
  onSend,
}: {
  item: QueuedFollowUp;
  /** The turn runs and this one already goes next. */
  next: boolean;
  running: boolean;
  disabled: boolean;
  onPull(): void;
  /** Whether the Host took the new text. */
  onEdit(text: string): Promise<boolean>;
  onRemove(): void;
  onSend(): void;
}) {
  const text = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  // The edit is being saved or dropped: the blur that follows is not another save.
  const settling = useRef(false);
  // Focus goes back to the text once the editor is gone and the chip takes it again.
  const refocus = useRef(false);
  const name = start(item);
  useEffect(() => {
    if (editing !== null || disabled || !refocus.current) return;
    refocus.current = false;
    text.current?.focus();
  }, [editing, disabled]);

  function edit() {
    settling.current = false;
    setEditing(item.text);
  }

  /** Saves the edit (blur saves too); a failed save keeps the editor open with its error. */
  async function save(back: boolean) {
    if (editing === null || settling.current) return;
    settling.current = true;
    const next = editing.trim();
    const ok = next === item.text.trim() || (await onEdit(next));
    if (!ok) {
      settling.current = false;
      return;
    }
    refocus.current = back;
    setEditing(null);
  }

  return (
    <span
      role="listitem"
      className="bg-background border-border relative flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-control border pr-0.5 pl-2 text-xs"
      data-testid="queued-chip"
    >
      <Clock className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
      {editing !== null ? (
        <input
          autoFocus
          aria-label="Queued message text"
          className="min-w-0 flex-1 bg-transparent outline-none"
          value={editing}
          // Read-only while it saves, not disabled: a disabled field loses focus, which would save again.
          readOnly={disabled}
          onChange={(e) => setEditing(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void save(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              settling.current = true;
              refocus.current = true;
              setEditing(null);
            }
          }}
          onBlur={() => void save(false)}
        />
      ) : (
        <Tooltip
          className="min-w-0"
          content={
            <span className="block max-w-80 break-words whitespace-pre-wrap">
              {item.text ? <MentionText text={item.text} /> : "Attachments only"}
            </span>
          }
        >
          <button
            ref={text}
            type="button"
            className="hover:decoration-faint min-w-0 max-w-75 truncate text-left underline-offset-2 outline-none hover:underline focus-visible:underline disabled:opacity-50"
            aria-label={`Edit queued message: ${name}`}
            disabled={disabled}
            onClick={() => (item.attachments > 0 ? edit() : onPull())}
            onContextMenu={(e) => {
              e.preventDefault();
              if (!disabled) setMenu(true);
            }}
            onKeyDown={(e) => {
              // The keyboard's way to the context menu.
              if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
              e.preventDefault();
              if (!disabled) setMenu(true);
            }}
          >
            {item.text ? <MentionText text={item.text} /> : <span className="text-muted-foreground">Attachments only</span>}
          </button>
        </Tooltip>
      )}
      {item.attachments > 0 && (
        <span className="text-muted-foreground flex shrink-0 items-center gap-0.5" title="Attached files">
          <Paperclip className="size-3" aria-hidden />
          {item.attachments}
        </span>
      )}
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring/50 grid size-5 shrink-0 place-items-center rounded-chip transition-colors outline-none focus-visible:ring-2 disabled:opacity-50"
        aria-label={`Remove queued message: ${name}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <X className="size-3" />
      </button>
      <Menu open={menu} anchor={text} side="top" align="start" label="Queued message" onClose={() => setMenu(false)}>
        {running ? (
          <MenuItem disabled={next} onSelect={onSend}>
            {next ? "Sends next" : "Send this one next"}
          </MenuItem>
        ) : (
          <MenuItem onSelect={onSend}>Send this one now</MenuItem>
        )}
        <MenuItem onSelect={onRemove}>Remove</MenuItem>
      </Menu>
    </span>
  );
}
