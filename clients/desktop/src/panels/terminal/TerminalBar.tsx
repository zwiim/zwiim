import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { TerminalMeta } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** How a terminal stands: its shell or program runs, it ended with 0 or no code, or with another code. */
export type TerminalStatus = "running" | "ended" | "failed";

export function terminalStatus(t: TerminalMeta): TerminalStatus {
  if (t.alive) return "running";
  return typeof t.exitCode === "number" && t.exitCode !== 0 ? "failed" : "ended";
}

const DOT: Record<TerminalStatus, string> = {
  running: "bg-done",
  failed: "bg-destructive",
  ended: "bg-faint",
};

/** What a terminal's tab is called, by screen readers too: its name, then how it ended. */
export function terminalLabel(t: TerminalMeta, name: string): string {
  if (t.alive) return name;
  return typeof t.exitCode === "number" ? `${name}, exit ${t.exitCode}` : `${name}, ended`;
}

function statusTitle(t: TerminalMeta): string {
  if (t.alive) return "Running";
  return typeof t.exitCode === "number" ? `Exited with code ${t.exitCode}` : "Ended";
}

function Dot({ t, small }: { t: TerminalMeta; small?: boolean }) {
  return <span aria-hidden className={cn("shrink-0 rounded-full", small ? "size-1.5" : "size-2", DOT[terminalStatus(t)])} />;
}

/** An ended terminal's code beside its name: red when it failed, muted for 0. */
function ExitCode({ t }: { t: TerminalMeta }) {
  if (t.alive || typeof t.exitCode !== "number") return null;
  return (
    <span aria-hidden className={cn("text-xs tabular-nums", t.exitCode ? "text-destructive font-medium" : "text-muted-foreground")}>
      exit {t.exitCode}
    </span>
  );
}

export interface BarTerminal {
  meta: TerminalMeta;
  name: string;
}

/** The folded dock's line: each terminal's dot, name and how it ended; a click opens it. */
export function TerminalSummary({
  terminals,
  port,
  onPick,
}: {
  terminals: BarTerminal[];
  /** The Run terminal's server port, while it runs. */
  port: { terminalId: string; port: string } | null;
  onPick(id: string): void;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden" data-testid="terminal-summary">
      <span className="text-foreground text-xs font-medium">Terminal</span>
      {terminals.map(({ meta, name }) => (
        <button
          key={meta.terminal_id}
          type="button"
          className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-control flex h-6 shrink-0 items-center gap-1.5 px-2 text-xs transition-colors duration-120"
          aria-label={`Show ${terminalLabel(meta, name)}`}
          title={statusTitle(meta)}
          onClick={() => onPick(meta.terminal_id)}
        >
          <Dot t={meta} small />
          {name}
          {port?.terminalId === meta.terminal_id && meta.alive && (
            <span className="text-done font-mono text-xs">:{port.port}</span>
          )}
          {terminalStatus(meta) === "failed" && <ExitCode t={meta} />}
        </button>
      ))}
    </div>
  );
}

/** The open dock's tabs: a dot and the exit code on each, stop or close, rename in place. */
export function TerminalTabs({
  terminals,
  active,
  online,
  confirming,
  renaming,
  onPick,
  onStop,
  onClose,
  onConfirm,
  onCancelStop,
  onRename,
  onRenamed,
  children,
}: {
  terminals: BarTerminal[];
  active: string | null;
  online: boolean;
  /** The terminal whose Stop waits for a yes. */
  confirming: string | null;
  /** The terminal being renamed. */
  renaming: string | null;
  onPick(id: string): void;
  /** Stop asks first (`onConfirm` then stops it). */
  onStop(id: string): void;
  onClose(id: string): void;
  onConfirm(id: string): void;
  onCancelStop(): void;
  /** Start renaming; absent where terminals cannot be renamed. */
  onRename?(id: string): void;
  /** The new name, or null to keep the old one. */
  onRenamed(id: string, title: string | null): void;
  /** After the tabs: the + button. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex h-9 min-w-0 flex-1 items-center gap-0.5 overflow-x-auto" role="tablist" aria-label="Open terminals">
      {terminals.map(({ meta, name }) => {
        const id = meta.terminal_id;
        if (confirming === id) {
          return <StopConfirm key={id} name={name} online={online} onStop={() => onConfirm(id)} onCancel={onCancelStop} />;
        }
        const selected = active === id;
        return (
          <div
            key={id}
            className={cn(
              "group rounded-control flex h-7 shrink-0 items-center gap-1.5 px-2 text-xs transition-colors duration-120",
              selected ? "bg-accent text-foreground font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {renaming === id ? (
              <>
                <Dot t={meta} />
                <RenameInput name={name} onDone={(title) => onRenamed(id, title)} />
              </>
            ) : (
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={terminalLabel(meta, name)}
                title={statusTitle(meta)}
                data-terminal-tab={id}
                className="flex items-center gap-1.5 outline-none focus-visible:underline"
                onClick={() => onPick(id)}
                onDoubleClick={() => meta.alive && onRename?.(id)}
              >
                <Dot t={meta} />
                {name}
                <ExitCode t={meta} />
              </button>
            )}
            {meta.alive ? (
              <button
                type="button"
                className="hover:bg-accent rounded-chip text-muted-foreground hover:text-foreground flex size-4 items-center justify-center opacity-0 transition-[opacity,background-color] duration-120 group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-50 data-[on=true]:opacity-100"
                data-on={selected}
                title="Stop"
                aria-label={`Stop ${name}`}
                disabled={!online}
                onClick={() => onStop(id)}
              >
                <X className="size-3" />
              </button>
            ) : (
              <button
                type="button"
                className="hover:bg-accent rounded-chip text-muted-foreground hover:text-foreground flex size-4 items-center justify-center opacity-0 transition-[opacity,background-color] duration-120 group-hover:opacity-100 focus-visible:opacity-100 data-[on=true]:opacity-100"
                data-on={selected}
                title="Close"
                aria-label={`Close ${name}`}
                onClick={() => onClose(id)}
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        );
      })}
      {children}
    </div>
  );
}

/** "Stop zsh?" in the tab's place; focus starts on the safe choice. */
function StopConfirm({ name, online, onStop, onCancel }: { name: string; online: boolean; onStop(): void; onCancel(): void }) {
  return (
    <span
      role="group"
      aria-label={`Stop ${name}?`}
      className="bg-destructive/10 rounded-control flex h-7 shrink-0 items-center gap-1.5 pr-0.5 pl-2 text-xs"
      data-testid="confirm-kill"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onCancel();
      }}
    >
      Stop {name}?
      <Button size="xs" variant="destructive" disabled={!online} onClick={onStop}>
        Stop
      </Button>
      <Button size="xs" variant="ghost" autoFocus onClick={onCancel}>
        Cancel
      </Button>
    </span>
  );
}

/** A tab's name as a field: Enter keeps the new one, Esc or leaving keeps the old. */
function RenameInput({ name, onDone }: { name: string; onDone(title: string | null): void }) {
  const [value, setValue] = useState(name);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (title: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(title);
  };
  return (
    <input
      ref={field}
      aria-label="Terminal name"
      value={value}
      maxLength={64}
      className="bg-background ring-brand rounded-chip text-foreground h-5 w-24 px-1 text-xs font-medium ring-1 outline-none"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const next = value.trim();
          finish(next && next !== name ? next : null);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
    />
  );
}
