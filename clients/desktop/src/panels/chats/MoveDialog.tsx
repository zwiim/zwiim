import { useId, useMemo, useRef, useState } from "react";
import { Check, GitBranch, Loader2, Plus } from "lucide-react";
import { selectWorkspaceTree, type AgentType, type WorkspaceInfo } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented";
import { UNTITLED_CHAT } from "@/constants";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { moveBlocked, moveError, moveTurn, repoName, useMoveChat, worktreeName, type Moved } from "@/lib/move-chat";
import { cn } from "@/lib/utils";
import { offeredAgents } from "@/panels/SessionPanel";

/** One repository and the worktrees a chat can move into, as the dialog lists them. */
interface Place {
  root: WorkspaceInfo;
  worktrees: WorkspaceInfo[];
}

/** A row of the list: a worktree to pick, or "New worktree in <repository>…". */
type Option = { key: string; kind: "worktree"; workspace: WorkspaceInfo } | { key: string; kind: "new"; root: WorkspaceInfo };

/** The id of a row of the list: a worktree to pick, or the repository whose "New worktree" row it is. */
const optionKey = (kind: "wt" | "new", workspace: WorkspaceInfo) => `${kind}:${workspace.workspace_id}`;

/**
 * Move a chat into a worktree: a search over the repositories' worktrees (↑ ↓ pick, Enter moves), "New worktree
 * in <repository>…", and the agent to continue with. The chat stays where it is, marked as moved; a new session
 * in the worktree carries it on with a summary of it.
 */
