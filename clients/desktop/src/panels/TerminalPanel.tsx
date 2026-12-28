import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronUp, CircleAlert, MessageSquare, Play, Plus, Square, SquareTerminal } from "lucide-react";
import {
  hasCapability,
  SCRIPT_TERMINAL_TITLES,
  ZwiimClientError,
  type RepositoryScript,
  type TerminalMeta,
} from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Tooltip } from "@/components/ui/tooltip";
import { openLink } from "@/lib/bridge";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import {
  fonts,
  rememberFonts,
  rememberTerminalDark,
  terminalDark,
  TERMINAL_SIZE_MAX,
  TERMINAL_SIZE_MIN,
} from "@/lib/prefs";
import { hint } from "@/lib/shortcuts";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { useOpenSettings } from "@/settings/open";
import { TerminalActionsContext } from "./terminal/actions";
import { DevServerStrip, hostOf, useDevServer } from "./terminal/DevServer";
import { fixBlock, plainText } from "./terminal/excerpt";
import { keepTerminalOutput, keptOutput } from "./terminal/output-cache";
import { TerminalSummary, TerminalTabs, terminalStatus, type BarTerminal } from "./terminal/TerminalBar";
import { TerminalMenu, type TerminalMenuActions } from "./terminal/TerminalMenu";
import { TerminalView, type TerminalApi } from "./terminal/TerminalView";

export { InputQueue, scrollbackLines, TerminalView } from "./terminal/TerminalView";

/** Where a worktree's terminals show. */
export type TerminalPlace = "dock" | "tab";

/** The terminal each worktree showed last, so the dock and its center tab open on the same one. */
const lastShown = new Map<string, string>();

const isScript = (t: TerminalMeta) =>
  t.title === SCRIPT_TERMINAL_TITLES.setup || t.title === SCRIPT_TERMINAL_TITLES.run;

const scriptOf = (t: TerminalMeta): RepositoryScript | null =>
  t.title === SCRIPT_TERMINAL_TITLES.setup ? "setup" : t.title === SCRIPT_TERMINAL_TITLES.run ? "run" : null;

/**
 * A worktree's terminals (spec §7.5): docked under the right panel, folded to
 * a 36px bar with each terminal's status, or open with tabs; or as a center tab.
 */
