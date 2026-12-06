import { describe, expect, it } from "vitest";
import { ZwiimClientError, type Compatibility, type ConflictView, type PrCheckItem, type PrState, type WorkspaceInfo } from "@zwiim/sdk";
import {
  checksLine,
  continueError,
  continueLine,
  fixPrompt,
  mergeNote,
  mergeError,
  offersArchive,
  offersContinue,
  prAuto,
  prBadge,
  prErrorText,
  prLabel,
  prHeader,
  prLook,
  prPanelActions,
  resolveError,
  stopResolveError,
  shortSha,
  withPrompt,
} from "../src/host/pr";

const pr = (extra: Partial<PrState> = {}): PrState => ({
  number: 12,
  url: "https://github.com/o/r/pull/12",
  title: "Add the thing",
  state: "open",
  base: "main",
  head: "zwiim/a",
  head_sha: "abc123def456",
  merged_at: null,
  checks: { passed: 1, failed: 0, pending: 1, skipped: 0, items: [] },
  merge: { allowed: true, status: "unstable", reason: null, method: "squash", methods: ["squash", "merge"] },
  ...extra,
});
const checks = (c: Partial<PrState["checks"]>) => ({ ...pr().checks, ...c });

describe("pull request look", () => {
  it("says how the checks stand while open, and Merge says what it does", () => {
    expect(prLook(pr(), true)).toEqual({
      status: "Checks running",
      tone: "work",
      checks: "1 running · 1 passed",
      settled: false,
      canMerge: true,
      reason: null,
      method: "Squash and merge",
    });
    expect(prLook(pr({ checks: checks({ pending: 0, passed: 3 }) }), true)).toMatchObject({ status: "Checks passed", tone: "done" });
    expect(prLook(pr({ checks: checks({ failed: 1 }) }), true)).toMatchObject({ status: "Checks failed", tone: "err" });
    expect(prLook(pr({ checks: checks({ pending: 0, passed: 0 }) }), true)).toMatchObject({ status: "Open", checks: "No checks" });
    expect(prLook(pr({ state: "draft" }), true)).toMatchObject({ status: "Draft", tone: "mut" });
  });

  it("is settled once merged or closed: nothing to merge, no reason", () => {
    expect(prLook(pr({ state: "merged" }), true)).toMatchObject({ status: "Merged", tone: "done", settled: true, canMerge: false, reason: null });
    expect(prLook(pr({ state: "closed" }), false)).toMatchObject({ status: "Closed", tone: "mut", settled: true, canMerge: false, reason: null });
  });

  it("keeps Merge off with GitHub's reason, or because the Host is out of reach", () => {
    const blocked = pr({ merge: { allowed: false, status: "blocked", reason: "Waiting for required checks or review", method: "squash", methods: ["squash"] } });
    expect(prLook(blocked, true)).toMatchObject({ canMerge: false, reason: "Waiting for required checks or review" });
    expect(prLook(pr(), false)).toMatchObject({ canMerge: false, reason: "Not connected to the Host" });
    expect(prLook(pr({ merge: { ...pr().merge, method: null, methods: [] } }), true).method).toBeNull();
  });

  it("reads the strip aloud without stale counts once merged", () => {
    const running = pr({ checks: checks({ pending: 2, passed: 0 }) });
    expect(prLabel(12, prLook(running, true))).toBe("Pull request #12, Checks running. 2 running");
    expect(prLabel(12, prLook({ ...running, state: "merged" }, true))).toBe("Pull request #12, Merged");
    expect(prLabel(12, prLook({ ...running, state: "closed" }, true))).toBe("Pull request #12, Closed");
  });

  it("counts checks failed first", () => {
    expect(checksLine(pr({ checks: checks({ passed: 2, failed: 1, pending: 1, skipped: 1 }) }))).toBe(
      "1 failed · 1 running · 2 passed · 1 skipped",
    );
  });

  it("badges the branch chip with the PR number in its tone", () => {
    expect(prBadge(undefined)).toBeNull();
    expect(prBadge({ pr: null, error: { code: "gh_unavailable", message: "gh missing" } })).toBeNull();
    expect(prBadge({ pr: pr(), error: null })).toEqual({ text: "#12", tone: "work" });
    expect(prBadge({ pr: pr({ state: "merged" }), error: null })).toEqual({ text: "#12", tone: "done" });
  });

  it("names the head as people read it", () => {
    expect(shortSha("abc123def456")).toBe("abc123d");
  });
});