export function MoveDialog({ sessionId, onClose, onMoved }: { sessionId: string; onClose(): void; onMoved(moved: Moved): void }) {
  const controller = useController();
  const online = useOnline();
  const move = useMoveChat();
  const chat = useHost((s) => s.freeSessions.find((x) => x.session_id === sessionId));
  const view = useHost((s) => s.sessions[sessionId]);
  const workspaces = useHost((s) => s.workspaces);
  const tree = useHost(selectWorkspaceTree);
  const agents = useHost((s) => s.agents);
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [agent, setAgent] = useState<AgentType | null>(chat?.agent ?? null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const making = useRef(false);

  const places = useMemo<Place[]>(
    () =>
      tree.flatMap((node): Place[] => {
        const root = node.workspace;
        if (root.removed) return [];
        // A worktree that is no repository's is its own place.
        if (root.kind === "worktree") return [{ root, worktrees: [root] }];
        return [{ root, worktrees: node.worktrees.map((n) => n.workspace).filter((w) => !w.removed) }];
      }),
    [tree],
  );
  const q = query.trim().toLowerCase();
  const shown = places
    .map((p) => {
      const repo = repoName(p.root).toLowerCase().includes(q);
      return { ...p, worktrees: p.worktrees.filter((w) => !q || repo || worktreeName(w).toLowerCase().includes(q)), repo };
    })
    .filter((p) => !q || p.repo || p.worktrees.length > 0);
  const options: Option[] = shown.flatMap((p) => [
    ...p.worktrees.map((w): Option => ({ key: optionKey("wt", w), kind: "worktree", workspace: w })),
    ...(p.root.kind === "root" && p.root.is_git_repo ? [{ key: optionKey("new", p.root), kind: "new" as const, root: p.root }] : []),
  ]);
  const current = options.find((o) => o.key === active) ?? null;
  const target = current?.kind === "worktree" ? current.workspace : null;
  const turn = moveTurn(view?.history);
  const blocked = moveBlocked({ chat, view, online, workspaces });
  const ready = view?.history != null;
  const title = chat?.title || UNTITLED_CHAT;
  const choices = offeredAgents(agents ?? []).filter((a) => a.available);

  const optionId = (key: string) => `${id}-${key}`;
  function step(by: 1 | -1) {
    if (options.length === 0) return;
    const at = options.findIndex((o) => o.key === active);
    const next = options[at === -1 ? (by === 1 ? 0 : options.length - 1) : (at + by + options.length) % options.length]!;
    setActive(next.key);
    list.current?.querySelector(`[id="${optionId(next.key)}"]`)?.scrollIntoView?.({ block: "nearest" });
  }

  async function makeWorktree(root: WorkspaceInfo) {
    // One at a time, from a click or from Enter held down: a second press would make a second worktree.
    if (!online || making.current) return;
    making.current = true;
    setCreating(root.workspace_id);
    setError(null);
    try {
      const made = await controller.createWorktree(root.workspace_id);
      setActive(optionKey("wt", made));
      // The new worktree is in the list whatever was typed.
      setQuery("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      making.current = false;
      setCreating(null);
    }
  }

  async function submit() {
    if (!target || !turn || blocked || busy) return;
    setBusy(true);
    setError(null);
    try {
      onMoved(await move({ sessionId, turnId: turn.turn_id, workspaceId: target.workspace_id, agent, from: chat?.agent }));
    } catch (e) {
      setError(moveError(e));
      setBusy(false);
    }
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      step(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (current?.kind === "new") void makeWorktree(current.root);
      else void submit();
    }
  }

  const why = blocked ?? (ready ? null : "Loading the chat…");
  return (
    <Dialog className="max-h-[80vh] max-w-md" onClose={onClose} dismissible={!busy}>
      <DialogHeader
        title="Move to a worktree"
        description={`A new session starts there with a summary of “${title}”. This chat stays here, marked as moved.`}
      />
      <div className="flex min-h-0 flex-col gap-3 px-4 pt-3 pb-4">
        <input
          autoFocus
          role="combobox"
          aria-label="Find a worktree"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-activedescendant={current ? optionId(current.key) : undefined}
          className="bg-muted/60 ring-border focus-visible:ring-ring text-ui h-8 rounded-control px-3 outline-none ring-1 focus-visible:ring-2"
          placeholder="Find a worktree (↑ ↓ to pick)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
        />
        <div
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-label="Worktrees"
          className="ring-border max-h-56 min-h-24 overflow-y-auto rounded-card p-1 ring-1"
        >
          {options.length === 0 && (
            <p className="text-muted-foreground text-ui p-2">{q ? `No worktree matches “${query.trim()}”.` : "No worktrees yet."}</p>
          )}
          {shown.map((p) => (
            <div key={p.root.workspace_id} role="presentation">
              <p className="text-ui flex gap-1.5 px-2 pt-1.5 pb-0.5 font-medium" aria-hidden>
                {repoName(p.root)}
              </p>
              {p.worktrees.map((w) => {
                const key = optionKey("wt", w);
                const on = active === key;
                return (
                  <div
                    key={key}
                    id={optionId(key)}
                    role="option"
                    aria-selected={on}
                    className={cn(
                      "rounded-control text-ui flex h-8 cursor-default items-center gap-2 pr-2 pl-6 transition-colors duration-120",
                      on ? "bg-accent font-medium" : "hover:bg-muted",
                    )}
                    // The search keeps focus; a click only picks.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setActive(key)}
                    onDoubleClick={() => {
                      setActive(key);
                      void submit();
                    }}
                  >
                    <span className="grid size-3.5 shrink-0 place-items-center" aria-hidden>
                      {on ? <Check className="size-3.5" /> : <GitBranch className="text-muted-foreground size-3.5" />}
                    </span>
                    <span className="min-w-0 truncate font-mono text-xs">{worktreeName(w)}</span>
                    <span className="sr-only">{` in ${repoName(p.root)}`}</span>
                  </div>
                );
              })}
              {p.root.kind === "root" && p.root.is_git_repo && (
                <div
                  id={optionId(optionKey("new", p.root))}
                  role="option"
                  aria-selected={active === optionKey("new", p.root)}
                  aria-disabled={!online || creating !== null}
                  className={cn(
                    "rounded-control text-ui text-brand flex h-8 cursor-default items-center gap-2 pr-2 pl-6 transition-colors duration-120",
                    active === optionKey("new", p.root) ? "bg-accent" : "hover:bg-muted",
                  )}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setActive(optionKey("new", p.root));
                    void makeWorktree(p.root);
                  }}
                >
                  {creating === p.root.workspace_id ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
                  {`New worktree in ${repoName(p.root)}…`}
                </div>
              )}
            </div>
          ))}
        </div>
        {choices.length > 1 && agent && (
          <div className="flex flex-col gap-1.5">
            <p className="text-muted-foreground text-xs" aria-hidden>
              Continue with
            </p>
            <SegmentedControl
              size="sm"
              label="Continue with"
              value={agent}
              options={choices.map((a) => ({ value: a.agent, label: a.name, icon: <AgentIcon agent={a.agent} name={a.name} size={16} /> }))}
              onChange={setAgent}
            />
          </div>
        )}
        <p className="text-muted-foreground min-h-4 text-xs empty:hidden" role="status">
          {why}
        </p>
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="brand" size="sm" disabled={!target || !turn || !!blocked || busy} onClick={() => void submit()}>
            {busy && <Loader2 className="animate-spin" />}
            {target ? `Move to ${worktreeName(target)}` : "Move"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
