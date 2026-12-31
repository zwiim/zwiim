// The ⌘K palette (spec 5.5, mockup v24): one box over actions, chats,
// worktrees, files and settings rows, each with its shortcut. ⌘P is the same
// box on Files. Filter chips under the box (Tab and ⇧Tab), two steps that open
// in place (Agent and model, Switch worktree; ⌫ and Esc go back), and when
// nothing matches, the text goes to the agent or to a new session. It opens at
// once; only the close fades.

import { EDITOR_THEME, NO_WORKSPACE, UNTITLED_CHAT, UNTITLED_SESSION } from "@/constants";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Box,
  Check,
  ChevronRight,
  FileDiff,
  FileText,
  GitBranch,
  Keyboard,
  MessageSquare,
  Palette,
  PanelLeft,
  Plus,
  Search,
  Settings2,
  Sparkles,
  SquareTerminal,
  X,
} from "lucide-react";
import { hasCapability, type FoundFiles, type OptionsRequest, type WorkspaceInfo } from "@zwiim/sdk";
import { Dialog } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { editorThemeChoices } from "@/lib/editor-themes";
import { editorTheme, filesHidden, filesIgnored, rememberAgentChoices, rememberEditorTheme, tryEditorTheme } from "@/lib/prefs";
import { needingYou, nextNeedingYou } from "@/lib/jump";
import { sessionState, STATE_DOT, summaryState } from "@/lib/session-state";
import { useMoveBlocked } from "@/lib/move-chat";
import { commandEnabled, matchesCommand, runCommand, shortcut, type ShortcutId } from "@/lib/shortcuts";
import { isDark } from "@/lib/theme";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { useChangedFiles, useFindFiles } from "@/panels/files/queries";
import { changeLetters } from "@/panels/files/tree";
import { useSettingsContext } from "@/panels/Settings";
import type { SettingsContext } from "@/settings/registry";
import type { SettingsTarget } from "@/settings/open";
import { searchSettings } from "@/settings/search";
import {
  actionRows,
  chatRows,
  fileRows,
  groupsFor,
  modelGroups,
  SCOPE_LIMIT,
  SCOPES,
  settingRows,
  themeRows,
  worktreeRows,
  type ChatSource,
  type Drill,
  type Group,
  type Row,
  type RowIcon,
  lineRow,
  type Scope,
  type WorktreeSource,
} from "./providers";

const ICONS: Record<RowIcon, typeof ChevronRight> = {
  action: ChevronRight,
  chat: MessageSquare,
  file: FileText,
  worktree: GitBranch,
  setting: Settings2,
  new: Plus,
  ask: Sparkles,
  need: AlertCircle,
  diff: FileDiff,
  model: Box,
  keys: Keyboard,
  panel: PanelLeft,
  terminal: SquareTerminal,
  theme: Palette,
};

const DRILL_LABEL: Record<Drill, string> = { model: "Agent and model", worktree: "Switch worktree", theme: EDITOR_THEME };
/** How long a theme is highlighted before the Editor shows it: arrows held down go past the rest. */
const TRY_MS = 80;

/** What the palette was opened at; a new `n` opens it there again (⌘P while it shows All). */
export interface PaletteRequest {
  scope: Scope;
  /** What is typed already. */
  query?: string;
  n: number;
}