describe("pull request errors in words", () => {
  it("says what to do about the Host's GitHub CLI", () => {
    expect(prErrorText("gh_unauthenticated", "x", "Studio Mac")).toBe(
      "GitHub CLI on Studio Mac isn't signed in. Run gh auth login there to follow pull requests.",
    );
    expect(prErrorText("gh_unavailable", "x", "Studio Mac")).toBe(
      "GitHub CLI isn't installed on Studio Mac. Install gh there to follow pull requests.",
    );
    expect(prErrorText("github_unreachable", "GitHub didn't answer", "Studio Mac")).toBe("GitHub didn't answer");
  });

  it("sends a signed-out GitHub CLI to the Host tab when the Host signs in itself", () => {
    const signIn =
      "GitHub CLI on Studio Mac isn't signed in. Sign in under GitHub in the Host tab to follow pull requests.";
    expect(prErrorText("gh_unauthenticated", "x", "Studio Mac", true)).toBe(signIn);
    const err = new ZwiimClientError("gh_unauthenticated", "m", 422);
    expect(mergeError(err, "Studio Mac", true)).toBe(signIn);
    expect(continueError(err, 12, "Studio Mac", true)).toBe(signIn);
    // An older Host still asks for gh auth login.
    expect(mergeError(err, "Studio Mac")).toContain("Run gh auth login there");
  });

  it("explains a refused merge and what comes next", () => {
    const err = (code: string, details?: Record<string, unknown>) => new ZwiimClientError(code as never, "m", 409, details);
    expect(mergeError(err("pr_changed"), "Studio Mac")).toBe(
      "The pull request changed since you looked. Check it again before merging.",
    );
    expect(mergeError(err("not_mergeable", { reason: "Merge conflicts" }), "Studio Mac")).toBe("Merge conflicts");
    expect(mergeError(err("not_mergeable"), "Studio Mac")).toBe("GitHub won't merge it right now.");
    expect(mergeError(err("gh_unauthenticated"), "Studio Mac")).toContain("isn't signed in");
    expect(mergeError(err("github_unreachable"), "Studio Mac")).toBe("Studio Mac couldn't reach GitHub. Try again.");
    expect(mergeError(err("unknown_outcome"), "Studio Mac")).toBe(
      "Not sure that went through. Check the PR on Studio Mac before trying again.",
    );
    expect(mergeError(err("network"), "Studio Mac")).toBe("Not connected to Studio Mac. Try again when it's back.");
    expect(mergeError(new Error("boom"), "Studio Mac")).toBe("Couldn't merge the pull request. Try again.");
  });
});

describe("auto-merge", () => {
  const host: Compatibility = { status: "compatible", hostRevision: 23, capabilities: ["git.pr_auto_merge"] };
  const waiting = pr({
    merge: { allowed: false, status: "blocked", reason: "Waiting", method: "squash", methods: ["squash"], auto: null, auto_available: true },
  });
  const queued = pr({ merge: { ...waiting.merge, auto: { method: "squash" }, auto_available: false } });

  it("is offered while GitHub waits on its requirements, on a Host that serves it", () => {
    expect(prAuto(waiting, host)).toEqual({ on: false, offered: true, line: "Merges when checks pass" });
    expect(prAuto(waiting, { ...host, capabilities: ["git.pr"] }).offered).toBe(false);
    expect(prAuto(waiting, null).offered).toBe(false);
    // Mergeable now: Merge, not Auto-merge.
    expect(prAuto(pr({ merge: { ...waiting.merge, allowed: true } }), host).offered).toBe(false);
    expect(prAuto(pr({ merge: { ...waiting.merge, auto_available: false } }), host).offered).toBe(false);
    // An older Host says nothing of auto-merge.
    expect(prAuto(pr(), host)).toMatchObject({ on: false, offered: false });
  });

  it("says what GitHub waits for once on, and nothing once merged", () => {
    expect(prAuto(queued, host)).toMatchObject({ on: true, offered: false, line: "Merges when checks pass" });
    expect(prAuto(pr({ ...queued, checks: checks({ pending: 0, passed: 2 }) }), host).line).toBe(
      "Merges when GitHub's requirements are met",
    );
    expect(prAuto(pr({ ...queued, state: "merged" }), host)).toMatchObject({ on: false, offered: false });
  });

  it("says when the repository has auto-merge off", () => {
    expect(mergeError(new ZwiimClientError("auto_merge_disabled", "off", 409), "Studio Mac")).toBe(
      "Auto-merge is off for this repository on GitHub.",
    );
  });
});

