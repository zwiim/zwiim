// The Workspaces tab (DESIGN.md, Screen 6): one card per workspace, in
// Desktop's order and groups, its worktrees hanging under it as a tree. A
// worktree row says, in one line, what waits on you there, what an agent is
// doing, or its sessions, changes and PR, with a dot per session. Tapping it
// opens its most recent session with the drawer on Changes, or the empty
// worktree screen. `+` adds a workspace; a card's `⋯` (or a long-press) keeps
// the workspace sheet's actions; a long-press on a worktree archives it.
// Search filters workspace and worktree names on the phone.

import { memo, useMemo, useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { conflictView, hasCapability, selectSidebarTree, selectWorkspaceTree, type SidebarEntry, type WorkspaceInfo, type WorkspaceNode } from "@zwiim/sdk";
import { useCurrentHost, useHostState } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import { workspaceSections } from "../host/layout";
import { contextLabel, findWorkspaces, noWorkspaceMatch, workspaceLabel } from "../host/workspace";
import { sessionLook } from "../sessions/model";
import { sessionCount, sessionToOpen, worktreeDots, worktreeSessions, worktreeStatus } from "../sessions/worktree";
import { currentHost } from "../services";
import { EmptyState, Sheet, StatusDot, T } from "../ui/components";
import { ChevronDown, ChevronRight, Ellipsis, GitBranch, Icon, Plus } from "../ui/icons";
import { fonts, radius, space, TAP, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { useChanges } from "./FilesScreens";
import { CloneCards, useStartedClones } from "./github";
import { ConnectingPlaceholder, HostFrame, useHostName } from "./HostFrame";
import { RemoveWorktree } from "./RemoveWorktree";
import { LargeFolder, NewWorkspaceButton, useNewWorkspace, useOpenWorktree, WorkspaceSheet, type Level } from "./workspaces";
import { COPY } from "../constants";

export function WorkspacesTab() {
  const theme = useTheme();
  const state = useHostState();
  const name = useHostName();
  const { view, foldedGroups } = useCurrentHost();
  const add = useNewWorkspace();
  const started = useStartedClones(() => {});
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level | null>(null);
  const [removing, setRemoving] = useState<WorkspaceInfo | null>(null);
  const compat = view?.compat ?? null;
  const canArrange = hasCapability(compat, "workspace.layout") && !!state.layout;
  const canRemove = hasCapability(compat, "workspace.remove");
  // A card's actions: moving and Remove where the Host keeps a layout, else Remove alone.
  const actions = canArrange || canRemove
    ? (root_id: string) =>
        setLevel(canArrange ? { kind: "actions", root_id, step: "menu" } : { kind: "remove", root_id, back: null })
    : null;
  const worktreeName = (w: WorkspaceInfo) => contextLabel(state.workspaces, w.workspace_id)?.worktree ?? workspaceLabel(w);
  const searching = query.trim() !== "";
  const sections = useMemo<SidebarEntry[]>(
    () =>
      searching
        ? findWorkspaces(selectWorkspaceTree(state), query, worktreeName).map((node) => ({ kind: "repo", node }))
        : workspaceSections(selectSidebarTree(state), ""),
    [state.workspaces, state.layout, state.sessionsByWorkspace, state.sessions, query],
  );

  const card = (node: WorkspaceNode) => (
    <WorkspaceCard
      key={node.workspace.workspace_id}
      node={findWorkspaces([node], "", worktreeName)[0] ?? node}
      onActions={actions}
      onRemoveWorktree={setRemoving}
    />
  );
  const group = ({ group, repos }: Extract<SidebarEntry, { kind: "group" }>) => {
    const folded = foldedGroups.includes(group.group_id);
    return (
      <View key={group.group_id}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !folded }}
          onPress={() => currentHost.foldGroup(group.group_id, !folded)}
          onLongPress={canArrange ? () => setLevel({ kind: "group", group_id: group.group_id, step: "menu" }) : undefined}
          accessibilityActions={canArrange ? [{ name: "actions", label: `${group.name} actions` }] : []}
          onAccessibilityAction={(e) => {
            if (e.nativeEvent.actionName === "actions") setLevel({ kind: "group", group_id: group.group_id, step: "menu" });
          }}
          style={styles.groupHead}
          testID={`group-${group.group_id}`}
        >
          <Icon icon={folded ? ChevronRight : ChevronDown} color={theme.mut} size={16} />
          <T variant="caption" color={theme.mut} numberOfLines={1} style={styles.flex}>
            {group.name}
          </T>
          <T variant="monoSm" color={theme.mut}>
            {repos.length}
          </T>
        </Pressable>
        {folded ? null : repos.map(card)}
      </View>
    );
  };

  let body;
  if (state.workspaces === null) body = <ConnectingPlaceholder loads="workspaces" />;
  else if (!state.workspaces.some((w) => w.kind === "root" && !w.removed)) {
    body = (
      <EmptyState
        glyph="/"
        title={COPY.noWorkspaces}
        body={`Add a folder on ${name} to work in it from here.`}
        action={<NewWorkspaceButton />}
      />
    );
  } else {
    body = (
      <>
        <CloneCards onStarted={started} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={COPY.findWorkspace}
          placeholderTextColor={theme.faint}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={[type.body, styles.search, { color: theme.fg, backgroundColor: theme.surface }]}
          accessibilityLabel={COPY.findWorkspace}
          testID="workspaces-search"
        />
        {sections.length === 0 ? (
          <T color={theme.mut} style={styles.none}>
            {noWorkspaceMatch(query)}
          </T>
        ) : null}
        {sections.map((e) => (e.kind === "repo" ? card(e.node) : group(e)))}
      </>
    );
  }

  const accessory = (
    <Pressable accessibilityRole="button" accessibilityLabel={COPY.newWorkspace} onPress={add.start} style={styles.add} testID="workspaces-new">
      <Icon icon={Plus} color={theme.fg} size={24} />
    </Pressable>
  );
  return (
    <HostFrame title={COPY.tabWorkspaces} accessory={accessory} loads="workspaces">
      {body}
      {add.sheet}
      <WorkspaceSheet level={level} onLevel={setLevel} />
      <Sheet visible={removing !== null} onClose={() => setRemoving(null)}>
        {removing ? <RemoveWorktree worktree={removing} onDone={() => setRemoving(null)} onCancel={() => setRemoving(null)} /> : null}
      </Sheet>
    </HostFrame>
  );
}