export function TerminalPanel({
  workspaceId,
  hidden,
  remote = false,
  onStarted,
  bar = false,
  onFold,
  place = "dock",
  flush = false,
  onPlace,
}: {
  workspaceId: string;
  /** Terminals shown elsewhere (a slash command over the composer). */
  hidden?: ReadonlySet<string>;
  /** The host is on another computer: the servers it runs are not on this one. */
  remote?: boolean;
  /** A terminal was started for the user to watch (e.g. so a folded dock opens). */
  onStarted?: () => void;
  /** Docked and folded to its bar, or with no terminal to show. */
  bar?: boolean;
  /** Fold or unfold the dock; absent where it does not fold. */
  onFold?(folded: boolean): void;
  place?: TerminalPlace;
  /** Docked, its terminal reaches the edges, with no box of its own. */
  flush?: boolean;
  /** Move the terminals to the other place. */
  onPlace?(place: TerminalPlace): void;
}) {
  const controller = useController();
  const online = useOnline();
  const terminals = useHost((s) => s.terminals);
  const actions = useContext(TerminalActionsContext);
  const [active, setActiveId] = useState<string | null>(() => lastShown.get(workspaceId) ?? null);
  // Only a terminal the user opened or picked takes focus, not one restored
  // on launch while they may be typing a message.
  const [focusId, setFocusId] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const api = useRef<TerminalApi | null>(null);
  // Repository scripts run in a worktree, by a Host that can.
  const scripts = useHost(
    (s) =>
      hasCapability(s.connection.compat, "workspace.run_script") &&
      (s.workspaces ?? []).some((w) => w.workspace_id === workspaceId && w.kind === "worktree"),
  );
  const previews = useHost((s) => scripts && hasCapability(s.connection.compat, "workspace.previews"));
  const renames = useHost((s) => hasCapability(s.connection.compat, "terminal.rename"));
  const [starting, setStarting] = useState<RepositoryScript | null>(null);
  const [unset, setUnset] = useState<RepositoryScript | null>(null);
  const openSettings = useOpenSettings();
  const dark = usePref(terminalDark);
  const textSize = usePref(() => fonts().terminalSize);
  // Hand-offs go to the chat on screen or the worktree's newest: there must be one.
  const hasChat = useHost((s) => (s.sessionsByWorkspace[workspaceId]?.length ?? 0) > 0);
  // Only this workspace's terminals; others belong to their own workspaces.
  const list = useMemo(
    () => Object.values(terminals).filter((t) => t.workspace_id === workspaceId && !hidden?.has(t.terminal_id)),
    [terminals, workspaceId, hidden],
  );
  const named: BarTerminal[] = list.map((meta, i) => ({ meta, name: meta.title || `Terminal ${i + 1}` }));
  const nameOf = (id: string) => named.find((t) => t.meta.terminal_id === id)?.name ?? "Terminal";

  function setActive(id: string | null) {
    if (id) lastShown.set(workspaceId, id);
    setActiveId(id);
  }

  useEffect(() => {
    if (!active || !list.some((t) => t.terminal_id === active)) setActive(list[0]?.terminal_id ?? null);
    if (confirmStop && !list.some((t) => t.terminal_id === confirmStop && t.alive)) setConfirmStop(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, confirmStop, list]);

  // Every terminal here streams while it is shown, so each one's end (and its code, and its output) is
  // known while another tab shows.
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  useEffect(() => {
    keepTerminalOutput(controller);
    for (const t of list) if (t.alive && !t.attached) controller.attachTerminal(t.terminal_id);
  }, [list, controller]);
  // Leaving the worktree (or this place) stops their streams; coming back attaches them again.
  // An ended one stays listed, with its code and the tail of its output.
  useEffect(
    () => () => {
      for (const t of Object.values(controller.store.getState().terminals)) {
        if (t.workspace_id === workspaceId && t.alive && t.attached && !hiddenRef.current?.has(t.terminal_id)) {
          controller.detachTerminal(t.terminal_id);
        }
      }
    },
    [controller, workspaceId],
  );

  useEffect(() => setUnset(null), [workspaceId]);

  const running = list.find((t) => t.alive && t.title === SCRIPT_TERMINAL_TITLES.run);
  const current = list.find((t) => t.terminal_id === active) ?? null;
  const folded = place === "dock" && bar;
  // The Run terminal's server, from the Host, while it runs.
  const devUrl = useDevServer(workspaceId, previews && running ? running.terminal_id : null);
  const devPort = devUrl && running ? { terminalId: running.terminal_id, port: hostOf(devUrl).split(":").pop() ?? "" } : null;

  /** Focus a terminal's tab again once what stood in for it (a confirm, a name field) is gone. */
  const refocus = (id: string) =>
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-terminal-tab="${id}"]`)?.focus());

  async function spawn() {
    setError(null);
    try {
      const id = await controller.spawnTerminal(workspaceId);
      setActive(id);
      setFocusId(id);
      onStarted?.();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function runScript(script: RepositoryScript) {
    setError(null);
    setUnset(null);
    setStarting(script);
    try {
      const id = await controller.runScript(workspaceId, script);
      // Shown, not focused: a script is watched, not typed in.
      setActive(id);
      onStarted?.();
    } catch (e) {
      if (e instanceof ZwiimClientError && e.code === "script_not_set") setUnset(script);
      else setError(errorMessage(e));
    } finally {
      setStarting(null);
    }
  }

  async function kill(id: string) {
    setConfirmStop(null);
    setError(null);
    try {
      await controller.client.request("terminal.kill", { terminal_id: id });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function rename(id: string, title: string | null) {
    setRenaming(null);
    refocus(id);
    if (!title) return;
    setError(null);
    try {
      const done = await controller.client.request("terminal.rename", { terminal_id: id, title });
      controller.store.dispatch({ type: "terminal", terminal_id: id, patch: { title: done.title } });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function pick(id: string) {
    setActive(id);
    setFocusId(id);
    if (folded) onFold?.(false);
  }

  /** A web address opens in the Zwiim browser where it can, else (on the Host's computer) the default one. */
  function openUrl(url: string) {
    if (actions) actions.openUrl(url);
    else if (!remote) void openLink(url).catch(() => {});
  }

  /** A failed terminal's last lines go to the chat, asking for a fix; the person sees them there before sending. */
  function askToFix(t: TerminalMeta) {
    // From what the window kept, not the screen: Clear (⌘K) empties the screen, not the output.
    const kept = plainText(keptOutput(controller, t.terminal_id));
    const printed = kept.replace(/\[process exited\]\s*$/, "").trim();
    const output = printed ? kept : (api.current?.text() ?? "");
    actions?.addToChat?.(workspaceId, fixBlock(nameOf(t.terminal_id), t.exitCode ?? 1, output));
  }

  const menu: TerminalMenuActions = {
    find: current ? () => api.current?.find() : undefined,
    clear: current ? () => api.current?.clear() : undefined,
    copyAll: current ? () => void navigator.clipboard?.writeText(api.current?.text() ?? "").catch(() => {}) : undefined,
    rename:
      renames && current?.alive && !isScript(current) ? () => setRenaming(current.terminal_id) : undefined,
    runSetup: scripts ? () => void runScript("setup") : undefined,
    previews: previews
      ? {
          workspaceId,
          open: openUrl,
          settings: openSettings && (() => openSettings({ tab: "repository", settingId: "preview-urls" })),
        }
      : undefined,
    place: onPlace
      ? place === "dock"
        ? { label: "Open as a tab", run: () => onPlace("tab") }
        : { label: "Back to the panel", run: () => onPlace("dock") }
      : undefined,
    dark: { on: dark, toggle: () => rememberTerminalDark(!dark) },
    textSize: {
      size: textSize,
      min: TERMINAL_SIZE_MIN,
      max: TERMINAL_SIZE_MAX,
      set: (terminalSize) => rememberFonts({ terminalSize }),
    },
    stop: current?.alive ? () => setConfirmStop(current.terminal_id) : undefined,
  };
  const newButton =
    folded && list.length === 0 ? (
      <Button size="xs" variant="ghost" data-new-terminal onClick={spawn} disabled={!online}>
        <Plus />
        New terminal
      </Button>
    ) : (
      <Tooltip content="New terminal">
        <Button size="icon-sm" variant="ghost" aria-label="New terminal" data-new-terminal onClick={spawn} disabled={!online}>
          <Plus />
        </Button>
      </Tooltip>
    );

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col">
      <div role="toolbar" aria-label="Terminals" className="flex h-9 shrink-0 items-center gap-0.5 px-1">
        {place === "dock" && onFold && list.length > 0 && (
          <Tooltip content={`${folded ? "Show" : "Hide"} terminal (${hint("toggle-terminal")})`}>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={folded ? "Show terminal" : "Hide terminal"}
              aria-expanded={!folded}
              onClick={() => onFold(!folded)}
            >
              <ChevronUp className={cn("transition-transform duration-200", !folded && "rotate-180")} />
            </Button>
          </Tooltip>
        )}
        {folded ? (
          list.length > 0 ? (
            <TerminalSummary terminals={named} port={devPort} onPick={pick} />
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2 pl-1">
              <span className="text-foreground text-xs font-medium">Terminal</span>
              {newButton}
            </div>
          )
        ) : (
          <TerminalTabs
            terminals={named}
            active={active}
            online={online}
            confirming={confirmStop}
            renaming={renaming}
            onPick={pick}
            onStop={setConfirmStop}
            onClose={(id) => controller.detachTerminal(id)}
            onConfirm={(id) => void kill(id)}
            onCancelStop={() => {
              const id = confirmStop;
              setConfirmStop(null);
              if (id) refocus(id);
            }}
            onRename={renames ? (id) => !isScript(list.find((t) => t.terminal_id === id)!) && setRenaming(id) : undefined}
            onRenamed={(id, title) => void rename(id, title)}
          >
            {newButton}
          </TerminalTabs>
        )}
        {error && (
          <span className="text-destructive max-w-48 shrink truncate px-1 text-xs" role="alert" title={error}>
            {error}
          </span>
        )}
        {scripts &&
          (running ? (
            <Tooltip content="Stop the run script">
              <Button
                size="icon-sm"
                variant="ghost"
                className="text-destructive"
                aria-label="Stop"
                disabled={!online}
                onClick={() => void kill(running.terminal_id)}
              >
                <Square className="size-3 fill-current" />
              </Button>
            </Tooltip>
          ) : (
            <Tooltip content="Run the repository's run script">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Run"
                disabled={!online || starting !== null}
                onClick={() => void runScript("run")}
              >
                <Play className="size-3 fill-current" />
              </Button>
            </Tooltip>
          ))}
        <TerminalMenu actions={menu} side={folded ? "top" : "bottom"} onError={setError} />
      </div>
      {unset && (
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs" role="status">
          <span className="flex-1">This repository has no {unset} script yet.</span>
          {openSettings && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setUnset(null);
                openSettings({ tab: "repository", settingId: `script-${unset}` });
              }}
            >
              Add one in Settings
            </Button>
          )}
          <Button size="xs" variant="ghost" onClick={() => setUnset(null)}>
            Dismiss
          </Button>
        </div>
      )}
      {current ? (
        <div
          className={cn(
            "bg-terminal relative flex min-h-0 flex-1 flex-col overflow-hidden",
            place === "dock" && !flush ? "rounded-card mx-2 mb-2 border" : "border-t",
            dark && "terminal-dark",
          )}
        >
          {!online && (
            <div className="bg-muted text-muted-foreground flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs" role="status">
              <span className="bg-faint size-1.5 rounded-full" aria-hidden />
              Offline · terminals keep running on the Host
            </div>
          )}
          {devUrl && running && current.terminal_id === running.terminal_id && (
            <DevServerStrip url={devUrl} onOpen={openUrl} />
          )}
          <div className="min-h-0 flex-1 p-1">
            <TerminalView
              key={current.terminal_id}
              controller={controller}
              terminalId={current.terminal_id}
              alive={current.alive}
              autoFocus={focusId === current.terminal_id}
              onError={setError}
              onApi={(a) => (api.current = a)}
              workspaceId={workspaceId}
              name={nameOf(current.terminal_id)}
            />
          </div>
          {!current.alive && (
            <ExitBar
              t={current}
              onAskToFix={actions?.addToChat ? () => askToFix(current) : undefined}
              hasChat={hasChat}
              onRunAgain={scriptOf(current) && scripts ? () => void runScript(scriptOf(current)!) : undefined}
              disabled={!online || starting !== null}
            />
          )}
        </div>
      ) : (
        !folded && (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <EmptyState
              icon={<SquareTerminal />}
              title="No terminals"
              body="No terminals in this worktree yet."
              actions={
                <>
                  <Button size="sm" variant="secondary" onClick={spawn} disabled={!online}>
                    New terminal
                  </Button>
                  {scripts && (
                    <Button size="sm" variant="outline" onClick={() => void runScript("run")} disabled={!online || starting !== null}>
                      Run the run script
                    </Button>
                  )}
                </>
              }
            />
          </div>
        )
      )}
    </div>
  );
}

/** Under an ended terminal: how it ended, and Run again for a script. */
function ExitBar({
  t,
  onRunAgain,
  onAskToFix,
  hasChat,
  disabled,
}: {
  t: TerminalMeta;
  onRunAgain?: () => void;
  /** Hand its last lines to the chat, asking for a fix; offered when it failed. */
  onAskToFix?: () => void;
  hasChat: boolean;
  disabled: boolean;
}) {
  const failed = terminalStatus(t) === "failed";
  return (
    <div
      className={cn("flex h-9 shrink-0 items-center gap-2 border-t pr-2 pl-3 text-xs", failed ? "bg-destructive/5" : "text-muted-foreground")}
      role="status"
      data-testid="terminal-exit"
    >
      {failed ? (
        <>
          <CircleAlert className="text-destructive size-3.5" aria-hidden />
          <span className="text-foreground">Exit {t.exitCode}</span>
        </>
      ) : (
        <>
          <Check className="size-3.5" aria-hidden />
          <span>{t.exitCode === 0 ? "Done" : "Ended"}</span>
        </>
      )}
      <span className="flex-1" />
      {failed && onAskToFix && (
        <Tooltip content={hasChat ? "Adds its last lines to the chat, for you to send" : "Start a chat in this worktree first"}>
          {/* aria-disabled, not disabled: it stays focusable, so the reason reaches the keyboard too. */}
          <Button
            size="xs"
            variant="ghost"
            aria-disabled={!hasChat || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={() => hasChat && onAskToFix()}
          >
            <MessageSquare />
            Ask agent to fix
          </Button>
        </Tooltip>
      )}
      {onRunAgain && (
        <Button size="xs" variant="outline" disabled={disabled} onClick={onRunAgain}>
          Run again
        </Button>
      )}
    </div>
  );
}

/** The dock while its terminals show as a center tab: a bar with the way back. */
export function TerminalElsewhere({ onBack }: { onBack(): void }) {
  return (
    <div className="text-muted-foreground flex h-9 items-center gap-2 pr-1 pl-3 text-xs" role="status">
      <SquareTerminal className="size-3.5" aria-hidden />
      <span className="min-w-0 flex-1 truncate">The terminal is open as a tab.</span>
      <Button size="xs" variant="ghost" onClick={onBack}>
        Bring it back here
      </Button>
    </div>
  );
}
