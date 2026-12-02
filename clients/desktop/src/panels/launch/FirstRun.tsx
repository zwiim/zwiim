// First launch (spec §9.2.2): one checklist page in the center, not an overlay.
// This Mac is ready; the first project is the main card (open a folder, clone
// from GitHub, or one of the folders this Mac's agents worked in lately); the
// agents get one line, about Claude Code only (the one agent set up on first
// run); signing in is optional. Nothing here waits on more than Claude.

import { useEffect, useRef, useState } from "react";
import { Check, FolderOpen, Loader2 } from "lucide-react";
import { hasCapability, type RecentProject, type WorkspaceInfo } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import type { AccountState } from "@/lib/account";
import { useController, useHost, useOnline } from "@/lib/host-context";
import { useOpenAgents } from "@/panels/agents/open";
import { downloadOf, percentOf } from "@/panels/agents/library";
import { signedInWith, signIn, useAgentAuth } from "@/panels/agents/SignIn";
import { relativeTime } from "@/panels/git/status";
import { GithubMark, ProgressBar } from "@/panels/GithubCloneDialog";

const CLAUDE = "claude_code";
/** The most recent projects the card lists. */
const RECENT_SHOWN = 4;

/** Where a recent project came from, said once over the list. */
const AGENT_NAMES: Record<string, string> = { claude_code: "Claude Code", codex: "Codex" };

/** "~/code/warangal" */
export function homePath(path: string): string {
  return path.replace(/^\/Users\/[^/]+(?=\/|$)/, "~").replace(/^\/home\/[^/]+(?=\/|$)/, "~");
}

/** "from your Claude Code chats", "from your Claude Code and Codex chats" */
export function recentSource(projects: RecentProject[]): string {
  const agents = [...new Set(projects.flatMap((p) => p.agents))].map((a) => AGENT_NAMES[a] ?? a);
  if (agents.length === 0) return "";
  return `from your ${agents.join(" and ")} chats`;
}

