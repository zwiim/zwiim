// Workspace pieces shared by the Workspaces tab and New session. New
// workspace: a folder on the Mac (Browse Mac) or a GitHub project. New
// worktree, as Desktop opens one: a plain folder (or one with nothing
// committed) is made a repository first, asking before a large first commit.
// The workspace sheet holds a workspace's or a group's actions
// (WorkspaceActions: moving, renaming, Remove) and a workspace's removal; the
// folder stays.
//
// New session picks where it starts from the same workspaces as one tree
// (WorkspaceTree): each workspace a tile that opens to its worktrees and New
// worktree, under the same groups, so every choice is one sheet and a tap away.

import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import {
  hasCapability,
  largeFolderDetails,
  largeFolderText,
  selectSidebarTree,
  selectWorkspaceTree,
  type LargeFolderDetails,
  type WorkspaceInfo,
  type WorkspaceNode,
} from "@zwiim/sdk";
import { useCurrentHost, useHostState } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import {
  hasWorktreeLevel,
  noWorkspaceMatch,
  openTile,
  workspaceCounts,
  workspaceLabel,
  worktreeBase,
  worktreeChoices,
  worktreeError,
} from "../host/workspace";
import { pickerSections, workspaceSections } from "../host/layout";
import { currentHost } from "../services";
import { Button, Sheet, T } from "../ui/components";
import { ChevronDown, ChevronRight, Icon, Plus } from "../ui/icons";
import { fonts, radius, space, TAP, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { GithubProjects, NewWorkspaceChooser, useCanClone, useStartedClones } from "./github";
import { useHostName } from "./HostFrame";
import { RemoveWorkspace } from "./RemoveWorktree";
import { GroupActions, RepositoryActions, type GroupStep, type RepositoryStep } from "./WorkspaceActions";
import { COPY } from "../constants";

/** What the workspace sheet shows, opened from a Workspaces card or group header. */
export type Level =
  | { kind: "actions"; root_id: string; step: RepositoryStep }
  | { kind: "group"; group_id: string; step: GroupStep }
  | { kind: "remove"; root_id: string; back: Level | null };

/** The Host removes whole workspaces (`workspace.remove`). */
function useCanRemoveWorkspace(): boolean {
  const { view } = useCurrentHost();
  return hasCapability(view?.compat ?? null, "workspace.remove");
}

/** New workspace, as a button (the Workspaces tab's empty state). */
export function NewWorkspaceButton() {
  const add = useNewWorkspace();
  return (
    <>
      <Button kind="secondary" label={COPY.newWorkspace} onPress={add.start} testID="workspace-new" />
      {add.sheet}
    </>
  );
}

/** New workspace: the chooser (a folder on the Mac, or a GitHub project), or Browse Mac when the Host can't clone. */
export function useNewWorkspace(): { start(): void; sheet: ReactNode } {
  const nav = useRootNavigation();
  const canClone = useCanClone();
  const [level, setLevel] = useState<"new" | "github" | null>(null);
  const close = () => setLevel(null);
  // Close only if the sheet is still showing the New workspace flow; a sheet
  // reopened for something else since the clone started stays open.
  const started = useStartedClones(() => {
    if (level === "new" || level === "github") close();
  });
  const folder = () => {
    close();
    nav.navigate("BrowseMac");
  };
  const sheet = (
    <Sheet visible={level !== null} onClose={close}>
      {level === "new" ? (
        <NewWorkspaceChooser onFolder={folder} onGithub={() => setLevel("github")} />
      ) : level === "github" ? (
        <GithubProjects
          onBack={() => setLevel("new")}
          onOpen={(workspace_id) => {
            currentHost.chooseWorkspace(workspace_id);
            close();
          }}
          choose
          onStarted={started}
        />
      ) : null}
    </Sheet>
  );
  return { start: canClone ? () => setLevel("new") : folder, sheet };
}

/**
 * New worktree in a root, as Desktop opens one: a plain folder (or one with
 * nothing committed) is made a repository first; a large first commit is
 * asked about (`large`) and retried with `confirm`.
 */
export function useOpenWorktree(choose: boolean, onOpened: (worktree: WorkspaceInfo) => void) {
  const hostName = useHostName();
  const [creating, setCreating] = useState<string | null>(null);
  const [error, setError] = useState<{ root_id: string; text: string } | null>(null);
  const [large, setLarge] = useState<{ root: WorkspaceInfo; details: LargeFolderDetails } | null>(null);
  const open = async (root: WorkspaceInfo, allowLarge = false) => {
    setCreating(root.workspace_id);
    setError(null);
    try {
      const worktree = await currentHost.openWorktree(root.workspace_id, { choose, allowLarge });
      setLarge(null);
      onOpened(worktree);
    } catch (e) {
      const details = allowLarge ? null : largeFolderDetails(e);
      setLarge(details ? { root, details } : null);
      if (!details) setError({ root_id: root.workspace_id, text: worktreeError(e, root, hostName) });
    } finally {
      setCreating(null);
    }
  };
  return {
    open: (root: WorkspaceInfo) => void open(root),
    confirm: () => void (large && open(large.root, true)),
    cancel: () => setLarge(null),
    creating,
    error,
    large,
  };
}

/** Desktop's Large folder confirm, before the first commit of a plain folder. */
export function LargeFolder({
  root,
  details,
  adding,
  onCancel,
  onAdd,
}: {
  root: WorkspaceInfo;
  details: LargeFolderDetails;
  adding: boolean;
  onCancel(): void;
  onAdd(): void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.confirm} testID="worktree-large">
      <T variant="title">Large folder</T>
      <T color={theme.mut}>
        {workspaceLabel(root)} isn't a Git repository yet. Zwiim will commit{" "}
        <T color={theme.mut} style={styles.strong}>
          {largeFolderText(details)}
        </T>{" "}
        as "Initial Commit". Add it anyway?
      </T>
      <View style={styles.optionHead}>
        <View style={styles.flex}>
          <Button tall kind="secondary" label={COPY.cancel} disabled={adding} onPress={onCancel} testID="worktree-large-cancel" />
        </View>
        <View style={styles.flex}>
          <Button tall label="Add anyway" loading={adding} onPress={onAdd} testID="worktree-large-add" />
        </View>
      </View>
    </View>
  );
}

