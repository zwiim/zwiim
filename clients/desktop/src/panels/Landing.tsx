// What a new session starts on (design: free sessions, Desktop UI 4 and 7): a heading, the composer in the
// middle, and starters under it that fill the composer. These are its parts; `NewSession` puts them together.

import { useMemo, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch } from "lucide-react";
import type { SessionSummary, WorkspaceInfo } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { NO_WORKSPACE, RECENT_WORKTREES, type Starter } from "@/constants";
import { useHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { worktreeLabel } from "@/panels/Sidebar";

/** The heading and the line under it. */
export function LandingHeading({ title, sub }: { title: React.ReactNode; sub: string }) {
  return (
    <div className="mx-auto flex w-full max-w-chat flex-col items-center gap-1.5 px-6 pb-6 text-center">
      <h2 className="text-2xl font-semibold">{title}</h2>
      <p className="text-muted-foreground text-body max-w-md">{sub}</p>
    </div>
  );
}

/** Chips under the composer; one puts its text in the composer. */
export function Starters({ starters, label, onPick }: { starters: readonly Starter[]; label: string; onPick(text: string): void }) {
  return (
    <div className="mx-auto flex w-full max-w-chat flex-wrap justify-center gap-2 px-6 pt-2" role="group" aria-label={label}>
      {starters.map((s) => (
        <Button
          key={s.label}
          variant="outline"
          size="sm"
          className="text-muted-foreground enabled:hover:text-foreground rounded-full"
          onClick={() => onPick(s.text)}
        >
          {s.label}
        </Button>
      ))}
    </div>
  );
}

export interface RecentWorktree {
  workspace: WorkspaceInfo;
  /** "repo · branch" */
  label: string;
}

/** A worktree's name for a list of several: its repository first. */
function placeLabel(w: WorkspaceInfo, all: readonly WorkspaceInfo[]): string {
  const root = all.find((r) => r.workspace_id === w.parent_workspace_id);
  return root ? `${root.alias ?? root.name} · ${worktreeLabel(w)}` : worktreeLabel(w);
}

/** The worktrees worked in last (by their sessions' `updated_at`), then those with no session yet. */
export function recentWorktrees(
  workspaces: readonly WorkspaceInfo[] | null,
  byWorkspace: Readonly<Record<string, SessionSummary[] | undefined>>,
  limit = RECENT_WORKTREES,
): RecentWorktree[] {
  const all = workspaces ?? [];
  const last = (w: WorkspaceInfo) => (byWorkspace[w.workspace_id] ?? []).reduce((at, s) => (s.updated_at > at ? s.updated_at : at), "");
  return all
    .filter((w) => !w.removed && w.kind !== "root")
    .map((w) => ({ workspace: w, label: placeLabel(w, all), at: last(w) }))
    .sort((a, b) => b.at.localeCompare(a.at) || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map(({ workspace, label }) => ({ workspace, label }));
}

const CHIP = "flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-control border px-2 text-xs";

/**
 * "Where it runs", the first control of a new chat's composer: no workspace, or one of the recent worktrees,
 * which makes it a regular session there. A new chat never starts where the last one did.
 */
export function WherePicker({ value, onChange, disabled }: { value: string | null; onChange(workspaceId: string | null): void; disabled?: boolean }) {
  const workspaces = useHost((s) => s.workspaces);
  const byWorkspace = useHost((s) => s.sessionsByWorkspace);
  const recent = useMemo(() => recentWorktrees(workspaces, byWorkspace), [workspaces, byWorkspace]);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const chosen = value ? (workspaces ?? []).find((w) => w.workspace_id === value) : undefined;
  const name = chosen ? placeLabel(chosen, workspaces ?? []) : null;
  return (
    <div className="relative min-w-0">
      <button
        ref={anchor}
        type="button"
        className={cn(
          CHIP,
          "text-muted-foreground enabled:hover:bg-secondary transition-colors duration-120 disabled:opacity-55",
          name ? "text-foreground border-border" : "border-border border-dashed",
          open && "bg-secondary",
        )}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Runs in ${name ?? "no workspace"}. Change`}
        title="Where it runs"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        {name ? (
          <>
            <GitBranch className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate font-mono">{name}</span>
          </>
        ) : (
          NO_WORKSPACE
        )}
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </button>
      <Menu open={open} anchor={anchor} side="top" align="start" label="Where it runs" className="w-72" onClose={() => setOpen(false)}>
        <MenuItem checked={value === null} onSelect={() => onChange(null)}>
          <span className="flex-1">{NO_WORKSPACE}</span>
          {value === null ? <Check className="size-3.5" aria-hidden /> : <span className="text-muted-foreground text-xs">a chat</span>}
        </MenuItem>
        {recent.length > 0 && (
          <div role="group" aria-label="Recent worktrees" className="flex flex-col gap-0.5">
            <div className="bg-border my-1 h-px" role="separator" />
            <div className="text-muted-foreground text-2xs px-2 pt-1 pb-0.5 font-semibold tracking-wide uppercase" aria-hidden>
              Recent worktrees
            </div>
            {recent.map((r) => (
              <MenuItem key={r.workspace.workspace_id} checked={value === r.workspace.workspace_id} onSelect={() => onChange(r.workspace.workspace_id)}>
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{r.label}</span>
                {value === r.workspace.workspace_id && <Check className="size-3.5 shrink-0" aria-hidden />}
              </MenuItem>
            ))}
          </div>
        )}
      </Menu>
    </div>
  );
}

/** Where a new session in a worktree runs: that worktree, named (it is fixed, so no menu). */
export function WorktreeChip({ name }: { name: string }) {
  return (
    <span className={cn(CHIP, "text-muted-foreground border-transparent")} title="Runs in this worktree">
      <GitBranch className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate font-mono">{name}</span>
    </span>
  );
}