export function FirstRun({
  account,
  project,
  onOpenFolder,
  onClone,
  onOpenRecent,
  onDone,
}: {
  account: AccountState;
  /** The worktree opened from here, once there is one. */
  project: WorkspaceInfo | null;
  onOpenFolder(): void;
  onClone(): void;
  onOpenRecent(path: string): void;
  /** Start working, or skip: either way first run is over. */
  onDone(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const canRecent = useHost((s) => hasCapability(s.connection.compat, "host.recent_projects"));
  const workspaces = useHost((s) => s.workspaces);
  const [recent, setRecent] = useState<RecentProject[] | null>(null);
  // A worktree is shown as its repository.
  const repo = project && (workspaces?.find((w) => w.workspace_id === project.parent_workspace_id) ?? project);
  const main = useRef<HTMLButtonElement>(null);

  // Focus lands on the main action.
  useEffect(() => main.current?.focus(), []);

  useEffect(() => {
    if (!canRecent) return;
    let live = true;
    controller.recentProjects().then(
      (p) => live && setRecent(p),
      () => live && setRecent([]),
    );
    return () => {
      live = false;
    };
  }, [controller, canRecent]);

  const shown = (recent ?? []).slice(0, RECENT_SHOWN);
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto" data-testid="first-run">
      <div className="animate-enter m-auto flex w-full max-w-xl flex-col gap-4 px-6 py-12">
        <header className="flex items-center gap-3">
          <span
            className="bg-foreground text-background grid size-10 shrink-0 place-items-center rounded-control text-lg font-semibold"
            aria-hidden
          >
            Z
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold">Welcome to Zwiim</h1>
            <p className="text-muted-foreground text-ui">
              Agents work on this Mac, each task in its own copy of the project. Watch and steer them from here or your
              phone.
            </p>
          </div>
        </header>

        <ol className="flex flex-col gap-3" aria-label="Getting started">
          <li className="text-ui flex items-center gap-2.5 px-1" data-testid="first-run-mac">
            <Check className="text-done size-4 shrink-0" aria-hidden />
            <span>
              <b className="font-medium">This Mac is ready.</b>{" "}
              <span className="text-muted-foreground">Your projects and chats stay on it.</span>
            </span>
          </li>

          <li className="bg-card rounded-card flex flex-col gap-3 border p-4" aria-label="Your first project">
            <b className="text-sm font-semibold">{project ? "Your first project" : "Open a project to start"}</b>
            {project ? (
              <div className="text-ui flex items-center gap-2.5" data-testid="first-run-project">
                <Check className="text-done size-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  <b className="font-medium">{repo!.alias ?? repo!.name}</b>
                  {repo!.display_path && (
                    <span className="text-muted-foreground block truncate font-mono text-xs">{repo!.display_path}</span>
                  )}
                </span>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Button ref={main} size="sm" variant="brand" disabled={!online} onClick={onOpenFolder}>
                    <FolderOpen />
                    Open a folder…
                  </Button>
                  <Button size="sm" variant="outline" disabled={!online} onClick={onClone}>
                    <GithubMark />
                    Clone from GitHub
                  </Button>
                </div>
                {shown.length > 0 && (
                  <div className="flex flex-col" data-testid="recent-projects">
                    <p className="text-muted-foreground mb-1 text-xs">
                      Recent projects on this Mac <span className="text-faint">{recentSource(shown)}</span>
                    </p>
                    {shown.map((p) => (
                      <button
                        key={p.path}
                        className="hover:bg-muted text-ui -mx-2 flex h-8 items-center gap-2 rounded-control px-2 text-left transition-colors disabled:opacity-50"
                        disabled={!online}
                        onClick={() => onOpenRecent(p.path)}
                      >
                        <FolderOpen className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                        <span className="shrink-0 font-medium">{p.name}</span>
                        <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs">
                          {homePath(p.path)}
                        </span>
                        <span className="text-muted-foreground shrink-0 text-xs">{relativeTime(p.last_used_at)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </li>

          <li>
            <ClaudeLine />
          </li>
        </ol>

        {account.status?.available && !account.account && (
          <section className="rounded-card flex items-center gap-3 border border-dashed p-4" aria-label="Reach this Mac from your phone">
            <div className="text-ui min-w-0 flex-1">
              <b className="block font-medium">Reach this Mac from your phone</b>
              <span className="text-muted-foreground">
                Optional. Signing in links this Mac to your account and turns on remote access. Everything still runs
                here.
              </span>
              {account.error && (
                <span className="text-destructive mt-1 block text-xs" role="alert">
                  {account.error}
                </span>
              )}
            </div>
            {account.pending ? (
              <Button size="sm" variant="ghost" onClick={() => void account.cancelSignIn()}>
                <Loader2 className="animate-spin" />
                Cancel sign-in
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void account.signIn()}>
                Continue with Google
              </Button>
            )}
          </section>
        )}

        <footer className="flex items-center gap-2">
          <span className="text-muted-foreground text-ui flex-1">You can change all of this later in Settings.</span>
          <Button size="sm" variant="ghost" onClick={onDone}>
            Skip for now
          </Button>
          <Button ref={project ? main : undefined} size="sm" variant="brand" disabled={!project} onClick={onDone}>
            Start working
          </Button>
        </footer>
      </div>
    </div>
  );
}

/**
 * Claude Code in one line: getting ready (with its download), ready to sign
 * in (or to pick another agent), or ready. Other agents install only when
 * asked, from the Agents library.
 */
function ClaudeLine() {
  const controller = useController();
  const online = useOnline();
  const agents = useHost((s) => s.agents);
  const downloads = useHost((s) => s.downloads);
  const openAgents = useOpenAgents();
  const auth = useAgentAuth(controller);
  const claude = agents?.find((a) => a.agent === CLAUDE) ?? null;
  const status = auth.statuses?.find((s) => s.agent === CLAUDE);
  const adapter = claude?.adapter ?? null;
  const percent = claude ? percentOf(downloadOf(claude, downloads)) : null;
  const others = (agents ?? []).filter((a) => a.agent !== CLAUDE).length;

  let title: string;
  let body: string;
  let actions: React.ReactNode = null;
  if (!claude || (adapter && !adapter.installed && adapter.setup.state === "installing")) {
    title = "Getting Claude Code ready";
    body = "Downloading Zwiim's copy of it. You can add a project meanwhile.";
    actions = (
      <span className="flex w-32 shrink-0 items-center gap-2">
        <ProgressBar percent={percent} fill="bg-brand" label="Downloading Claude Code" />
        <span className="text-muted-foreground w-8 text-right text-xs tabular-nums">
          {percent !== null ? `${percent}%` : ""}
        </span>
      </span>
    );
  } else if (adapter && !adapter.installed) {
    title = "Claude Code isn't set up yet";
    const setup = adapter.setup;
    body = "message" in setup ? `Couldn't download: ${setup.message}` : "Zwiim downloads a checked copy of it.";
    actions = (
      <Button size="sm" variant="brand" disabled={!online} onClick={() => void controller.setupAgent(CLAUDE).catch(() => {})}>
        {adapter.setup.state === "idle" ? "Download" : "Try again"}
      </Button>
    );
  } else if (status ? status.connected : adapter?.authenticated) {
    const how = signedInWith(CLAUDE, status);
    title = "Ready with Claude Code";
    body = how ? `Signed in with ${how}.` : "Signed in.";
    actions = (
      <Button size="sm" variant="ghost" disabled={!openAgents} onClick={() => openAgents?.(CLAUDE)}>
        Change
      </Button>
    );
  } else {
    title = "Claude Code is ready. Sign in to start chats.";
    body = others > 0 ? `Or set up another agent: ${others} more in the library.` : "Or set up another agent.";
    actions = (
      <>
        <Button
          size="sm"
          variant="brand"
          disabled={!online || auth.busy !== null}
          onClick={() => void signIn(controller, auth, CLAUDE)}
        >
          {auth.busy === "sign-in" && <Loader2 className="animate-spin" />}
          {status?.sign_in === "running" ? "Start over" : "Sign in with Claude"}
        </Button>
        <Button size="sm" variant="ghost" disabled={!openAgents} onClick={() => openAgents?.()}>
          Other agents…
        </Button>
      </>
    );
  }
  return (
    <div className="bg-card rounded-card flex items-center gap-3 border p-4" data-testid="first-run-agent">
      <AgentIcon agent={CLAUDE} name="Claude Code" />
      <div className="text-ui min-w-0 flex-1" role="status">
        <b className="block font-medium">{title}</b>
        <span className="text-muted-foreground">{body}</span>
        {auth.error && (
          <span className="text-destructive block text-xs" role="alert">
            {auth.error}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">{actions}</div>
    </div>
  );
}
