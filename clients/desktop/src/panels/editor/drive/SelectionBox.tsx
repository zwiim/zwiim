import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Copy, Loader2, MessageSquare, Pencil, StickyNote, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { handToChat } from "@/lib/page-handoff";
import { shortcut, useShortcut, type ShortcutId } from "@/lib/shortcuts";
import type { OpenAt } from "../../center/tabs";
import type { Drive, Picked } from "./attach";
import { linesName, linesText, reference, type Lines } from "./lines";
import { letLinesGo, setAsking, setSelected } from "./selection";
import { requestEdit } from "./requests";
import { sendFromCode } from "./send";

export type Ask = "edit" | "ask" | "note";
const ASKS: Record<Ask, { label: string; go: string; hint: string; placeholder: string; keys: ShortcutId; icon: ReactNode }> = {
  edit: {
    label: "Edit",
    go: "Edit",
    hint: "The change shows here, to keep or undo",
    placeholder: "What should this code do instead?",
    keys: "edit-lines",
    icon: <Pencil />,
  },
  ask: {
    label: "Ask",
    go: "Ask",
    hint: "The answer comes in the conversation",
    placeholder: "What do you want to know about this code?",
    keys: "ask-lines",
    icon: <MessageSquare />,
  },
  note: {
    label: "Note",
    go: "Add note",
    hint: "Waits in the composer, sent with your next message",
    placeholder: "What should change here?",
    keys: "note-lines",
    icon: <StickyNote />,
  },
};
const KINDS = Object.keys(ASKS) as Ask[];

/** Marks the box, whose keys are not the file's. */
export const LINE_BOX = "data-line-box";

/** What the Editor lets a file ask, and of whom. */
export interface DriveTo {
  /** The worktree's session on screen; null without one. */
  sessionId: string | null;
  /** Its agent's name. */
  agent: string;
  /** A question went to it: its conversation shows. */
  onAsked(): void;
  /** Show another file of the worktree, in its changes. */
  onOpen(path: string): void;
  /** The person goes on to another file to review, at a change of it when they stepped there. */
  onReview(path: string, change?: OpenAt["change"]): void;
  /** The proposal (its request) drawn in place of the file on screen; null when it is not. */
  onProposal(requestId: string | null): void;
  /** Goes up when the card asks to show it, over typing too. */
  showAsked: number;
}

/**
 * Selected lines as something to talk about: a bar over them, and a box under them to ask in. `on`: this file is the one
 * the Editor shows.
 */