describe("resolving conflicts, errors in words", () => {
  it("says why the Host refused, or that it isn't connected", () => {
    const err = (code: string) => new ZwiimClientError(code as never, "m", 409);
    expect(resolveError(err("turn_in_progress"), "Studio Mac")).toBe(
      "An agent is working here. Wait for it or stop it, then resolve conflicts.",
    );
    expect(resolveError(err("no_conflicts"), "Studio Mac")).toBe("Nothing to resolve: the branch merges cleanly now.");
    expect(resolveError(err("network"), "Studio Mac")).toBe("Not connected to Studio Mac. Try again when it's back.");
    expect(resolveError(err("timeout"), "Studio Mac")).toBe("Not connected to Studio Mac. Try again when it's back.");
    expect(resolveError(new Error("boom"), "Studio Mac")).toBe("Couldn't resolve conflicts. Try again.");
  });

  it("says why stopping the resolving turn failed", () => {
    expect(stopResolveError(new ZwiimClientError("network", "m", 0), "Studio Mac")).toBe(
      "Not connected to Studio Mac. Try again when it's back.",
    );
    expect(stopResolveError(new Error("boom"), "Studio Mac")).toBe("Couldn't stop resolving. Try again.");
  });
});

describe("continuing after a merge", () => {
  const worktree = (extra: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
    workspace_id: "w",
    name: "w",
    alias: null,
    kind: "worktree",
    parent_workspace_id: "r",
    is_git_repo: true,
    branch: "zwiim/w",
    base_branch: "main",
    base_commit: null,
    removed: false,
    display_path: null,
    ...extra,
  });
  const serving = (capabilities: string[]): Compatibility => ({ status: "compatible", hostRevision: 1, capabilities });
  const host = serving(["git.pr", "workspace.continue"]);
  const merged = pr({ state: "merged" });

  it("offers Continue only on a merged PR in a live worktree whose Host serves it", () => {
    expect(offersContinue(merged, worktree(), host)).toBe(true);
    expect(offersContinue(pr(), worktree(), host)).toBe(false);
    expect(offersContinue(pr({ state: "closed" }), worktree(), host)).toBe(false);
    expect(offersContinue(merged, worktree({ kind: "root", parent_workspace_id: null }), host)).toBe(false);
    expect(offersContinue(merged, worktree({ removed: true }), host)).toBe(false);
    expect(offersContinue(merged, undefined, host)).toBe(false);
    expect(offersContinue(merged, worktree(), serving(["git.pr"]))).toBe(false);
    expect(offersContinue(merged, worktree(), null)).toBe(false);
  });

  it("offers Archive on a merged PR in a live worktree, on any Host", () => {
    expect(offersArchive(merged, worktree())).toBe(true);
    expect(offersArchive(pr(), worktree())).toBe(false);
    expect(offersArchive(pr({ state: "closed" }), worktree())).toBe(false);
    expect(offersArchive(merged, worktree({ kind: "root", parent_workspace_id: null }))).toBe(false);
    expect(offersArchive(merged, worktree({ removed: true }))).toBe(false);
    expect(offersArchive(merged, undefined)).toBe(false);
  });

  it("says where the new branch starts, and what stays", () => {
    expect(continueLine(merged)).toBe(
      "Start a new branch from main, where #12 landed. Sessions stay; each agent is told on its next turn. The old branch stays.",
    );
  });

  it("says what holds the worktree, or what GitHub says", () => {
    const err = (code: string) => new ZwiimClientError(code as never, "m", 409);
    expect(continueError(err("workspace_busy"), 12, "Studio Mac")).toBe(
      "An agent is still working here. Wait for it or stop it, then Continue.",
    );
    expect(continueError(err("workspace_dirty"), 12, "Studio Mac")).toBe(
      "Uncommitted changes here. Commit or discard them first.",
    );
    expect(continueError(err("head_not_merged"), 12, "Studio Mac")).toBe(
      "This branch has commits #12 didn't merge. Continue would leave them behind.",
    );
    expect(continueError(err("pr_not_merged"), 12, "Studio Mac")).toBe("#12 isn't merged on GitHub yet.");
    expect(continueError(err("github_unreachable"), 12, "Studio Mac")).toBe("Studio Mac couldn't reach GitHub. Try again.");
    expect(continueError(err("gh_unauthenticated"), 12, "Studio Mac")).toContain("isn't signed in");
    expect(continueError(err("unknown_outcome"), 12, "Studio Mac")).toBe(
      "Not sure that went through. Check the branch on Studio Mac before trying again.",
    );
    expect(continueError(err("network"), 12, "Studio Mac")).toBe("Not connected to Studio Mac. Try again when it's back.");
    expect(continueError(new Error("boom"), 12, "Studio Mac")).toBe("Couldn't continue. Try again.");
  });
});