/**
 * A workspace's or a group's actions in a sheet (WorkspaceActions: moving,
 * renaming, and Remove), or a workspace's removal (RemoveWorkspace; the folder
 * stays). Back from the actions closes the sheet.
 */
export function WorkspaceSheet({ level, onLevel }: { level: Level | null; onLevel(level: Level | null): void }) {
  const canRemove = useCanRemoveWorkspace();
  const close = () => onLevel(null);
  return (
    <Sheet visible={level !== null} onClose={close}>
      {level?.kind === "actions" ? (
        <RepositoryActions
          root_id={level.root_id}
          step={level.step}
          canRemove={canRemove}
          onBack={close}
          onRemove={() => onLevel({ kind: "remove", root_id: level.root_id, back: { ...level, step: "menu" } })}
        />
      ) : level?.kind === "group" ? (
        <GroupActions group_id={level.group_id} step={level.step} onBack={close} />
      ) : level?.kind === "remove" ? (
        <RemoveRoot root_id={level.root_id} onDone={close} onCancel={() => onLevel(level.back)} />
      ) : null}
    </Sheet>
  );
}

/** A workspace's removal, in the sheet; nothing once the Host no longer lists it. */
function RemoveRoot({ root_id, onDone, onCancel }: { root_id: string; onDone(): void; onCancel(): void }) {
  const root = selectWorkspaceTree(useHostState()).find((n) => n.workspace.workspace_id === root_id)?.workspace;
  if (!root) return null;
  return <RemoveWorkspace workspace={root} onDone={onDone} onCancel={onCancel} />;
}

/**
 * Where a new session starts, as one tree: each workspace a tile that opens
 * to its worktrees (and New worktree), never its root. The tile holding
 * `selected` starts open, else the first. Choosing calls `onChoose`; it
 * doesn't change the chosen worktree. Without New workspace (switching only),
 * a workspace with no worktree isn't listed. With `onNoWorkspace`, a row above
 * the tree starts a chat that runs in no workspace (`noWorkspace`: it is chosen).
 */