export function CommandPalette({
  request,
  workspace,
  sessionId,
  shownChat,
  askChat,
  settings,
  onClose,
  onOpenChat,
  onOpenWorktree,
  onMoveChat,
  onOpenFile,
  onGoToLine,
  onAddFile,
  onOpenSetting,
  onOpenReview,
  onAsk,
  onNewSession,
}: {
  request: PaletteRequest;
  /** The worktree shown, where files are found and new sessions start; null when none can be. */
  workspace: WorkspaceInfo | null;
  /** The chat the worktree shows (behind a file tab too). */
  sessionId: string | null;
  /** The chat on screen, where ⌘J goes on from; null while a file or the terminals show. */
  shownChat: string | null;
  /** The chat "Ask" sends to (the one on screen, else the worktree's newest); null when there is none. */
  askChat: string | null;
  settings: Pick<SettingsContext, "bridge" | "remote" | "account" | "link" | "updateHint" | "workspaceId">;
  onClose(): void;
  /** Move chat `sessionId` (one with no workspace) to a worktree. */
  onMoveChat(sessionId: string): void;
  /** `workspaceId` is null for a chat with no workspace. */
  onOpenChat(workspaceId: string | null, sessionId: string): void;
  onOpenWorktree(workspaceId: string): void;
  onOpenFile(path: string): void;
  /** Goes to a line of the open file; absent while there is none. */
  onGoToLine?(line: number): void;
  /** Hands a file to the worktree's chat; absent while there is none. */
  onAddFile?(path: string): void;
  onOpenSetting(target: SettingsTarget): void;
  /** Shows the worktree's changes in the panel, open (never toggling it shut as ⌘⇧R would). */
  onOpenReview?(): void;
  onAsk(text: string): Promise<void>;
  onNewSession?(text: string): void;
}) {
  const controller = useController();
  const [scope, setScope] = useState<Scope>(request.scope);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [query, setQuery] = useState(request.query ?? "");
  const [active, setActive] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const listId = `${id}-list`;
  // Where focus goes back to once the palette closes.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));

  // ⌘P (or ⌘K) again while open: the palette starts over at that scope.
  const shownRequest = useRef(request.n);
  useEffect(() => {
    if (shownRequest.current === request.n) return;
    shownRequest.current = request.n;
    setScope(request.scope);
    setDrill(null);
    setQuery(request.query ?? "");
    setActive(0);
    input.current?.focus();
  }, [request]);

  // What the store already knows.
  const workspaces = useHost((s) => s.workspaces);
  const byWorkspace = useHost((s) => s.sessionsByWorkspace);
  const freeChats = useHost((s) => s.freeSessions);
  const views = useHost((s) => s.sessions);
  const agents = useHost((s) => s.agents);
  const publishable = useHost((s) => hasCapability(s.connection.compat, "workspace.publish"));
  const canFind = useHost((s) => hasCapability(s.connection.compat, "files.find"));
  const view = useHost((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const summary = sessionId
    ? (workspace ? byWorkspace[workspace.workspace_id] : freeChats)?.find((x) => x.session_id === sessionId)
    : undefined;
  /** A listed session by id, wherever it is. */
  const sessionById = (id: string) =>
    [...Object.values(byWorkspace).flat(), ...freeChats].find((x) => x?.session_id === id);
  const agentName = (agent: string | null | undefined) => agents?.find((a) => a.agent === agent)?.name ?? agent ?? "the agent";
  const nameOf = (w: WorkspaceInfo | undefined) => (w ? (w.alias ?? w.name) : "");
  const where = workspace ? nameOf(workspace) : "";

  const chats = useMemo<ChatSource[]>(() => {
    const shown = workspace?.workspace_id;
    // The worktree shown counts its tabs as the center does: oldest first, ⌘9 the last.
    const tabs = shown ? [...(byWorkspace[shown] ?? [])].reverse() : [];
    const chatsOf = freeChats.map(
      (s): ChatSource => ({
        workspaceId: null,
        sessionId: s.session_id,
        title: s.title || UNTITLED_CHAT,
        where: NO_WORKSPACE,
        updatedAt: s.updated_at,
        state: summaryState(s, views[s.session_id]),
      }),
    );
    const inWorkspaces = (workspaces ?? []).flatMap((w) =>
      (byWorkspace[w.workspace_id] ?? []).map((s): ChatSource => {
        const at = w.workspace_id === shown ? tabs.findIndex((t) => t.session_id === s.session_id) : -1;
        const tab = at < 0 ? null : at === tabs.length - 1 && at >= 8 ? 9 : at < 8 ? at + 1 : null;
        return {
          workspaceId: w.workspace_id,
          sessionId: s.session_id,
          title: s.title || UNTITLED_SESSION,
          where: nameOf(w),
          updatedAt: s.updated_at,
          state: sessionState(s, views[s.session_id]),
          combo: tab ? shortcut(`tab-${tab}` as ShortcutId).combo : undefined,
        };
      }),
    );
    return [...inWorkspaces, ...chatsOf];
  }, [workspaces, byWorkspace, freeChats, views, workspace?.workspace_id]);

  const worktrees = useMemo<WorktreeSource[]>(() => {
    const byId = new Map((workspaces ?? []).map((w) => [w.workspace_id, w]));
    return (workspaces ?? [])
      .filter((w) => !w.removed && !(publishable && w.parent_workspace_id === null))
      .map((w) => {
        const n = byWorkspace[w.workspace_id]?.length ?? 0;
        const root = w.parent_workspace_id ? nameOf(byId.get(w.parent_workspace_id)) : "";
        return {
          workspaceId: w.workspace_id,
          name: nameOf(w),
          detail: [root || (w.parent_workspace_id === null ? "Main checkout" : ""), w.branch, `${n} ${n === 1 ? "chat" : "chats"}`]
            .filter(Boolean)
            .join(" · "),
          current: w.workspace_id === workspace?.workspace_id,
        };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaces, byWorkspace, publishable, workspace?.workspace_id]);

  // Files from the Host, bounded and cancelled by a newer query; only where a file can be found.
  const ignored = usePref(filesIgnored);
  const hidden = usePref(filesHidden);
  const line = onGoToLine && !drill && (scope === "all" || scope === "file") ? lineRow(query) : null;
  const findsFiles = !!workspace && canFind && !drill && !line && (scope === "all" || scope === "file");
  const found = useFindFiles(workspace?.workspace_id ?? "", findsFiles ? query : "", { ignored, hidden }, SCOPE_LIMIT);
  // While the next answer settles, the last one stays: the rows do not blink on each key.
  const lastFiles = useRef<FoundFiles | null>(null);
  if (found.state === "done") lastFiles.current = found.value;
  else if (found.state !== "loading") lastFiles.current = null;
  const files = found.state === "done" ? found.value : found.state === "loading" ? lastFiles.current : null;
  const changedFiles = useChangedFiles(workspace?.workspace_id ?? "", !!workspace?.is_git_repo, false);
  const changed = useMemo(() => changeLetters(changedFiles ?? []), [changedFiles]);

  const settingsCtx = useSettingsContext(settings);

  // The open chat's models, for the step in place; a chat that is working, or a new one, uses the composer's picker.
  const options = view?.options ?? null;
  const modelStep =
    options?.model && view?.agentStatus !== "prompting" && view?.agentStatus !== "connecting" && sessionId
      ? {
          agentName: agentName(summary?.agent),
          models: options.model.values,
          model: options.model.current,
          efforts: options.effort?.values ?? [],
          effort: options.effort?.current ?? null,
        }
      : null;
  const modelLine = modelStep
    ? [modelStep.agentName, modelStep.models.find((m) => m.value === modelStep.model)?.label, modelStep.efforts.find((e) => e.value === modelStep.effort)?.label]
        .filter(Boolean)
        .join(" · ")
    : null;

  // The themes for the window as it was opened in, and the one in use then: trying others does not move the check.
  const [dark] = useState(isDark);
  const [themeInUse] = useState(() => editorTheme(dark));
  const themes = useMemo(() => editorThemeChoices(dark), [dark]);

  // While a chat with no workspace is shown, the chats that wait come before the worktrees'.
  // The chat shown with no workspace can move; the row stays, saying why, when it cannot.
  const shownFree = freeChats.find((c) => c.session_id === sessionId);
  const moveBlockedNow = useMoveBlocked(shownFree ? sessionId : null);
  const moveRow = shownFree && sessionId ? { sessionId, blocked: moveBlockedNow } : null;
  const waiting = needingYou(
    byWorkspace,
    workspaces,
    workspace?.workspace_id ?? null,
    freeChats,
    freeChats.some((c) => c.session_id === shownChat),
  );
  const groups: Group[] = (() => {
    if (line) return [{ caption: null, rows: [line] }];
    if (drill === "model") return modelStep ? modelGroups(query, modelStep) : [];
    if (drill === "worktree") return [{ caption: "Worktrees", rows: worktreeRows(query, worktrees) }];
    if (drill === "theme") return [{ caption: dark ? "Dark themes" : "Light themes", rows: themeRows(query, themes, themeInUse) }].filter((g) => g.rows.length > 0);
    const suggested: Row[] = [];
    // The chat ⌘J would open from here, named and opened as itself.
    const first = nextNeedingYou(waiting, shownChat);
    const firstChat = first && chats.find((c) => c.sessionId === first.sessionId);
    if (first && firstChat) {
      const asker = sessionById(first.sessionId)?.agent;
      suggested.push({
        key: "suggest:jump",
        title: `Answer ${agentName(asker)}`,
        subtitle: `${firstChat.title} · waiting for you`,
        icon: "need",
        need: true,
        combo: shortcut("jump").combo,
        run: { kind: "chat", workspaceId: first.workspaceId, sessionId: first.sessionId },
      });
    }
    if (changedFiles && changedFiles.length > 0 && onOpenReview) {
      const n = changedFiles.length;
      suggested.push({
        key: "suggest:review",
        title: `Review ${n} changed ${n === 1 ? "file" : "files"}`,
        subtitle: where,
        icon: "diff",
        combo: shortcut("show-review").combo,
        run: { kind: "review" },
      });
    }
    return groupsFor(
      scope,
      query,
      {
        actions: actionRows(query, commandEnabled, { model: modelLine, worktrees: worktrees.length > 1, theme: themes.find((t) => t.value === themeInUse)?.label ?? themes[0]!.label }, moveRow),
        chats: chatRows(query, chats),
        worktrees: worktreeRows(query, worktrees),
        files: fileRows(files, changed),
        settings: settingRows(searchSettings(query, settingsCtx)),
      },
      {
        suggested: { caption: where ? `Suggested in ${where}` : "Suggested", rows: suggested },
        recent: chatRows("", chats).filter((r) => r.run.kind !== "chat" || r.run.sessionId !== sessionId),
      },
    );
  })();
  const rows = groups.flatMap((g) => g.rows);
  const askAgent = askChat && workspace ? byWorkspace[workspace.workspace_id]?.find((s) => s.session_id === askChat)?.agent : null;
  const typed = query.trim();
  // Nothing matches (and no file answer is still coming): the text goes to the agent or a new session.
  const fallback: Row[] =
    rows.length === 0 && typed && !drill && found.state !== "loading"
      ? [
          ...(askChat
            ? [
                {
                  key: "ask",
                  title: `Ask ${agentName(askAgent)} in ${where}`,
                  subtitle: `“${typed}” goes to ${chats.find((c) => c.sessionId === askChat)?.title ?? "the chat"}`,
                  icon: "ask",
                  combo: "Enter",
                  run: { kind: "ask" },
                } satisfies Row,
              ]
            : []),
          ...(onNewSession
            ? [
                {
                  key: "new",
                  title: "Start a new session with this task",
                  subtitle: `New chat in ${where}`,
                  icon: "new",
                  combo: "Mod+Enter",
                  run: { kind: "new" },
                } satisfies Row,
              ]
            : []),
        ]
      : [];
  const shown = rows.length > 0 ? rows : fallback;
  const at = Math.min(active, Math.max(0, shown.length - 1));
  const activeRow = shown[at] ?? null;
  const optionId = (row: Row) => `${id}-${row.key}`;

  // The highlighted row stays in view.
  useEffect(() => {
    if (!activeRow) return;
    document.getElementById(optionId(activeRow))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRow?.key]);

  // The Editor shows the theme highlighted, and the one in use again once this step is left.
  const highlighted = drill === "theme" && activeRow?.run.kind === "theme" ? activeRow.run.theme : null;
  useEffect(() => {
    const timer = setTimeout(() => tryEditorTheme(highlighted), highlighted ? TRY_MS : 0);
    return () => clearTimeout(timer);
  }, [highlighted]);
  useEffect(() => () => tryEditorTheme(null), []);

  /** Close, give focus back, then do `then` (a command runs where focus was). */
  function finish(then?: () => void) {
    onClose();
    if (opener?.isConnected) opener.focus();
    then?.();
  }

  async function wait(work: Promise<unknown>) {
    setPending(true);
    setError(null);
    try {
      await work;
      finish();
    } catch (e) {
      setError(errorMessage(e));
      setPending(false);
    }
  }

  function changeOptions(req: OptionsRequest) {
    if (!sessionId) return;
    void wait(
      controller.setSessionOptions(sessionId, req).then(() => {
        if (summary?.agent) rememberAgentChoices(summary.agent, { model: req.model, effort: req.effort });
      }),
    );
  }

  function pick(row: Row | null, alt: boolean) {
    if (!row || pending) return;
    const r = row.run;
    // No match: ⌘↵ starts a new session whichever row is highlighted.
    if (r.kind === "ask" || r.kind === "new") {
      if ((alt || r.kind === "new") && onNewSession) return finish(() => onNewSession(typed));
      return void wait(onAsk(typed));
    }
    switch (r.kind) {
      case "command":
        return finish(() => runCommand(r.id));
      case "chat":
        return finish(() => onOpenChat(r.workspaceId, r.sessionId));
      case "worktree":
        return finish(() => onOpenWorktree(r.workspaceId));
      case "file":
        if (alt && onAddFile) return finish(() => onAddFile(r.path));
        return finish(() => onOpenFile(r.path));
      case "line":
        return r.line ? finish(() => onGoToLine?.(r.line)) : undefined;
      case "setting":
        return finish(() => onOpenSetting(r.target));
      case "review":
        return finish(() => onOpenReview?.());
      case "move":
        // Said, not done: it stays open on the row that says why.
        return row.blocked ? undefined : finish(() => onMoveChat(r.sessionId));
      case "options":
        return row.current ? finish() : changeOptions(r.request);
      case "drill":
        setDrill(r.drill);
        setQuery("");
        // The themes start at the one in use, so the Editor stays as it is until another is looked at.
        setActive(r.drill === "theme" ? Math.max(0, themes.findIndex((t) => t.value === themeInUse)) : 0);
        return;
      case "theme":
        return finish(() => rememberEditorTheme(dark, r.theme));
    }
  }

  function back(): boolean {
    if (drill) {
      setDrill(null);
      setQuery("");
      setActive(0);
      return true;
    }
    return false;
  }

  function moveScope(by: 1 | -1) {
    const i = SCOPES.findIndex(([k]) => k === scope);
    setScope(SCOPES[(i + by + SCOPES.length) % SCOPES.length]![0]);
    setActive(0);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    // ⌘/ hands over to the sheet from here, so focus goes back to the opener first and the sheet returns it there.
    if (matchesCommand(e, "shortcut-sheet")) {
      e.preventDefault();
      return finish(() => runCommand("shortcut-sheet"));
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (shown.length) setActive((at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(activeRow, e.metaKey || e.ctrlKey);
    } else if (e.key === "Tab" && !drill) {
      e.preventDefault();
      moveScope(e.shiftKey ? -1 : 1);
    } else if (e.key === "Backspace" && !query && (drill || scope !== "all")) {
      e.preventDefault();
      if (!back()) {
        setScope("all");
        setActive(0);
      }
    } else if (e.key === "Escape" && back()) {
      // A step goes back; the dialog's own Escape (which closes) must not hear it.
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
    }
  }

  const placeholder =
    drill === "model"
      ? "Search models"
      : drill === "worktree"
        ? "Search worktrees"
        : drill === "theme"
          ? "Search themes"
          : scope === "file"
            ? "Open a file by name"
            : "Search or run a command";
  const empty =
    shown.length > 0
      ? null
      : drill
        ? "Nothing here matches."
        : scope === "file" && !workspace
          ? "Open a worktree to find its files."
          : scope === "file" && !typed
            ? "Type a file’s name."
            : scope === "setting" && !typed
              ? "Type to find a setting."
              : found.state === "loading"
                ? "Looking…"
                : found.state === "error" && scope === "file"
                  ? found.error
                  : "Nothing matches.";
  // Said politely after each change, with the filter or step it is in: "Files: 12 results".
  const listName = drill ? DRILL_LABEL[drill] : scope !== "all" ? SCOPES.find(([k]) => k === scope)![1] : null;
  const count =
    shown.length === 0
      ? (empty ?? "")
      : rows.length === 0
        ? `Nothing matches “${typed}”`
        : `${rows.length} ${rows.length === 1 ? "result" : "results"}`;
  const announce = listName && count ? `${listName}: ${count}` : count;

  let index = -1;
  const optionFor = (row: Row) => {
    index++;
    const i = index;
    const Icon = ICONS[row.icon];
    const dot = row.state ? STATE_DOT[row.state] : null;
    return (
      <div
        key={row.key}
        id={optionId(row)}
        role="option"
        aria-selected={i === at}
        aria-disabled={row.blocked ? true : undefined}
        className={cn(
          "text-ui flex min-h-10 cursor-default items-center gap-2.5 rounded-md px-2.5 py-1",
          "[&_mark]:bg-transparent [&_mark]:font-semibold [&_mark]:text-inherit",
          i === at && "bg-muted",
          row.blocked && "opacity-60",
        )}
        onMouseMove={() => i !== at && setActive(i)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => pick(row, e.metaKey || e.ctrlKey)}
      >
        <span
          className={cn(
            "relative grid size-6 shrink-0 place-items-center rounded-md",
            row.need ? "bg-warn/10 text-warn" : row.icon === "ask" ? "bg-brand-soft text-brand" : "bg-sidebar text-muted-foreground ring-border ring-1",
          )}
          aria-hidden
        >
          <Icon className="size-3.5" />
          {dot && <span className={cn("ring-popover absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2", dot)} />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{row.titleNode ?? <Marked text={row.title} marks={row.marks} />}</span>
          {row.subtitle && <span className="text-muted-foreground truncate text-xs">{row.subtitle}</span>}
        </span>
        <span className="text-muted-foreground flex shrink-0 items-center gap-1.5 text-xs">
          {row.git && <span className="text-warn font-mono text-2xs font-semibold">{row.git}</span>}
          {row.current ? (
            <Check className="text-brand size-4" aria-label="In use" />
          ) : (
            row.combo && <Kbd keys={row.combo} />
          )}
          {row.run.kind === "drill" && <ChevronRight className="size-4" aria-hidden />}
        </span>
      </div>
    );
  };

  const fileScope = scope === "file" && !drill;
  return (
    <Dialog
      instant
      aria-label="Search or run a command"
      // The themes are looked at in the code, so they do not stand over it.
      aside={drill === "theme"}
      className={cn("mt-16 self-start overflow-hidden", drill === "theme" ? "max-w-88" : "max-w-palette")}
      dismissible={!pending}
      onClose={onClose}
    >
      <div className="flex h-13 shrink-0 items-center gap-2.5 px-4">
        <Search className="text-muted-foreground size-4 shrink-0" aria-hidden />
        {drill && (
          <span className="bg-brand-soft text-brand text-xs flex h-6.5 shrink-0 items-center gap-1 rounded-md pr-1 pl-2.5 font-medium">
            {DRILL_LABEL[drill]}
            <button
              type="button"
              className="hover:bg-brand/15 grid size-4.5 place-items-center rounded-sm transition-colors"
              aria-label="Back"
              tabIndex={-1}
              onClick={() => {
                back();
                input.current?.focus();
              }}
            >
              <X className="size-3" />
            </button>
          </span>
        )}
        <input
          ref={input}
          autoFocus
          className="placeholder:text-muted-foreground text-base min-w-0 flex-1 bg-transparent outline-none"
          placeholder={placeholder}
          aria-label={placeholder}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={activeRow ? optionId(activeRow) : undefined}
          aria-autocomplete="list"
          spellCheck={false}
          autoComplete="off"
          value={query}
          disabled={pending}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setError(null);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {!drill && (
        <div className="flex shrink-0 gap-0.5 border-b px-3 pb-2" role="group" aria-label="Show">
          {SCOPES.map(([k, label]) => (
            <button
              key={k}
              type="button"
              tabIndex={-1}
              aria-pressed={scope === k}
              className={cn(
                "h-6.5 rounded-md px-2.5 text-xs transition-colors",
                scope === k ? "bg-muted text-foreground font-medium" : "text-muted-foreground hover:bg-muted/60",
              )}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setScope(k);
                setActive(0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="max-h-105 overflow-y-auto px-1.5 pt-1 pb-1.5">
        {/* The notes sit outside the listbox: it holds options and their groups only. */}
        {rows.length === 0 && fallback.length > 0 && (
          <p className="text-muted-foreground px-3 pt-3.5 pb-2 text-xs">{`Nothing in Zwiim matches “${typed}”.`}</p>
        )}
        {empty && fallback.length === 0 && <p className="text-muted-foreground px-3 pt-3.5 pb-2 text-xs">{empty}</p>}
        <div id={listId} role="listbox" aria-label="Results">
          {rows.length > 0
            ? groups.map((g, gi) => (
                <div key={`${g.caption ?? ""}/${gi}`} role="group" aria-label={g.caption ?? undefined}>
                  {g.caption && (
                    <div className="text-muted-foreground flex h-7 items-end px-2.5 pb-1 text-2xs font-medium" aria-hidden>
                      {g.caption}
                    </div>
                  )}
                  {g.rows.map(optionFor)}
                </div>
              ))
            : fallback.map(optionFor)}
        </div>
      </div>
      {error && (
        <p className="text-destructive border-t px-4 py-2 text-xs" role="alert">
          {error}
        </p>
      )}
      <p className="sr-only" aria-live="polite" aria-atomic>
        {announce}
      </p>
      <div className="bg-sidebar text-muted-foreground flex h-9 shrink-0 items-center gap-3.5 border-t pr-3 pl-4 text-2xs">
        <span className="flex items-center gap-1">
          <Kbd keys="ArrowUp" />
          <Kbd keys="ArrowDown" /> choose
        </span>
        <span className="flex items-center gap-1">
          <Kbd keys="Enter" /> {drill ? "pick" : "open"}
        </span>
        {fileScope && onAddFile && (
          <span className="flex items-center gap-1">
            <Kbd keys="Mod+Enter" /> add to chat
          </span>
        )}
        {drill ? (
          <span className="flex items-center gap-1">
            <Kbd keys="Backspace" /> back
          </span>
        ) : (
          <span className="flex items-center gap-1">
            <Kbd keys="Tab" /> next filter
          </span>
        )}
        <span className="flex-1" />
        {drill !== "theme" && (
          <button
            type="button"
            tabIndex={-1}
            className="hover:bg-muted hover:text-foreground flex h-6 items-center gap-1.5 rounded-md px-1.5 transition-colors"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => finish(() => runCommand("shortcut-sheet"))}
          >
            All shortcuts <Kbd keys={shortcut("shortcut-sheet").combo} />
          </button>
        )}
      </div>
    </Dialog>
  );
}

/** A title with the characters the query matched in bold. */
function Marked({ text, marks }: { text: string; marks?: readonly number[] }) {
  if (!marks?.length) return <>{text}</>;
  const set = new Set(marks);
  const parts: React.ReactNode[] = [];
  let run = "";
  let bold = false;
  const flush = (i: number) => {
    if (run) parts.push(bold ? <mark key={i}>{run}</mark> : run);
    run = "";
  };
  [...text].forEach((ch, i) => {
    const b = set.has(i);
    if (b !== bold) {
      flush(i);
      bold = b;
    }
    run += ch;
  });
  flush(text.length);
  return <>{parts}</>;
}