const failedCheck = (name: string): PrCheckItem => ({ name, workflow: "ci", state: "failed", link: null });
const conflicts = (resolve: boolean): ConflictView => ({
  line: "2 files conflict with main",
  files: ["a.ts", "b.ts"],
  resolve: resolve ? ({ state: "ready", session_id: "s1" } as ConflictView["resolve"]) : null,
});

describe("prHeader", () => {
  it("shows the PR and its checks, breathing while they run", () => {
    expect(prHeader(pr(), null, false, true)).toEqual({
      pill: { text: "PR #12 · Checks running", tone: "work", breathing: true },
      tool: "PR #12",
    });
    expect(prHeader(pr({ checks: checks({ failed: 1 }) }), null, false, true).pill).toEqual({
      text: "PR #12 · Checks failed",
      tone: "err",
      breathing: false,
    });
    expect(prHeader(pr({ state: "merged" }), null, false, true).pill).toMatchObject({ text: "PR #12 · Merged", tone: "done" });
  });

  it("shows conflicts without a PR, and the PR over its conflicts", () => {
    expect(prHeader(null, conflicts(true), false, true)).toEqual({
      pill: { text: "⚠ Conflicts", tone: "err", breathing: false },
      tool: "Branch",
    });
    expect(prHeader(pr(), conflicts(true), false, true)).toMatchObject({ tool: "PR #12", pill: { text: "PR #12 · Checks running" } });
  });

  it("leads to the PR panel for an error alone, and to nothing without one", () => {
    expect(prHeader(null, null, true, true)).toEqual({ pill: null, tool: "PR" });
    expect(prHeader(null, null, false, true)).toEqual({ pill: null, tool: null });
  });
});

describe("prPanelActions", () => {
  const host: Compatibility = { status: "compatible", hostRevision: 23, capabilities: ["git.pr_auto_merge"] };
  const passing = pr({ checks: checks({ pending: 0, passed: 2 }) });
  const failing = pr({
    checks: checks({ pending: 0, failed: 1, items: [failedCheck("lint")] }),
    merge: { allowed: false, status: "blocked", reason: "Checks failed", method: "squash", methods: ["squash"], auto: null, auto_available: true },
  });

  it("offers Merge when GitHub would merge it now", () => {
    expect(prPanelActions(passing, true, host, null, true)).toEqual({ merge: true, auto: null, fix: false, resolve: false });
  });

  it("offers the fix and auto-merge when a check failed", () => {
    expect(prPanelActions(failing, true, host, null, true)).toEqual({ merge: false, auto: "offered", fix: true, resolve: false });
    expect(prPanelActions(failing, true, host, null, false).fix).toBe(false);
  });

  it("offers Cancel once auto-merge is on", () => {
    const queued = pr({ merge: { ...failing.merge, auto: { method: "squash" }, auto_available: false } });
    expect(prPanelActions(queued, true, host, null, true).auto).toBe("on");
  });

  it("leaves conflicts to their resolve buttons", () => {
    expect(prPanelActions(failing, true, host, conflicts(true), true)).toEqual({ merge: false, auto: null, fix: false, resolve: true });
  });

  it("offers nothing once settled, and no Merge while disconnected", () => {
    expect(prPanelActions(pr({ state: "merged" }), true, host, null, true)).toEqual({ merge: false, auto: null, fix: false, resolve: false });
    expect(prPanelActions(passing, false, host, null, true).merge).toBe(false);
  });
});

describe("fixPrompt", () => {
  const withChecks = (...names: string[]) => pr({ checks: checks({ failed: names.length, items: names.map(failedCheck) }) });

  it("names the failing checks once each", () => {
    expect(fixPrompt(withChecks("lint"))).toBe("Fix the failing lint check.");
    expect(fixPrompt(withChecks("lint", "test"))).toBe("Fix the failing lint and test checks.");
    expect(fixPrompt(withChecks("lint", "test", "build"))).toBe("Fix the failing lint, test and build checks.");
    expect(fixPrompt(withChecks("lint", "lint"))).toBe("Fix the failing lint check.");
  });

  it("goes after a draft, or alone in an empty composer", () => {
    expect(withPrompt("  ", "Fix it.")).toBe("Fix it.");
    expect(withPrompt("look at x  ", "Fix it.")).toBe("look at x\n\nFix it.");
  });

  it("says what Merge does", () => {
    expect(mergeNote(pr())).toBe("Squash and merge into main. The branch stays.");
  });
});