/** A workspace: its letter, name and path, its worktrees, and New worktree. */
function WorkspaceCard({
  node,
  onActions,
  onRemoveWorktree,
}: {
  node: WorkspaceNode;
  onActions: ((root_id: string) => void) | null;
  onRemoveWorktree(worktree: WorkspaceInfo): void;
}) {
  const theme = useTheme();
  const nav = useRootNavigation();
  const w = node.workspace;
  const label = workspaceLabel(w);
  // A new worktree opens on its empty screen, its tools and Start a session here.
  const worktree = useOpenWorktree(true, (made) => nav.navigate("Worktree", { workspace_id: made.workspace_id }));
  const more = onActions ? () => onActions(w.workspace_id) : undefined;
  return (
    <View style={[styles.card, { backgroundColor: theme.surface }]} testID={`workspace-card-${w.workspace_id}`}>
      {/* Not one element: screen readers reach the name and `⋯` separately (long-press is a sighted shortcut). */}
      <Pressable onLongPress={more} style={styles.cardHead} accessible={false}>
        {/* The tree's trunk starts behind the mark and runs down to the first worktree. */}
        {node.worktrees.length ? <View style={[styles.trunk, styles.trunkStart, { backgroundColor: theme.faint }]} /> : null}
        <View style={[styles.mark, { backgroundColor: theme.raised }]}>
          <T variant="headline" color={theme.mut}>
            {label.slice(0, 1).toUpperCase()}
          </T>
        </View>
        <View style={styles.flex}>
          <T variant="headline" numberOfLines={1} accessibilityRole="header">
            {label}
          </T>
          {w.display_path ? (
            <T variant="monoSm" color={theme.mut} numberOfLines={1} ellipsizeMode="head">
              {w.display_path}
            </T>
          ) : null}
        </View>
        {more ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${label} actions`}
            onPress={more}
            hitSlop={8}
            style={styles.more}
            testID={`workspace-more-${w.workspace_id}`}
          >
            <Icon icon={Ellipsis} color={theme.mut} size={20} />
          </Pressable>
        ) : null}
      </Pressable>
      {node.worktrees.map((t, i) => (
        <WorktreeRow
          key={t.workspace.workspace_id}
          worktree={t.workspace}
          last={i === node.worktrees.length - 1}
          onRemove={onRemoveWorktree}
        />
      ))}
      {worktree.large ? (
        <View style={styles.inset}>
          <LargeFolder {...worktree.large} adding={worktree.creating !== null} onCancel={worktree.cancel} onAdd={worktree.confirm} />
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          disabled={worktree.creating !== null}
          onPress={() => worktree.open(w)}
          style={({ pressed }) => [styles.row, styles.rowLine, { borderTopColor: theme.line }, pressed && { backgroundColor: theme.raised }]}
          testID={`workspace-new-worktree-${w.workspace_id}`}
        >
          <Icon icon={Plus} color={theme.mut} size={16} />
          <T color={theme.mut} style={styles.flex}>
            {worktree.creating === w.workspace_id ? "Creating worktree…" : COPY.newWorktree}
          </T>
        </Pressable>
      )}
      {worktree.error ? (
        <T color={theme.err} style={styles.inset} testID="workspace-worktree-error">
          {worktree.error.text}
        </T>
      ) : null}
    </View>
  );
}

/**
 * One worktree: its name, one status line and a dot per session, on the card's tree (the last one's trunk ends at
 * its elbow). Memoized: rows re-read only their own changes.
 */
const WorktreeRow = memo(function WorktreeRow({
  worktree,
  last,
  onRemove,
}: {
  worktree: WorkspaceInfo;
  last: boolean;
  onRemove(w: WorkspaceInfo): void;
}) {
  const theme = useTheme();
  const nav = useRootNavigation();
  const state = useHostState();
  const id = worktree.workspace_id;
  const changes = useChanges(worktree);
  const sessions = useMemo(
    () => worktreeSessions(state, id, currentHost.requestSeenAt)?.sessions ?? [],
    [state.workspaces, state.sessionsByWorkspace, state.sessions, id],
  );
  const name = contextLabel(state.workspaces, id)?.worktree ?? workspaceLabel(worktree);
  const pr = state.prs[id]?.pr?.number ?? null;
  const conflicts = conflictView(state, id, null)?.line != null;
  const status = worktreeStatus(sessions, changes.data?.items.length ?? null, pr, conflicts);
  const tone = { need: theme.needText, work: theme.fg, mut: theme.mut }[status.tone];
  const open = () => {
    currentHost.chooseWorkspace(id);
    const session_id = sessionToOpen(sessions, currentHost.lastSession(id));
    if (session_id) nav.navigate("Session", { session_id });
    else nav.navigate("Worktree", { workspace_id: id });
  };
  const count = sessionCount(sessions.length);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}. ${status.text}. ${count}`}
      accessibilityActions={[{ name: "archive", label: `Archive ${name}` }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "archive") onRemove(worktree);
      }}
      onPress={open}
      onLongPress={() => onRemove(worktree)}
      style={({ pressed }) => pressed && { backgroundColor: theme.raised }}
      testID={`worktree-row-${id}`}
    >
      <View style={[styles.trunk, last && styles.trunkEnd, { backgroundColor: theme.faint }]} />
      <View style={[styles.elbow, { backgroundColor: theme.faint }]} />
      <View style={[styles.row, styles.rowLine, styles.leaf, { borderTopColor: theme.line }]}>
        <Icon icon={GitBranch} color={theme.mut} size={15} />
        <View style={styles.flex}>
          <T numberOfLines={1} style={styles.name}>
            {name}
          </T>
          <T variant="callout" color={tone} numberOfLines={1}>
            {status.text}
          </T>
        </View>
        <View style={styles.dots}>
          {worktreeDots(sessions).map((s) => (
            <StatusDot key={s.session_id} state={sessionLook(s.state).dot} />
          ))}
        </View>
        <Icon icon={ChevronRight} color={theme.faint} size={18} />
      </View>
    </Pressable>
  );
});

