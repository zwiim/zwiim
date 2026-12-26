import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ChevronDown,
  GitBranchPlus,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Loader2,
  X,
} from "lucide-react";
import { busyDetails, conflictView, dirtyDetails, hasCapability, type MergeMethod, type PrAutoMerge, type PrEntry } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { openLink } from "@/lib/bridge";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { autoMergeButton } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { GithubSignIn, useGithubSignInOffered } from "../Github";
import { busyMessage } from "../removal-copy";
import { removalNote } from "../Sidebar";
import { MergeAnywayDialog } from "./MergeAnyway";
import { BlockedReason, CARD_BUTTON, CheckList, ConflictLine, ResolveControls } from "./parts";
import { CardStatus } from "./CardStatus";
import {
  cardState,
  checksLine,
  continueErrorText,
  isGhUnauthenticated,
  mergeErrorText,
  METHOD_LABELS,
  prErrorText,
  type CardState,
} from "./text";

const CARD: Partial<Record<CardState, string>> = {
  conflicts: "bg-warn/7 ring-warn/35",
  resolving: "bg-warn/7 ring-warn/35",
  merged: "bg-merged/6 ring-merged/30",
};

/**
 * The branch's pull request as a card above the panel tabs (spec §7.6), as
 * the Host follows it on GitHub. One main button follows the state: Auto-merge
 * while checks run, the merge (its method picked from the menu beside it) once
 * GitHub would merge, Merge anyway after a failed check (it asks first, and
 * uses admin rights only where GitHub says they work), Resolve with agent on
 * conflicts, and Continue or Archive once merged. The checks open under it,
 * each to its run. Nothing here asks GitHub or git; the Host's feed keeps it
 * current. `sessionId`: the chat on screen, which resolves the conflicts.
 */
