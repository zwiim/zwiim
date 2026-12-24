// The worktree's pull request (DESIGN.md, Screen 5), as the Host follows it on
// GitHub: a pill in the session header (`PR #12 · Checks running`, or
// `⚠ Conflicts` when the branch conflicts with its base and has no PR) and the
// drawer's PR panel. The panel shows the PR, its checks (each opens its link),
// and what can be done: Merge #12 when GitHub would merge it now (confirmed,
// pinned to the head shown), Ask the agent to fix it when a check failed (into
// this session's composer, not sent), Auto-merge while GitHub waits (also
// confirmed; Cancel stops it). Once merged, the user picks: Continue moves the
// worktree to a new branch from the PR's base; Archive removes the worktree,
// its sessions staying readable. Nothing happens by itself on merge. The
// phone never asks GitHub. Conflicts are handed to the session's agent here.

import { useEffect, useState } from "react";
import { Animated, Linking, Pressable, ScrollView, StyleSheet, View } from "react-native";
import * as Haptics from "expo-haptics";
import {
  resolveLabel,
  type CheckState,
  type Compatibility,
  type ConflictView,
  type PrAutoMerge,
  type PrCheckItem,
  type PrEntry,
  type PrState,
  type ResolveStrategy,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import {
  continueError,
  continueLine,
  fixPrompt,
  mergeError,
  mergeNote,
  offersArchive,
  offersContinue,
  prAuto,
  prErrorText,
  prLook,
  prPanelActions,
  resolveError,
  shortSha,
  stopResolveError,
  type PrHeader,
  type PrTone,
} from "../host/pr";
import { githubSignInOffered } from "../host/github";
import { archiveBusyText, removalError, removeWorktree } from "../host/removal";
import { currentHost } from "../services";
import { Button, StatusDot, T, useBreathing } from "../ui/components";
import { Archive, ChevronRight, GitBranchPlus, GitMerge, Icon, X } from "../ui/icons";
import { fonts, HIT_SLOP_LINK, radius, space, type Palette } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { COPY } from "../constants";

export const toneColor = (tone: PrTone, theme: Palette) =>
  ({ done: theme.done, err: theme.err, work: theme.mut, mut: theme.mut })[tone];

/** A check's mark (a running one breathes instead) and its one-word state. */
const CHECK_LOOK: Record<CheckState, [string, (t: Palette) => string, string]> = {
  passed: ["✓", (t) => t.done, "Passed"],
  failed: ["✕", (t) => t.err, "Failed"],
  pending: ["●", (t) => t.mut, "Running"],
  skipped: ["–", (t) => t.faint, "Skipped"],
};

const open = (url: string | null) => {
  if (url && /^https:\/\//.test(url)) void Linking.openURL(url).catch(() => {});
};

export interface PrOverrides {
  /** The PR to show, or null when there is none (or this phone continued past it). */
  pr: PrState | null;
  onMerged(number: number): void;
  onAutoSet(number: number, auto: PrAutoMerge | null): void;
  onContinued(number: number): void;
}

/**
 * The worktree's PR as this phone shows it: the feed's, or what this phone
 * just did to it (merged, auto-merge set, continued past) until the feed says
 * so too. The header pill and the PR panel read the same one.
 */
export function usePr(workspace_id: string, entry: PrEntry | undefined): PrOverrides {
  /** The PR this phone just merged, shown merged until the feed says so too. */
  const [justMerged, setJustMerged] = useState<number | null>(null);
  /** The PR this phone just continued past, gone until the feed clears it. */
  const [continued, setContinued] = useState<number | null>(null);
  /** Auto-merge as this phone just set it, shown until the feed says otherwise. */
  const [autoSet, setAutoSet] = useState<{ number: number; auto: PrAutoMerge | null } | null>(null);
  const feedPr = entry?.pr ?? null;
  useEffect(() => {
    setJustMerged(null);
    setContinued(null);
  }, [workspace_id, feedPr?.number]);
  useEffect(() => {
    setAutoSet(null);
  }, [workspace_id, feedPr?.number, feedPr?.merge.auto?.method, !!feedPr?.merge.auto]);
  const pr: PrState | null =
    feedPr && justMerged === feedPr.number && feedPr.state !== "merged"
      ? { ...feedPr, state: "merged" }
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
  return {
    // A continued PR is behind the worktree.
    pr: feedPr && continued === feedPr.number ? null : pr,
    onMerged: setJustMerged,
    onAutoSet: (number, auto) => setAutoSet({ number, auto }),
    onContinued: setContinued,
  };
}

/** The header's pill: a dot in the PR's tone (breathing while checks run) and `PR #12 · Checks running`. */
export function PrPill({ look, onPress }: { look: NonNullable<PrHeader["pill"]>; onPress(): void }) {
  const theme = useTheme();
  const opacity = useBreathing(look.breathing);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${look.text}. Open the pull request`}
      onPress={onPress}
      hitSlop={HIT_SLOP_LINK}
      style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? theme.raised : theme.surface }]}
      testID="pr-pill"
    >
      <Animated.View style={[styles.pillDot, { backgroundColor: toneColor(look.tone, theme), opacity }]} />
      <T variant="callout" numberOfLines={1} style={styles.pillText}>
        {look.text}
      </T>
    </Pressable>
  );
}

/**
 * The drawer's PR panel. Without a PR: the branch's conflicts, or why the
 * Host can't see pull requests.
 */
export function PrPanel({
  workspace_id,
  overrides,
  entry,
  workspace,
  compat,
  conflicts,
  connected,
  hostName,
  canAsk,
  onAskFix,
}: {
  workspace_id: string;
  overrides: PrOverrides;
  entry: PrEntry | undefined;
  workspace: WorkspaceInfo | undefined;
  compat: Compatibility | null;
  /** The branch's conflicts with its base, or null when there are none to show. */
  conflicts: ConflictView | null;
  connected: boolean;
  hostName: string;
  /** This session can be asked to fix things. */
  canAsk: boolean;
  /** Puts the prompt into this session's composer. */
  onAskFix(prompt: string): void;
}) {
  const theme = useTheme();
  const { pr } = overrides;
  const errorLine = entry?.error ? (
    <T variant="monoSm" color={theme.mut} testID="pr-error">
      {prErrorText(entry.error.code, entry.error.message, hostName, githubSignInOffered(compat))}
    </T>
  ) : null;
  if (!pr) {
    return (
      <ScrollView contentContainerStyle={styles.panel} testID="pr-panel">
        {conflicts ? (
          <>
            <T variant="title">Merge conflicts</T>
            <ConflictBlock workspace_id={workspace_id} view={conflicts} hasPr={false} connected={connected} hostName={hostName} />
          </>
        ) : null}
        {errorLine}
      </ScrollView>
    );
  }
  // A merged or closed PR keeps Continue; its branch's conflicts no longer matter.
  const settled = prLook(pr, connected).settled;
  return (
    <PrDetails
      pr={pr}
      workspace_id={workspace_id}
      connected={connected}
      hostName={hostName}
      conflicts={settled ? null : conflicts}
      canContinue={offersContinue(pr, workspace, compat)}
      canArchive={offersArchive(pr, workspace)}
      compat={compat}
      signInOffered={githubSignInOffered(compat)}
      canAsk={canAsk}
      onAskFix={onAskFix}
      overrides={overrides}
    />
  );
}

function PrDetails({
  pr,
  workspace_id,
  connected,
  hostName,
  conflicts,
  canContinue,
  canArchive,
  compat,
  signInOffered,
  canAsk,
  onAskFix,
  overrides,
}: {
  pr: PrState;
  workspace_id: string;
  connected: boolean;
  hostName: string;
  conflicts: ConflictView | null;
  canContinue: boolean;
  canArchive: boolean;
  compat: Compatibility | null;
  /** A `gh_unauthenticated` refusal points to the Mac tab's GitHub group. */
  signInOffered: boolean;
  canAsk: boolean;
  onAskFix(prompt: string): void;
  overrides: PrOverrides;
}) {
  const theme = useTheme();
  const { onMerged, onAutoSet, onContinued } = overrides;
  /** Which merge the panel is asking about: now, or by GitHub once its requirements are met. */
  const [confirm, setConfirm] = useState<"merge" | "auto" | null>(null);
  const [merging, setMerging] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  /** Uncommitted changes the Host said an archive discards, until confirmed or cancelled. */
  const [discarding, setDiscarding] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const look = prLook(pr, connected);
  const auto = prAuto(pr, compat);
  const actions = prPanelActions(pr, connected, compat, conflicts, canAsk);
  const busy = merging || continuing || archiving;
  const color = toneColor(look.tone, theme);
  // A new head is a new pull request to judge.
  useEffect(() => {
    setError(null);
    setConfirm(null);
    setDiscarding(null);
  }, [pr.head_sha, pr.state]);

  const merge = async () => {
    setMerging(true);
    setError(null);
    try {
      // Pinned to the head this panel shows: a push since then is refused, not merged.
      const merged = await currentHost.mergePr(workspace_id, pr, pr.merge.method ?? undefined);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      onMerged(merged.number);
      setConfirm(null);
    } catch (e) {
      setError(mergeError(e, hostName, signInOffered));
      setConfirm(null);
    } finally {
      setMerging(false);
    }
  };

  // Off needs no confirm: the PR just waits for a manual merge again.
  const setAuto = async (enabled: boolean) => {
    setMerging(true);
    setError(null);
    try {
      const set = await currentHost.setPrAutoMerge(workspace_id, pr, enabled, enabled ? (pr.merge.method ?? undefined) : undefined);
      if (set.outcome === "merged") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        onMerged(set.number);
      } else onAutoSet(set.number, set.outcome === "on" ? { method: set.method } : null);
      setConfirm(null);
    } catch (e) {
      setError(mergeError(e, hostName, signInOffered));
      setConfirm(null);
    } finally {
      setMerging(false);
    }
  };

  // No confirm: nothing is lost. Sessions, terminals and the old branch stay.
  const continueHere = async () => {
    setContinuing(true);
    setError(null);
    try {
      await currentHost.continueWorkspace(workspace_id, pr.number);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      onContinued(pr.number);
    } catch (e) {
      setError(continueError(e, pr.number, hostName, signInOffered));
    } finally {
      setContinuing(false);
    }
  };

  // One tap: sessions stay readable. Running work is refused; uncommitted changes ask first.
  const archive = async (force = false) => {
    setArchiving(true);
    setError(null);
    try {
      const next = await removeWorktree(currentHost, workspace_id, force);
      if (next.step === "removed") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setDiscarding(null);
      } else if (next.step === "busy") {
        setDiscarding(null);
        setError(archiveBusyText(next.busy));
      } else setDiscarding(next.changes);
    } catch (e) {
      setDiscarding(null);
      setError(removalError(e, hostName));
    } finally {
      setArchiving(false);
    }
  };

  if (discarding !== null) {
    return (
      <ScrollView contentContainerStyle={styles.panel} testID="pr-panel">
        <T variant="title">{discarding === 1 ? "Discard 1 uncommitted change?" : `Discard ${discarding} uncommitted changes?`}</T>
        <T color={theme.mut} testID="pr-archive-body">
          {`${pr.head} has changes that aren't committed. Archiving it anyway deletes them; committed work is kept.`}
        </T>
        <Button
          tall
          kind="destructive"
          label="Discard and archive"
          loading={archiving}
          disabled={!connected}
          onPress={() => void archive(true)}
          testID="pr-archive-force"
        />
        <Button tall kind="secondary" label={COPY.cancel} disabled={archiving} onPress={() => setDiscarding(null)} />
      </ScrollView>
    );
  }

  if (confirm === "auto") {
    return (
      <ScrollView contentContainerStyle={styles.panel} testID="pr-panel">
        <T variant="title">{`Auto-merge #${pr.number}?`}</T>
        <T color={theme.mut} testID="pr-auto-confirm-body">
          {`${look.method ?? COPY.merge} into ${pr.base} once ${pr.checks.pending > 0 ? "checks pass" : "GitHub's requirements are met"}. GitHub merges it by itself, with ${hostName} asleep or not. Pushes you make before then are merged too, once they pass.`}
        </T>
        <Button
          tall
          kind="done"
          label="Turn on auto-merge"
          icon={GitMerge}
          loading={merging}
          disabled={!connected}
          onPress={() => void setAuto(true)}
          testID="pr-auto-confirm"
        />
        <Button tall kind="secondary" label={COPY.cancel} onPress={() => setConfirm(null)} />
      </ScrollView>
    );
  }

  if (confirm) {
    return (
      <ScrollView contentContainerStyle={styles.panel} testID="pr-panel">
        <T variant="title">{`Merge #${pr.number}?`}</T>
        <T color={theme.mut} testID="pr-confirm-body">
          {`${look.method ?? COPY.merge} into ${pr.base} at ${shortSha(pr.head_sha)}. GitHub merges it now, and only if nothing changed since; the branch stays.`}
        </T>
        <Button tall kind="done" label={COPY.merge} icon={GitMerge} loading={merging} onPress={() => void merge()} testID="pr-merge-confirm" />
        <Button tall kind="secondary" label={COPY.cancel} onPress={() => setConfirm(null)} />
      </ScrollView>
    );
  }

  // What stands where Merge would be: the auto-merge line, or why GitHub won't merge it.
  const why = actions.merge || conflicts?.line ? null : auto.on ? auto.line : look.reason;
  return (
    <ScrollView contentContainerStyle={styles.panel} testID="pr-panel">
      <View>
        <T variant="title" numberOfLines={3}>
          {pr.title}
        </T>
        <T variant="mono" color={theme.mut} numberOfLines={1} ellipsizeMode="middle">
          {`#${pr.number} · ${pr.base} ← ${pr.head}`}
        </T>
      </View>
      <View style={styles.tags}>
        {/* A tinted tag in the status's tone (#rrggbb + 12% alpha). */}
        <View style={[styles.tag, { backgroundColor: `${color}1F` }]}>
          <T variant="monoSm" color={color} testID="pr-status">
            {look.status}
          </T>
        </View>
        {look.settled ? null : (
          <View style={[styles.tag, { backgroundColor: theme.surface }]}>
            <T variant="monoSm" color={theme.mut}>
              {look.checks}
            </T>
          </View>
        )}
      </View>
      {pr.checks.items.length > 0 && !look.settled ? (
        <View testID="pr-checks">
          {pr.checks.items.map((c, i) => (
            <CheckRow key={`${c.workflow ?? ""}/${c.name}/${i}`} check={c} />
          ))}
        </View>
      ) : null}
      {error ? (
        <T color={theme.err} testID="pr-merge-error">
          {error}
        </T>
      ) : null}
      {look.settled ? (
        <>
          {canContinue ? (
            <>
              <T variant="callout" color={theme.mut} testID="pr-continue-line">
                {continueLine(pr)}
              </T>
              <Button
                tall
                kind="primary"
                label="Continue"
                icon={GitBranchPlus}
                loading={continuing}
                disabled={!connected || busy}
                onPress={() => void continueHere()}
                testID="pr-continue"
              />
            </>
          ) : null}
          {canArchive ? (
            <Button
              tall
              kind="secondary"
              label="Archive"
              icon={Archive}
              loading={archiving}
              disabled={!connected || busy}
              onPress={() => void archive()}
              testID="pr-archive"
            />
          ) : null}
        </>
      ) : (
        <>
          {conflicts ? (
            <ConflictBlock workspace_id={workspace_id} view={conflicts} hasPr connected={connected} hostName={hostName} />
          ) : null}
          {why ? (
            <T variant="callout" color={theme.mut} testID="pr-merge-reason">
              {why}
            </T>
          ) : null}
          {actions.merge ? (
            <>
              <T variant="callout" color={theme.mut} testID="pr-merge-note">
                {mergeNote(pr)}
              </T>
              <Button
                tall
                kind="done"
                label={`${COPY.merge} #${pr.number}`}
                icon={GitMerge}
                onPress={() => setConfirm("merge")}
                testID="pr-merge"
              />
            </>
          ) : null}
          {actions.fix ? (
            <Button tall kind="primary" label="Ask the agent to fix it" onPress={() => onAskFix(fixPrompt(pr))} testID="pr-fix" />
          ) : null}
          {actions.auto === "on" ? (
            <Button
              tall
              kind="secondary"
              label="Cancel auto-merge"
              icon={X}
              loading={merging}
              disabled={!connected}
              onPress={() => void setAuto(false)}
              testID="pr-auto-off"
            />
          ) : actions.auto === "offered" ? (
            <Button
              tall
              kind="secondary"
              label={pr.checks.pending > 0 ? "Auto-merge when checks pass" : "Auto-merge"}
              icon={GitMerge}
              disabled={!connected}
              onPress={() => setConfirm("auto")}
              testID="pr-auto"
            />
          ) : null}
        </>
      )}
      <Button tall kind="secondary" label="Open on GitHub" onPress={() => open(pr.url)} testID="pr-open" />
    </ScrollView>
  );
}

