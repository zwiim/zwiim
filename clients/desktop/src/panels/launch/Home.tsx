// Nothing open (spec §9.2.4): "What should we work on?" — a task composer that
// starts a worktree of a repository (picked, with its base) and a chat in it,
// the chats to pick up again, and the keys worth knowing. It replaces "No
// worktree open".

import { NEW_SESSION, UNTITLED_SESSION } from "@/constants";
import { useMemo } from "react";
import type { WorkspaceInfo } from "@zwiim/sdk";
import { Kbd } from "@/components/ui/kbd";
import { useHost } from "@/lib/host-context";
import { shortcut, type ShortcutId } from "@/lib/shortcuts";
import { relativeTime } from "@/panels/git/status";
import { NewWorktree } from "@/panels/NewWorktree";
import { worktreeLabel } from "@/panels/Sidebar";

/** How many chats "Pick up where you left off" lists. */
const RECENT_CHATS = 3;

const KEYS: { id: ShortcutId; label: string }[] = [
  { id: "new-session", label: NEW_SESSION },
  { id: "palette", label: "Commands" },
  { id: "open-file", label: "Open a file" },
  { id: "settings", label: "Settings" },
];

export function Home({
  rootId,
  onCreated,
  onStarted,
  onOpenChat,
}: {
  /** The repository the composer starts in. */
  rootId: string;
  onCreated(workspaceId: string): void;
  onStarted(workspaceId: string, sessionId: string): void;
  onOpenChat(workspaceId: string, sessionId: string): void;
}) {
  const workspaces = useHost((s) => s.workspaces);
  const byWorkspace = useHost((s) => s.sessionsByWorkspace);
  const recent = useMemo(() => {
    const open = new Map<string, WorkspaceInfo>(
      (workspaces ?? []).filter((w) => !w.removed && w.kind !== "root").map((w) => [w.workspace_id, w]),
    );
    return [...open.values()]
      .flatMap((w) => (byWorkspace[w.workspace_id] ?? []).map((s) => ({ w, s })))
      .sort((a, b) => b.s.updated_at.localeCompare(a.s.updated_at))
      .slice(0, RECENT_CHATS);
  }, [workspaces, byWorkspace]);

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto" data-testid="home">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-6 pt-[12vh] pb-10">
        <h2 className="text-center text-2xl font-semibold">What should we work on?</h2>
        <NewWorktree inline rootId={rootId} onClose={() => {}} onCreated={onCreated} onStarted={onStarted} />
        {recent.length > 0 && (
          <section className="flex flex-col" aria-label="Pick up where you left off">
            <h3 className="text-muted-foreground mb-1 px-2 text-2xs font-semibold tracking-wider uppercase">
              Pick up where you left off
            </h3>
            {recent.map(({ w, s }) => (
              <button
                key={s.session_id}
                className="hover:bg-muted text-ui flex h-8 items-center gap-3 rounded-control px-2 text-left transition-colors"
                onClick={() => onOpenChat(w.workspace_id, s.session_id)}
              >
                <span className="text-muted-foreground w-28 shrink-0 truncate font-mono text-xs">{worktreeLabel(w)}</span>
                <span className="min-w-0 flex-1 truncate">{s.title || UNTITLED_SESSION}</span>
                <span className="text-muted-foreground shrink-0 text-xs">{relativeTime(s.updated_at)}</span>
              </button>
            ))}
          </section>
        )}
        <p className="text-muted-foreground flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs" aria-label="Keys">
          {KEYS.map((k) => (
            <span key={k.id} className="flex items-center gap-1.5">
              <Kbd keys={shortcut(k.id).combo} />
              {k.label}
            </span>
          ))}
        </p>
      </div>
    </div>
  );
}