export function MergeCard({ workspaceId, sessionId }: { workspaceId: string; sessionId?: string | null }) {
  const entry: PrEntry | undefined = useHost((s) => s.prs[workspaceId]);
  const state = useHost((s) => s);
  const conflicts = useMemo(() => conflictView(state, workspaceId, sessionId), [state, workspaceId, sessionId]);
  const workspace = useHost((s) => s.workspaces?.find((w) => w.workspace_id === workspaceId));
  const continueOffered = useHost((s) => hasCapability(s.connection.compat, "workspace.continue"));
  const autoOffered = useHost((s) => hasCapability(s.connection.compat, "git.pr_auto_merge"));
  const autoButton = usePref(autoMergeButton);
  const signInOffered = useGithubSignInOffered();
  const controller = useController();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"merge" | "auto" | "continue" | "archive" | null>(null);
  /** Uncommitted changes the last archive would lose, awaiting a yes. */
  const [discarding, setDiscarding] = useState<number | null>(null);
  /** What became of the archived worktree's branch and archive script. */
  const [archived, setArchived] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last action was refused for want of a signed-in GitHub CLI. */
  const [signInNeeded, setSignInNeeded] = useState(false);
  /** The PR this client just merged, shown merged until the feed says so too. */
  const [justMerged, setJustMerged] = useState<number | null>(null);
  /** The PR this client just continued past, hidden until the feed clears it. */
  const [continued, setContinued] = useState<number | null>(null);
  /** Auto-merge as this client just set it, shown until the feed says otherwise. */
  const [autoSet, setAutoSet] = useState<{ number: number; auto: PrAutoMerge | null } | null>(null);
  /** The method picked from the menu; the repository's default otherwise. */
  const [picked, setPicked] = useState<MergeMethod | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const feedPr = entry?.pr ?? null;
  const pr =
    feedPr && justMerged === feedPr.number && feedPr.state !== "merged"
      ? { ...feedPr, state: "merged" as const }
      : feedPr && autoSet?.number === feedPr.number
        ? {
            ...feedPr,
            // Just turned off, it can go back on: it was waiting on GitHub's requirements.
            merge: {
              ...feedPr.merge,
              auto: autoSet.auto,
              auto_available: !autoSet.auto && (!!feedPr.merge.auto_available || !!feedPr.merge.auto),
            },
          }
        : feedPr;

  // A new head is a new pull request to judge; an old refusal no longer applies.
  useEffect(() => {
    setError(null);
    setSignInNeeded(false);
  }, [workspaceId, pr?.head_sha, pr?.state]);
  useEffect(() => {
    setJustMerged(null);
    setContinued(null);
    setDiscarding(null);
    setArchived(null);
    setPicked(null);
  }, [workspaceId, feedPr?.number]);
  // The feed's word on auto-merge replaces what this client set.
  useEffect(() => {
    setAutoSet(null);
  }, [workspaceId, feedPr?.number, feedPr?.merge.auto?.method, !!feedPr?.merge.auto]);

  const shownPr = feedPr && continued === feedPr.number ? null : pr;
  const settled = shownPr?.state === "merged" || shownPr?.state === "closed";
  // A merged or closed PR has nothing left to merge; its conflicts don't matter.
  const conflict = settled ? null : conflicts;
  const autoOn = !settled && autoOffered && !!shownPr?.merge.auto;
  const card = cardState(feedPr && continued === feedPr.number ? undefined : entry, shownPr, conflict, autoOn);
  if (!card) return null;

  const fail = (e: unknown, words: string) => {
    setError(words);
    setSignInNeeded(signInOffered && isGhUnauthenticated(e));
  };
  const begin = (what: NonNullable<typeof busy>) => {
    setBusy(what);
    setError(null);
    setSignInNeeded(false);
  };

  async function merge(admin = false) {
    if (!shownPr) return;
    setConfirming(false);
    begin("merge");
    try {
      // Pinned to the head shown here: a push since then is refused, not merged.
      const merged = await controller.mergePr(workspaceId, shownPr, method ?? undefined, admin);
      setJustMerged(merged.number);
    } catch (e) {
      fail(e, mergeErrorText(e, signInOffered));
    } finally {
      setBusy(null);
    }
  }

  async function setAuto(enabled: boolean) {
    if (!shownPr) return;
    begin("auto");
    try {
      // On is pinned to the head shown here; GitHub keeps it across this user's later pushes.
      const set = await controller.setPrAutoMerge(workspaceId, shownPr, enabled, enabled ? (method ?? undefined) : undefined);
      if (set.outcome === "merged") setJustMerged(set.number);
      else setAutoSet({ number: set.number, auto: set.outcome === "on" ? { method: set.method } : null });
    } catch (e) {
      fail(e, mergeErrorText(e, signInOffered));
    } finally {
      setBusy(null);
    }
  }

  async function continueHere() {
    if (!shownPr) return;
    begin("continue");
    try {
      await controller.continueWorkspace(workspaceId, shownPr.number);
      setContinued(shownPr.number);
    } catch (e) {
      fail(e, continueErrorText(e, shownPr.number, signInOffered));
    } finally {
      setBusy(null);
    }
  }

  async function archive(force: boolean) {
    begin("archive");
    setDiscarding(null);
    try {
      setArchived(removalNote(await controller.removeWorktree(workspaceId, { force })));
    } catch (e) {
      const working = busyDetails(e);
      const dirty = dirtyDetails(e);
      if (working) setError(busyMessage(working));
      else if (dirty) setDiscarding(dirty.changes);
      else setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const methods = shownPr?.merge.methods ?? [];
  const method = picked && methods.includes(picked) ? picked : (shownPr?.merge.method ?? null);
  const offline = "The Host is offline";
  const base = shownPr?.base ?? workspace?.base_branch?.replace(/^origin\//, "") ?? "base";
  const liveWorktree = shownPr?.state === "merged" && workspace?.kind === "worktree" && !workspace.removed;
  const canAuto = autoOffered && autoButton && !!shownPr && !shownPr.merge.allowed && !!shownPr.merge.auto_available;
  /** Merge past GitHub's hold with admin rights: only where GitHub says this user has them. */
  const bypass = !!shownPr && !shownPr.merge.allowed && shownPr.merge.status === "blocked" && shownPr.merge.can_bypass === true;
  /**
   * Merge anyway, which asks first: a failed check GitHub doesn't require
   * (it would merge now), or a hold the user can bypass. Never offered where
   * GitHub would refuse it: that is a disabled Merge with GitHub's reason.
   */
  const anyway = methods.length > 0 && ((card === "failed" && !!shownPr?.merge.allowed) || bypass);
  const hasChecks = !!shownPr && !settled && shownPr.checks.items.length > 0 && card !== "conflicts" && card !== "resolving";
  const failedNames = shownPr?.checks.items.filter((c) => c.state === "failed").map((c) => c.name) ?? [];

  const icon =
    card === "signin" || card === "unavailable" ? (
      <GitPullRequest className="text-muted-foreground size-4 shrink-0" aria-hidden />
    ) : shownPr?.state === "merged" ? (
      <GitMerge className="text-merged size-4 shrink-0" aria-hidden />
    ) : shownPr?.state === "closed" ? (
      <GitPullRequestClosed className="text-muted-foreground size-4 shrink-0" aria-hidden />
    ) : shownPr?.state === "draft" ? (
      <GitPullRequestDraft className="text-muted-foreground size-4 shrink-0" aria-hidden />
    ) : (
      <GitPullRequest className={cn("size-4 shrink-0", card === "conflicts" || card === "resolving" ? "text-warn" : "text-done")} aria-hidden />
    );

  const status = shownPr ? (
    <CardStatus card={card} pr={shownPr} method={method} checks={hasChecks} live={liveWorktree} failed={failedNames} />
  ) : null;

  const anywayButton = (
    <Button
      className={cn(CARD_BUTTON, "text-destructive ring-destructive/40 enabled:hover:bg-destructive/8 ring-1 ring-inset")}
      size="xs"
      variant="ghost"
      disabled={!online || !!busy}
      title={online ? undefined : offline}
      onClick={() => setConfirming(true)}
    >
      {busy === "merge" ? <Loader2 className="animate-spin" /> : <GitMerge />}
      Merge anyway
    </Button>
  );

  const mainButton = (() => {
    if (!shownPr || settled || conflict?.resolve) return null;
    if (autoOn) {
      return (
        <Tooltip content={online ? "Leave it for a manual merge" : offline}>
          <Button className={CARD_BUTTON} size="xs" variant="ghost" aria-label="Cancel auto-merge" disabled={!online || !!busy} onClick={() => void setAuto(false)}>
            {busy === "auto" ? <Loader2 className="animate-spin" /> : <X />}
            Cancel
          </Button>
        </Tooltip>
      );
    }
    if (anyway && card === "failed") return anywayButton;
    if (shownPr.merge.allowed && method) {
      return (
        <div className="relative flex shrink-0">
          <Tooltip content={online ? `${METHOD_LABELS[method]} into ${shownPr.base}` : offline}>
            <Button className={cn(CARD_BUTTON, methods.length > 1 && "rounded-r-none")} size="xs" variant="done" disabled={!online || !!busy} onClick={() => void merge()}>
              {busy === "merge" ? <Loader2 className="animate-spin" /> : <GitMerge />}
              {METHOD_LABELS[method]}
            </Button>
          </Tooltip>
          {methods.length > 1 && (
            <>
              <Button
                ref={more}
                className={cn(CARD_BUTTON, "ml-px rounded-l-none px-1.5")}
                size="xs"
                variant="done"
                disabled={!online || !!busy}
                aria-label="Other ways to merge"
                aria-haspopup="menu"
                aria-expanded={menu}
                onClick={() => setMenu((m) => !m)}
              >
                <ChevronDown />
              </Button>
              <Menu open={menu} anchor={more} side="bottom" align="end" label="How to merge" className="w-56" onClose={() => setMenu(false)}>
                {methods.map((m) => (
                  <MenuItem key={m} aria-current={m === method || undefined} onSelect={() => setPicked(m)}>
                    {METHOD_LABELS[m]}
                  </MenuItem>
                ))}
              </Menu>
            </>
          )}
        </div>
      );
    }
    if (canAuto && card !== "failed") {
      return (
        <Tooltip
          content={
            online
              ? `${method ? `${METHOD_LABELS[method]} once` : "GitHub merges it once"} ${shownPr.checks.pending > 0 ? "checks pass" : "GitHub's requirements are met"}, by GitHub itself, even with this Mac asleep. Pushes before then are merged too, once they pass.`
              : offline
          }
        >
          <Button className={CARD_BUTTON} size="xs" variant="outline" disabled={!online || !!busy} onClick={() => void setAuto(true)}>
            {busy === "auto" ? <Loader2 className="animate-spin" /> : <GitMerge />}
            Auto-merge
          </Button>
        </Tooltip>
      );
    }
    if (anyway) return anywayButton;
    return (
      <Tooltip content={online ? (shownPr.merge.reason ?? "GitHub won't merge it yet") : offline}>
        <Button className={CARD_BUTTON} size="xs" variant="done" disabled>
          <GitMerge />
          Merge
        </Button>
      </Tooltip>
    );
  })();

  return (
    <section
      className={cn(
        "bg-card text-ui ring-border rounded-card p-2.5 ring-1 transition-[background-color,box-shadow] duration-200",
        CARD[card],
      )}
      aria-label={shownPr ? `Pull request #${shownPr.number}` : "Pull request"}
      data-testid="pr-banner"
      data-state={card}
    >
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        {shownPr ? (
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
            title="Open on GitHub"
            onClick={() => void openLink(shownPr.url).catch(() => {})}
          >
            <span className="text-faint mr-1 font-normal">#{shownPr.number}</span>
            {shownPr.title}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium">{conflict ? "Merge conflicts" : "Pull requests"}</span>
        )}
        {hasChecks && (
          <Tooltip content={open ? "Hide checks" : `Show checks: ${checksLine(shownPr!)}`}>
            <Button size="icon-sm" variant="ghost" className="-my-1 -mr-1 size-6" aria-label={open ? "Hide checks" : "Show checks"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <ChevronDown className={cn("size-3.5 transition-transform duration-200", open && "rotate-180")} />
            </Button>
          </Tooltip>
        )}
      </div>
      {(status || mainButton) && (
        <div className="mt-2 flex min-h-7 items-center gap-2 pl-6">
          {status ?? <span className="flex-1" />}
          {mainButton}
        </div>
      )}
      {conflict && (
        <div className="mt-2 pl-6" data-testid="pr-conflicts">
          {card === "resolving" ? (
            <div className="text-muted-foreground text-xs">
              <b className="text-foreground font-medium">Resolving conflicts…</b>
              <span className="bg-accent relative mt-1.5 block h-1 w-20 overflow-hidden rounded-full" aria-hidden>
                <span className="bg-warn animate-breathe absolute inset-0 rounded-full" />
              </span>
            </div>
          ) : (
            <>
              <ConflictLine view={conflict} />
              {conflict.resolve?.state === "ready" && <p className="text-muted-foreground mt-0.5 text-xs">The agent in this chat can fix them.</p>}
              <BlockedReason view={conflict} />
            </>
          )}
        </div>
      )}
      {conflict?.resolve && (
        <div className="mt-2 flex justify-end gap-1.5 pl-6">
          <ResolveControls workspaceId={workspaceId} view={conflict} base={base} onError={setError} />
        </div>
      )}
      {!shownPr && entry?.error && (
        <div className="text-muted-foreground mt-2 flex flex-col gap-2 pl-6 text-xs">
          <span data-testid="pr-error">{prErrorText(entry.error.code, entry.error.message, signInOffered)}</span>
          {/* Signed in, the Host's feed finds the pull request on its next look. */}
          {entry.error.code === "gh_unauthenticated" && signInOffered && <GithubSignIn />}
        </div>
      )}
      {liveWorktree && (
        <div className="mt-2 flex justify-end gap-1.5 pl-6">
          <Tooltip content={online ? "Archive this worktree. Its sessions stay readable." : offline}>
            <Button className={CARD_BUTTON} size="xs" variant="ghost" disabled={!online || !!busy || discarding !== null} onClick={() => void archive(false)}>
              {busy === "archive" ? <Loader2 className="animate-spin" /> : <Archive />}
              Archive
            </Button>
          </Tooltip>
          {continueOffered && (
            <Tooltip
              content={
                online
                  ? `New branch from origin/${shownPr!.base}, where #${shownPr!.number} landed. Sessions and terminals stay here.`
                  : offline
              }
            >
              <Button
                className={cn(CARD_BUTTON, "bg-merged text-background enabled:hover:bg-merged/88")}
                size="xs"
                disabled={!online || !!busy}
                onClick={() => void continueHere()}
              >
                {busy === "continue" ? <Loader2 className="animate-spin" /> : <GitBranchPlus />}
                Continue on new branch
              </Button>
            </Tooltip>
          )}
        </div>
      )}
      {discarding !== null && (
        <div className="bg-destructive/8 mt-2 ml-6 flex flex-col gap-1.5 rounded-control p-2 text-xs" role="alertdialog" aria-label="Discard and archive?">
          <p>
            {discarding} uncommitted {discarding === 1 ? "change" : "changes"} will be lost.
          </p>
          <div className="flex justify-end gap-1.5">
            {/* Focus lands on the safe choice (DESIGN.md: never on the destructive one). */}
            <Button className={CARD_BUTTON} size="xs" variant="ghost" autoFocus onClick={() => setDiscarding(null)}>
              Cancel
            </Button>
            <Button className={CARD_BUTTON} size="xs" variant="destructive" disabled={!online || busy === "archive"} onClick={() => void archive(true)}>
              Discard and archive
            </Button>
          </div>
        </div>
      )}
      {archived && (
        <p className="text-muted-foreground mt-2 pl-6 text-xs" role="status">
          {archived}
        </p>
      )}
      {error && (
        <p className="text-destructive mt-2 pl-6 text-xs" role="alert">
          {error}
        </p>
      )}
      {error && signInNeeded && (
        <div className="mt-2 pl-6">
          <GithubSignIn
            onSignedIn={() => {
              setError(null);
              setSignInNeeded(false);
            }}
          />
        </div>
      )}
      {open && hasChecks && <CheckList pr={shownPr!} />}
      {confirming && shownPr && method && (
        <MergeAnywayDialog
          pr={shownPr}
          method={method}
          failed={failedNames}
          admin={bypass}
          onMerge={() => void merge(bypass)}
          onClose={() => setConfirming(false)}
        />
      )}
    </section>
  );
}