/**
 * The conflict line, its files and the resolve buttons. No confirm: the Host
 * checkpoints before the agent's turn, so the turn can be undone.
 */
function ConflictBlock({
  workspace_id,
  view,
  hasPr,
  connected,
  hostName,
}: {
  workspace_id: string;
  view: ConflictView;
  /** `Merge conflicts` stands where Merge was; without a PR, `Resolve conflicts`. */
  hasPr: boolean;
  connected: boolean;
  hostName: string;
}) {
  const theme = useTheme();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = view.resolve;
  const resolve = async (strategy?: ResolveStrategy) => {
    if (action?.state !== "ready") return;
    setStarting(true);
    setError(null);
    try {
      await currentHost.resolveConflicts(workspace_id, action.session_id, strategy);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e) {
      setError(resolveError(e, hostName));
    } finally {
      setStarting(false);
    }
  };
  const stop = async () => {
    if (action?.state !== "resolving") return;
    setError(null);
    try {
      await currentHost.cancel(action.session_id);
    } catch (e) {
      setError(stopResolveError(e, hostName));
    }
  };
  return (
    <>
      {view.line ? (
        <T variant="callout" color={theme.fg} testID="conflict-line">
          {view.line}
        </T>
      ) : null}
      {view.files.length > 0 ? (
        <ScrollView style={styles.files} accessibilityLabel="Conflicting files" testID="conflict-files">
          {view.files.map((f) => (
            <T key={f} variant="mono" color={theme.mut} numberOfLines={1} ellipsizeMode="middle" style={styles.file}>
              {f}
            </T>
          ))}
        </ScrollView>
      ) : null}
      {action?.state === "blocked" ? (
        <T variant="callout" color={theme.mut} testID="conflict-blocked">
          {action.reason}
        </T>
      ) : null}
      {error ? (
        <T color={theme.err} testID="conflict-error">
          {error}
        </T>
      ) : null}
      {action ? (
        <>
          <Button
            tall
            kind="primary"
            label={resolveLabel(action, hasPr)}
            icon={GitMerge}
            loading={starting}
            disabled={action.state !== "ready" || !connected}
            onPress={() => void resolve()}
            testID="conflict-resolve"
          />
          {action.state === "resolving" ? (
            <Button tall kind="secondary" label={COPY.cancel} disabled={!connected} onPress={() => void stop()} testID="conflict-cancel" />
          ) : (
            <Button
              tall
              kind="secondary"
              label="Rebase instead"
              disabled={action.state !== "ready" || !connected || starting}
              onPress={() => void resolve("rebase")}
              testID="conflict-rebase"
            />
          )}
        </>
      ) : null}
    </>
  );
}