export function useSelectionBox({
  code,
  to,
  on,
  workspaceId,
  path,
  saved,
  save,
  moved,
  open,
  setOpen,
  focusCode,
}: {
  /** The file is in the Editor; else there is nothing of this. */
  code: boolean;
  to: DriveTo | null;
  on: boolean;
  workspaceId: string;
  path: string;
  /** The lines on screen are the ones on disk. */
  saved: boolean;
  /** Saves typing the file does not have yet, for the agent to find; false when it could not. Null with none. */
  save: (() => Promise<boolean>) | null;
  /** Where a line (1-based) of what is on screen is once that is saved. */
  moved(line: number): number;
  /** What the box asks, while it is open. */
  open: Ask | null;
  setOpen(ask: Ask | null): void;
  focusCode(): void;
}): { drive: Drive | null; /** Those selected; null for only a caret. */ lines: Lines | null; ui: ReactNode } {
  const controller = useController();
  const online = useOnline();
  const [bar] = useState(() => document.createElement("div"));
  const [box] = useState(() => document.createElement("div"));
  const [picked, setPicked] = useState<Picked | null>(null);
  // Kept when the box closes: Esc is not a way to lose what was typed.
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const wanted = useRef(false);
  const has = !!to;

  const lines: Lines | null = picked && { path, from: picked.from, to: picked.to, rows: picked.rows, saved };
  // While the box asks about them, they are the box's, not the composer's.
  const selection = has && on && !open && lines && !picked!.caret ? lines : null;
  const key = selection && JSON.stringify([picked!.n, selection]);
  useEffect(() => {
    if (!on || !has) return;
    setSelected(workspaceId, selection, picked?.n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, on, has, workspaceId]);
  useEffect(() => (on && has ? () => setSelected(workspaceId, null) : undefined), [on, has, workspaceId]);

  const why = !to?.sessionId ? "Start a session first" : !online ? "Not connected" : null;
  const show = (kind: Ask) => {
    if (why || !lines) return;
    setError(null);
    setOpen(kind);
    wanted.current = true;
    area.current?.focus();
  };
  const close = () => {
    setOpen(null);
    focusCode();
  };
  const asking = on && has && !!open;
  useEffect(() => {
    if (!asking) return;
    setAsking(workspaceId, true);
    return () => setAsking(workspaceId, false);
  }, [asking, workspaceId]);
  // Out of sight, it is not what the keys go to.
  useEffect(() => {
    if (!on || !has) setOpen(null);
  }, [on, has, setOpen]);

  async function go() {
    const say = text.trim();
    if (!open || !lines || !to?.sessionId || sending) return;
    if (!say || why) return area.current?.focus();
    if (open === "note") handToChat(to.sessionId, { kind: "note", label: reference(lines), text: linesText(lines, say) });
    else {
      setSending(true);
      setError(null);
      try {
        const { sessionId } = to;
        if (open === "edit") {
          // Before the save: after it nothing is moved any more.
          const at = save ? { from: moved(lines.from), to: Math.max(moved(lines.from), moved(lines.to)) } : {};
          if (save && !(await save())) return setError("Your typing could not be saved, so nothing was sent.");
          const message = linesText({ ...lines, ...at, saved: true }, say);
          await requestEdit(controller, { workspaceId, sessionId, path, say, text: message }, () => sendFromCode(controller, sessionId, message));
        } else await sendFromCode(controller, sessionId, linesText(lines, say));
      } catch (e) {
        setError(errorMessage(e));
        return;
      } finally {
        setSending(false);
      }
      if (open === "ask") to.onAsked();
    }
    letLinesGo(workspaceId, picked!.n);
    setText("");
    close();
  }

  const can = on && has;
  useShortcut("edit-lines", () => show("edit"), can);
  useShortcut("ask-lines", () => show("ask"), can);
  useShortcut("note-lines", () => show("note"), can);

  const onPick = useCallback((p: Picked) => setPicked(p), []);
  const onDrawn = useCallback(() => {
    if (!wanted.current) return;
    wanted.current = false;
    area.current?.focus();
  }, []);
  if (!code) return { drive: null, lines: null, ui: null };

  const name = lines ? linesName(lines) : "";
  const asked = open && ASKS[open];
  const ui = (
    <>
      {createPortal(
        <div
          role="toolbar"
          aria-label={name.replace(/^l/, "L")}
          className="bg-popover shadow-pop rounded-control animate-fade-in my-1 flex items-center gap-0.5 border p-0.5 font-sans"
          // The selection stays while its bar is pressed.
          onMouseDown={(e) => e.preventDefault()}
        >
          {KINDS.map((kind) => {
            const { label, icon, keys } = ASKS[kind];
            const button = (
              <Button key={kind} size="xs" variant="ghost" aria-disabled={!!why || undefined} className="aria-disabled:opacity-50" onClick={() => show(kind)}>
                {icon} {label} <Kbd keys={shortcut(keys).combo} />
              </Button>
            );
            return why ? (
              <Tooltip key={kind} content={why}>
                {button}
              </Tooltip>
            ) : (
              button
            );
          })}
          <Tooltip content="Copy reference">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Copy reference"
              onClick={() => lines && void navigator.clipboard?.writeText(reference(lines)).catch(() => {})}
            >
              <Copy />
            </Button>
          </Tooltip>
        </div>,
        bar,
      )}
      {createPortal(
        asked && lines && (
          <div
            role="group"
            aria-label={`${asked.label} about ${name}`}
            {...{ [LINE_BOX]: "" }}
            className="bg-popover shadow-pop rounded-card sticky left-[calc(var(--numbers)+0.5rem)] ml-2 flex w-[min(36rem,calc(100cqw-var(--numbers)-var(--overview,0px)-1.5rem))] flex-col gap-2 border p-2 font-sans whitespace-normal"
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.defaultPrevented) return;
              e.preventDefault();
              close();
            }}
          >
            <div className="flex items-center gap-2">
              <SegmentedControl
                label="What to do"
                size="sm"
                value={open}
                onChange={(kind) => setOpen(kind)}
                options={KINDS.map((k) => ({ value: k, label: ASKS[k].label }))}
              />
              <span className="text-muted-foreground min-w-0 flex-1 truncate text-right font-mono text-xs" title={reference(lines)}>
                {reference(lines)}
              </span>
              <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={close}>
                <X />
              </Button>
            </div>
            <textarea
              ref={area}
              rows={2}
              value={text}
              aria-label={asked.placeholder}
              placeholder={asked.placeholder}
              className="bg-background placeholder:text-muted-foreground focus-visible:ring-ring/50 rounded-control max-h-40 w-full resize-none border px-2 py-1.5 text-ui outline-none focus-visible:ring-2"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void go();
              }}
            />
            {error && (
              <p className="text-destructive text-xs" role="alert">
                {error}
              </p>
            )}
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground min-w-0 flex-1 text-xs">{why ?? asked.hint}</span>
              <Button size="xs" variant="brand" aria-disabled={!!why || sending || undefined} onClick={() => void go()}>
                {sending && <Loader2 className="animate-spin" />} {open === "edit" && save ? "Save and edit" : asked.go} <Kbd keys="Enter" />
              </Button>
            </div>
          </div>
        ),
        box,
      )}
    </>
  );
  return { drive: { bar, box, wanted, open: !!open, onPick, onDrawn }, lines: selection, ui };
}