const MARK = 38;
// The tree: a hairline trunk down from the mark's middle, an elbow into each worktree, whose row starts under the
// workspace's name. Lines are placed in percent of the row, so they follow its height at any text size.
const TRUNK = space.lg + MARK / 2;
const INDENT = space.lg + MARK + space.md;

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  add: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center" },
  search: { marginHorizontal: space.md, marginBottom: space.md, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: TAP },
  none: { paddingHorizontal: space.lg, paddingVertical: space.md },
  groupHead: { flexDirection: "row", alignItems: "center", gap: space.xs, minHeight: TAP, paddingHorizontal: space.lg },
  card: { marginHorizontal: space.md, marginBottom: space.md, borderRadius: radius.sheet, overflow: "hidden" },
  cardHead: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  mark: { width: MARK, height: MARK, borderRadius: radius.lg, alignItems: "center", justifyContent: "center" },
  more: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center", marginRight: -space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52, paddingVertical: space.sm, paddingHorizontal: space.lg },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth },
  leaf: { marginLeft: INDENT, paddingLeft: 0 },
  trunk: { position: "absolute", left: TRUNK, top: 0, bottom: 0, width: StyleSheet.hairlineWidth },
  trunkStart: { top: "50%" },
  trunkEnd: { bottom: "50%" },
  elbow: { position: "absolute", left: TRUNK, top: "50%", width: INDENT - TRUNK - space.xs, height: StyleSheet.hairlineWidth },
  name: { fontFamily: fonts.sansMedium },
  dots: { flexDirection: "row", gap: space.xs },
  inset: { paddingHorizontal: space.lg, paddingBottom: space.md },
});