function CheckRow({ check }: { check: PrCheckItem }) {
  const theme = useTheme();
  const [glyph, color, word] = CHECK_LOOK[check.state];
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${check.name}, ${check.state}`}
      disabled={!check.link}
      onPress={() => open(check.link)}
      style={({ pressed }) => [styles.check, { borderBottomColor: theme.line }, pressed && { backgroundColor: theme.surface }]}
    >
      <View style={styles.glyph}>
        {check.state === "pending" ? (
          <StatusDot state="work" />
        ) : (
          <T variant="mono" color={color(theme)}>
            {glyph}
          </T>
        )}
      </View>
      <View style={styles.flex}>
        <T variant="mono" numberOfLines={1}>
          {check.workflow ? `${check.workflow} / ${check.name}` : check.name}
        </T>
        <T variant="monoSm" color={theme.mut}>
          {word}
        </T>
      </View>
      {check.link ? <Icon icon={ChevronRight} color={theme.faint} size={14} /> : null}
    </Pressable>
  );
}

const PILL_DOT = 7;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pill: {
    height: 22,
    maxWidth: 220,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    borderRadius: radius.full,
  },
  pillDot: { width: PILL_DOT, height: PILL_DOT, borderRadius: PILL_DOT / 2 },
  pillText: { fontFamily: fonts.sansSemi, fontSize: 12, flexShrink: 1 },
  panel: { gap: space.md, padding: space.lg },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tag: { height: 22, borderRadius: radius.full, paddingHorizontal: space.sm, justifyContent: "center" },
  files: { maxHeight: 160 },
  file: { paddingVertical: space.xs },
  check: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingVertical: space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  glyph: { width: 16, alignItems: "center" },
});