export function WorkspaceTree({
  title = "Workspace",
  selected,
  onChoose,
  onNewWorkspace,
  onNoWorkspace,
  noWorkspace = false,
}: {
  title?: string;
  selected: string | null;
  onChoose(workspace_id: string): void;
  /** Without it the tree only switches: no New workspace, no New worktree. */
  onNewWorkspace?(): void;
  /** Offers No workspace: a chat that is moved into a worktree later. */
  onNoWorkspace?(): void;
  noWorkspace?: boolean;
}) {
  const theme = useTheme();
  const hostName = useHostName();
  const state = useHostState();
  const tree = selectWorkspaceTree(state);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([openTile(tree, selected)].filter((id) => id !== null)));
  // The chosen worktree stays: the new worktree is only this choice.
  const worktree = useOpenWorktree(false, (w) => onChoose(w.workspace_id));
  const sections = pickerSections(workspaceSections(selectSidebarTree(state), query), (n) => !!onNewWorkspace || hasWorktreeLevel(n));

  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  if (worktree.large) {
    return (
      <LargeFolder {...worktree.large} adding={worktree.creating !== null} onCancel={worktree.cancel} onAdd={worktree.confirm} />
    );
  }
  const creating = worktree.creating;
  const error = worktree.error;

  const tile = (node: WorkspaceNode) => {
    const w = node.workspace;
    const choices = worktreeChoices(tree, w.workspace_id);
    const holds = choices.some((c) => c.workspace.workspace_id === selected);
    const counts = workspaceCounts(node);
    const expanded = open.has(w.workspace_id);
    return (
      <View key={w.workspace_id}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => toggle(w.workspace_id)}
          style={({ pressed }) => [styles.option, pressed && { backgroundColor: theme.surface }]}
          testID={`tree-${w.workspace_id}`}
        >
          <View style={styles.optionHead}>
            <View style={styles.lead}>
              <Icon icon={expanded ? ChevronDown : ChevronRight} color={theme.mut} size={16} />
            </View>
            <T variant="headline" color={holds ? theme.accent : theme.fg} numberOfLines={1} style={styles.flex}>
              {workspaceLabel(w)}
            </T>
            {counts.length ? (
              <T variant="monoSm" color={theme.mut}>
                {counts.join(" · ")}
              </T>
            ) : null}
          </View>
          {w.display_path ? (
            <T variant="monoSm" color={theme.mut} numberOfLines={1} ellipsizeMode="head" style={styles.treeIndent}>
              {w.display_path}
            </T>
          ) : null}
        </Pressable>
        {expanded ? (
          <View style={[styles.branch, { borderLeftColor: theme.line }]}>
            {choices.map((child) => {
              const c = child.workspace;
              const on = c.workspace_id === selected;
              const base = worktreeBase(c);
              return (
                <Pressable
                  key={c.workspace_id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => onChoose(c.workspace_id)}
                  style={({ pressed }) => [styles.leaf, (on || pressed) && { backgroundColor: theme.surface }]}
                  testID={`tree-leaf-${c.workspace_id}`}
                >
                  <View style={styles.optionHead}>
                    <View style={[styles.dot, { backgroundColor: on ? theme.accent : "transparent" }]} />
                    <T variant="mono" color={on ? theme.accent : theme.fg} numberOfLines={1} style={styles.flex}>
                      ⎇ {c.branch ?? workspaceLabel(c)}
                    </T>
                    {child.working ? (
                      <T variant="monoSm" color={theme.mut}>
                        {child.working} working
                      </T>
                    ) : null}
                  </View>
                  {base ? (
                    <T variant="monoSm" color={theme.mut} numberOfLines={1} style={styles.indent}>
                      from {base}
                    </T>
                  ) : null}
                </Pressable>
              );
            })}
            {onNewWorkspace ? (
              <Pressable
                accessibilityRole="button"
                disabled={creating !== null}
                onPress={() => worktree.open(w)}
                style={({ pressed }) => [styles.leaf, pressed && { backgroundColor: theme.surface }]}
                testID={`tree-new-worktree-${w.workspace_id}`}
              >
                <View style={styles.optionHead}>
                  <Icon icon={Plus} color={creating === w.workspace_id ? theme.faint : theme.accent} size={16} />
                  <T variant="headline" color={creating === w.workspace_id ? theme.faint : theme.accent}>
                    {creating === w.workspace_id ? "Creating worktree…" : COPY.newWorktree}
                  </T>
                </View>
              </Pressable>
            ) : null}
            {error?.root_id === w.workspace_id ? (
              <T color={theme.err} style={styles.leafNote} testID="tree-worktree-error">
                {error.text}
              </T>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };
  return (
    <>
      <View style={styles.head}>
        <T variant="title" style={styles.flex}>
          {title}
        </T>
        {onNewWorkspace ? <Button kind="secondary" label={COPY.newWorkspace} onPress={onNewWorkspace} testID="tree-workspace-new" /> : null}
      </View>
      {tree.length > 1 ? (
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={COPY.searchWorkspaces}
          placeholderTextColor={theme.faint}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={[type.body, styles.search, { color: theme.fg, backgroundColor: theme.surface }]}
          accessibilityLabel={COPY.searchWorkspaces}
          testID="tree-search"
        />
      ) : null}
      <ScrollView keyboardShouldPersistTaps="handled">
        {onNoWorkspace && !query.trim() ? (
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: noWorkspace }}
            onPress={onNoWorkspace}
            style={({ pressed }) => [styles.option, (noWorkspace || pressed) && { backgroundColor: theme.surface }]}
            testID="tree-no-workspace"
          >
            <View style={styles.optionHead}>
              <View style={[styles.dot, { backgroundColor: noWorkspace ? theme.accent : "transparent" }]} />
              <T variant="headline" color={noWorkspace ? theme.accent : theme.fg} style={styles.flex}>
                {COPY.noWorkspace}
              </T>
            </View>
            <T variant="callout" color={theme.mut} style={styles.indent}>
              {COPY.chatSub}
            </T>
          </Pressable>
        ) : null}
        {sections.length === 0 ? (
          <T color={theme.mut} style={styles.none}>
            {query.trim()
              ? noWorkspaceMatch(query)
              : onNewWorkspace
                ? `No workspaces on ${hostName} yet. Add a folder with New workspace.`
                : `No worktrees on ${hostName} yet.`}
          </T>
        ) : null}
        {sections.map((entry) =>
          entry.kind === "repo" ? (
            tile(entry.node)
          ) : (
            <View key={entry.group.group_id} testID={`tree-group-${entry.group.group_id}`}>
              <T variant="headline" color={theme.mut} numberOfLines={1} style={styles.groupLabel}>
                {entry.group.name}
              </T>
              <View style={[styles.branch, { borderLeftColor: theme.line }]}>{entry.repos.map(tile)}</View>
            </View>
          ),
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", gap: space.sm },
  search: { height: TAP, borderRadius: radius.md, paddingHorizontal: space.md },
  none: { paddingVertical: space.md },
  option: { minHeight: 52, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.xxs, justifyContent: "center" },
  optionHead: { flexDirection: "row", alignItems: "center", gap: space.sm },
  dot: { width: 8, height: 8, borderRadius: radius.full },
  indent: { paddingLeft: space.lg },
  // The tree: a tile's lead (chevron or dot) is 16 wide; its children hang on a line under it.
  lead: { width: 16, alignItems: "center" },
  treeIndent: { paddingLeft: 16 + space.sm },
  branch: { marginLeft: space.md + space.sm, paddingLeft: space.xs, borderLeftWidth: StyleSheet.hairlineWidth },
  leaf: { minHeight: TAP, borderRadius: radius.md, paddingHorizontal: space.sm, paddingVertical: space.xs, gap: space.xxs, justifyContent: "center" },
  groupLabel: { paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: space.xxs },
  leafNote: { paddingHorizontal: space.sm, paddingVertical: space.xs },
  confirm: { gap: space.sm },
  strong: { fontFamily: fonts.sansSemi },
});
