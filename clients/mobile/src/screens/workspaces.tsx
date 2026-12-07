// Where Files works, picked under its title (DESIGN.md, Workspace context):
// two chips naming the workspace and the worktree, each opening one level of
// the workspace sheet. Level one lists the host's workspaces (search, and New
// workspace to browse the Mac); level two lists a workspace's worktrees (and
// New worktree). Never the root itself: the Host runs sessions and terminals
// only in worktrees. Choosing a row selects it; a worktree's Archive asks the
// Host to remove it (RemoveWorktree). A workspace with no worktree opens
// straight into a new one, as Desktop's click does: a plain folder (or one
// with nothing committed) is made a repository first, asking before a large
// first commit. Level one shows the Host's groups; long-pressing a row or a
// group header opens its actions (WorkspaceActions: moving, and Remove). A
// Host from before groups long-presses straight to RemoveWorkspace. Remove
// workspace at level two does the same; the folder stays.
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
  stepTarget,
  type LargeFolderDetails,
  type LayoutRef,
  type SidebarEntry,
  type WorkspaceInfo,
  type WorkspaceNode,
} from "@zwiim/sdk";
import { useCurrentHost, useHostState, useWorkspace } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import {
  contextLabel,
  hasWorktreeLevel,
  openTile,
  rootIdOf,
  workspaceCounts,
  workspaceLabel,
  worktreeBase,
  worktreeChoices,
  worktreeError,
} from "../host/workspace";
import { pickerSections, workspaceSections } from "../host/layout";
import { prBadge } from "../host/pr";
import { currentHost } from "../services";
import { Button, Chip, Sheet, T } from "../ui/components";
import { ChevronDown, ChevronLeft, ChevronRight, Icon, Plus } from "../ui/icons";
import { fonts, radius, space, type } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { CloneCards, GithubProjects, NewWorkspaceChooser, useCanClone, useStartedClones } from "./github";
import { useHostName } from "./HostFrame";
import { toneColor } from "./PrPanel";
import { RemoveWorkspace, RemoveWorktree } from "./RemoveWorktree";
import { Failure, GroupActions, moveStep, RepositoryActions, useLayoutWrite, type GroupStep, type RepositoryStep } from "./WorkspaceActions";
import { COPY } from "../constants";

export type Level =
  | { kind: "workspaces" }
  | { kind: "new" }
  | { kind: "github" }
  | { kind: "worktrees"; root_id: string; fromList: boolean }
  | { kind: "actions"; root_id: string; step: RepositoryStep }
  | { kind: "group"; group_id: string; step: GroupStep }
  | { kind: "remove"; root_id: string; back: Level | null };

/** The Host removes whole workspaces (`workspace.remove`). */
function useCanRemoveWorkspace(): boolean {
  const { view } = useCurrentHost();
  return hasCapability(view?.compat ?? null, "workspace.remove");
}

/** The Host keeps a workspace layout (`workspace.layout`). */
function useCanArrange(): boolean {
  const { view } = useCurrentHost();
  return hasCapability(view?.compat ?? null, "workspace.layout");
}

/** `[ zwiim ▾ ]  [ ⎇ fix-auth ▾ ]` for the selected worktree. */
export function ContextBar() {
  const current = useWorkspace();
  const { workspaces, prs } = useHostState();
  const theme = useTheme();
  const [level, setLevel] = useState<Level | null>(null);
  if (!current) return null;
  const pr = prBadge(prs[current.workspace_id]);
  const label = contextLabel(workspaces, current.workspace_id);
  const root_id = rootIdOf(current);
  return (
    <View style={styles.bar}>
      <Chip large label={label?.workspace ?? workspaceLabel(current)} onPress={() => setLevel({ kind: "workspaces" })} testID="workspace-chip" />
      {label?.worktree != null ? (
        <Chip
          large
          glyph="⎇"
          label={label.worktree}
          badge={pr ? { text: pr.text, color: toneColor(pr.tone, theme) } : undefined}
          onPress={() => setLevel({ kind: "worktrees", root_id, fromList: false })}
          testID="worktree-chip"
        />
      ) : null}
      <WorkspaceSheet level={level} onLevel={setLevel} selected={current} />
    </View>
  );
}

/** New workspace from the Files tab: a folder on the Mac, or a GitHub project. */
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

/** New worktree from the Files tab while none is open: the workspace sheet, where tapping a workspace opens one. */
export function NewWorktreeButton() {
  const [level, setLevel] = useState<Level | null>(null);
  return (
    <>
      <Button kind="secondary" label={COPY.newWorktree} onPress={() => setLevel({ kind: "workspaces" })} testID="worktree-open" />
      <WorkspaceSheet level={level} onLevel={setLevel} selected={null} />
    </>
  );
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
 * The workspace sheet at `level`. `back`: where Back from a workspace's or a
 * group's actions goes; null closes the sheet (the Workspaces tab opens them
 * straight from a card).
 */
export function WorkspaceSheet({
  level,
  onLevel,
  selected,
  back = { kind: "workspaces" },
}: {
  level: Level | null;
  onLevel(level: Level | null): void;
  selected: WorkspaceInfo | null;
  back?: Level | null;
}) {
  const nav = useRootNavigation();
  const canClone = useCanClone();
  const canRemove = useCanRemoveWorkspace();
  const close = () => onLevel(null);
  // CurrentHost selects a done clone's worktree; close only if the sheet is
  // still showing the New workspace flow (not reopened for something else).
  const started = useStartedClones(() => {
    if (level?.kind === "new" || level?.kind === "github") close();
  });
  const folder = () => {
    close();
    nav.navigate("BrowseMac");
  };
  return (
    <Sheet visible={level !== null} onClose={close}>
      {level?.kind === "workspaces" ? (
        <Workspaces
          selected={selected}
          onRoot={(root_id) => onLevel({ kind: "worktrees", root_id, fromList: true })}
          onRemove={(root_id) => onLevel({ kind: "remove", root_id, back: level })}
          onActions={(root_id, step) => onLevel({ kind: "actions", root_id, step })}
          onGroup={(group_id, step) => onLevel({ kind: "group", group_id, step })}
          onNew={canClone ? () => onLevel({ kind: "new" }) : folder}
          onStarted={started}
          onClose={close}
        />
      ) : level?.kind === "new" ? (
        <NewWorkspaceChooser onFolder={folder} onGithub={() => onLevel({ kind: "github" })} />
      ) : level?.kind === "github" ? (
        <GithubProjects
          onBack={() => onLevel({ kind: "new" })}
          onOpen={(root_id) => onLevel({ kind: "worktrees", root_id, fromList: true })}
          choose
          onStarted={started}
        />
      ) : level?.kind === "worktrees" ? (
        <Worktrees
          root_id={level.root_id}
          selected={selected}
          onBack={level.fromList ? () => onLevel({ kind: "workspaces" }) : undefined}
          onRemove={() => onLevel({ kind: "remove", root_id: level.root_id, back: level })}
          onClose={close}
        />
      ) : level?.kind === "actions" ? (
        <RepositoryActions
          root_id={level.root_id}
          step={level.step}
          canRemove={canRemove}
          onBack={() => onLevel(back)}
          onRemove={() => onLevel({ kind: "remove", root_id: level.root_id, back: { ...level, step: "menu" } })}
        />
      ) : level?.kind === "group" ? (
        <GroupActions group_id={level.group_id} step={level.step} onBack={() => onLevel(back)} />
      ) : level?.kind === "remove" ? (
        <RemoveRoot root_id={level.root_id} onDone={close} onCancel={() => onLevel(level.back)} />
      ) : null}
    </Sheet>
  );
}

function useTree(): WorkspaceNode[] {
  return selectWorkspaceTree(useHostState());
}

/** A workspace's removal, in the sheet; nothing once the Host no longer lists it. */
function RemoveRoot({ root_id, onDone, onCancel }: { root_id: string; onDone(): void; onCancel(): void }) {
  const root = useTree().find((n) => n.workspace.workspace_id === root_id)?.workspace;
  if (!root) return null;
  return <RemoveWorkspace workspace={root} onDone={onDone} onCancel={onCancel} />;
}

/** Level one: the host's workspaces in their groups, searchable. Long-press opens a row's actions. */
function Workspaces({
  selected,
  onRoot,
  onRemove,
  onActions,
  onGroup,
  onNew,
  onStarted,
  onClose,
}: {
  selected: WorkspaceInfo | null;
  onRoot(root_id: string): void;
  onRemove(root_id: string): void;
  onActions(root_id: string, step: RepositoryStep): void;
  onGroup(group_id: string, step: GroupStep): void;
  onNew(): void;
  onStarted(clone_id: string): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const state = useHostState();
  const { foldedGroups } = useCurrentHost();
  const canRemove = useCanRemoveWorkspace();
  const canArrange = useCanArrange();
  const arrange = useLayoutWrite();
  const [query, setQuery] = useState("");
  const sections = workspaceSections(selectSidebarTree(state), query);
  const selectedRoot = selected ? rootIdOf(selected) : null;
  const worktree = useOpenWorktree(true, onClose);
  if (worktree.large) {
    return (
      <LargeFolder
        {...worktree.large}
        adding={worktree.creating !== null}
        onCancel={worktree.cancel}
        onAdd={worktree.confirm}
      />
    );
  }
  // Arranging is the Host's layout, and search stays flat: no moves there.
  const layout = canArrange && !query.trim() ? state.layout : null;
  const stepActions = (ref: LayoutRef) =>
    layout
      ? [
          ...(stepTarget(layout, ref, -1) ? [{ name: "up", label: "Move up" }] : []),
          ...(stepTarget(layout, ref, 1) ? [{ name: "down", label: "Move down" }] : []),
        ]
      : [];
  const step = (ref: LayoutRef, action: string) => {
    if (layout && (action === "up" || action === "down")) moveStep(ref, action === "up" ? -1 : 1, arrange);
  };
  const row = (node: WorkspaceNode) => {
    const w = node.workspace;
    const on = w.workspace_id === selectedRoot;
    const counts = workspaceCounts(node);
    const creating = worktree.creating === w.workspace_id;
    const ref: LayoutRef = { kind: "workspace", id: w.workspace_id };
    // One with worktrees opens them; one with none opens a new one.
    const press = hasWorktreeLevel(node) ? () => onRoot(w.workspace_id) : () => worktree.open(w);
    return (
      <Pressable
        key={w.workspace_id}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityActions={[
          ...(layout ? [{ name: "move", label: COPY.moveToGroup }, ...stepActions(ref)] : []),
          ...(canRemove ? [{ name: "remove", label: "Remove workspace" }] : []),
        ]}
        onAccessibilityAction={(e) => {
          const action = e.nativeEvent.actionName;
          if (action === "move") onActions(w.workspace_id, "move");
          if (action === "remove") onRemove(w.workspace_id);
          step(ref, action);
        }}
        disabled={worktree.creating !== null}
        onPress={press}
        onLongPress={layout ? () => onActions(w.workspace_id, "menu") : canRemove ? () => onRemove(w.workspace_id) : undefined}
        style={({ pressed }) => [styles.option, (on || pressed) && { backgroundColor: theme.surface }]}
        testID={`workspace-${w.workspace_id}`}
      >
        <View style={styles.optionHead}>
          <View style={[styles.dot, { backgroundColor: on ? theme.accent : "transparent" }]} />
          <T variant="headline" color={on ? theme.accent : theme.fg} numberOfLines={1} style={styles.flex}>
            {workspaceLabel(w)}
          </T>
          {creating ? (
            <T variant="monoSm" color={theme.mut}>
              Creating worktree…
            </T>
          ) : counts.length ? (
            <T variant="monoSm" color={theme.mut}>
              {counts.join(" · ")}
            </T>
          ) : null}
        </View>
        {w.display_path ? (
          <T variant="monoSm" color={theme.mut} numberOfLines={1} ellipsizeMode="head" style={styles.indent}>
            {w.display_path}
          </T>
        ) : null}
        {worktree.error?.root_id === w.workspace_id ? (
          <T color={theme.err} style={styles.indent} testID="workspace-worktree-error">
            {worktree.error.text}
          </T>
        ) : null}
      </Pressable>
    );
  };
  const group = ({ group, repos, working }: Extract<SidebarEntry, { kind: "group" }>) => {
    const id = group.group_id;
    const ref: LayoutRef = { kind: "group", id };
    const folded = foldedGroups.includes(id);
    const holds = repos.some((n) => n.workspace.workspace_id === selectedRoot);
    return (
      <View key={id}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !folded }}
          accessibilityActions={
            layout ? [{ name: "rename", label: COPY.rename }, ...stepActions(ref), { name: "delete", label: "Delete group" }] : []
          }
          onAccessibilityAction={(e) => {
            const action = e.nativeEvent.actionName;
            if (action === "rename" || action === "delete") onGroup(id, action);
            step(ref, action);
          }}
          onPress={() => currentHost.foldGroup(id, !folded)}
          onLongPress={layout ? () => onGroup(id, "menu") : undefined}
          style={({ pressed }) => [styles.option, pressed && { backgroundColor: theme.surface }]}
          testID={`group-${id}`}
        >
          <View style={styles.optionHead}>
            <View style={styles.lead}>
              <Icon icon={folded ? ChevronRight : ChevronDown} color={theme.mut} size={16} />
            </View>
            <T variant="headline" color={theme.mut} numberOfLines={1} style={styles.flex}>
              {group.name}
            </T>
            {folded && holds ? <View style={[styles.dot, { backgroundColor: theme.accent }]} /> : null}
            {folded && working ? (
              <T variant="monoSm" color={theme.mut}>
                {working} working
              </T>
            ) : null}
            <T variant="monoSm" color={theme.mut}>
              {repos.length}
            </T>
          </View>
        </Pressable>
        {folded ? null : (
          <View style={[styles.branch, { borderLeftColor: theme.line }]}>
            {repos.length ? (
              repos.map(row)
            ) : (
              <T color={theme.mut} style={styles.groupNote}>
                No workspaces in this group
              </T>
            )}
          </View>
        )}
      </View>
    );
  };
  return (
    <>
      <View style={styles.head}>
        <T variant="title" style={styles.flex}>
          Workspaces
        </T>
        <Button kind="secondary" label={COPY.newWorkspace} onPress={onNew} testID="sheet-workspace-new" />
      </View>
      <CloneCards onStarted={onStarted} />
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
        testID="workspace-search"
      />
      <Failure text={arrange.error} />
      <ScrollView keyboardShouldPersistTaps="handled">
        {sections.length === 0 ? (
          <T color={theme.mut} style={styles.none}>
            No workspace matches “{query.trim()}”.
          </T>
        ) : null}
        {sections.map((entry) => (entry.kind === "repo" ? row(entry.node) : group(entry)))}
      </ScrollView>
    </>
  );
}

/** Level two: a workspace's worktrees, and New worktree. */
function Worktrees({
  root_id,
  selected,
  onBack,
  onRemove,
  onClose,
}: {
  root_id: string;
  selected: WorkspaceInfo | null;
  onBack?: () => void;
  onRemove(): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const tree = useTree();
  const canRemove = useCanRemoveWorkspace();
  const [removing, setRemoving] = useState<WorkspaceInfo | null>(null);
  const worktree = useOpenWorktree(true, onClose);
  const choices = worktreeChoices(tree, root_id);
  const root = tree.find((n) => n.workspace.workspace_id === root_id)?.workspace;
  if (!root) return null;
  if (removing) return <RemoveWorktree worktree={removing} onDone={onClose} onCancel={() => setRemoving(null)} />;
  if (worktree.large) {
    return (
      <LargeFolder {...worktree.large} adding={worktree.creating !== null} onCancel={worktree.cancel} onAdd={worktree.confirm} />
    );
  }
  const choose = (id: string) => {
    currentHost.chooseWorkspace(id);
    onClose();
  };
  return (
    <>
      <View style={styles.head}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Workspaces" onPress={onBack} hitSlop={8} testID="worktrees-back">
            <Icon icon={ChevronLeft} color={theme.fg} size={24} />
          </Pressable>
        ) : null}
        <T variant="title" numberOfLines={1} style={styles.flex}>
          {workspaceLabel(root)}
        </T>
      </View>
      <ScrollView>
        {choices.map((node) => {
          const w = node.workspace;
          const on = w.workspace_id === selected?.workspace_id;
          const base = worktreeBase(w);
          return (
            <Pressable
              key={w.workspace_id}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => choose(w.workspace_id)}
              style={({ pressed }) => [styles.option, (on || pressed) && { backgroundColor: theme.surface }]}
              testID={`worktree-${w.workspace_id}`}
            >
              <View style={styles.optionHead}>
                <View style={[styles.dot, { backgroundColor: on ? theme.accent : "transparent" }]} />
                <T variant="mono" color={on ? theme.accent : theme.fg} numberOfLines={1} style={styles.flex}>
                  ⎇ {w.branch ?? workspaceLabel(w)}
                </T>
                {node.working ? (
                  <T variant="monoSm" color={theme.mut}>
                    {node.working} working
                  </T>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Archive ${w.branch ?? workspaceLabel(w)}`}
                  onPress={() => setRemoving(w)}
                  hitSlop={8}
                  testID={`worktree-remove-${w.workspace_id}`}
                >
                  <T variant="callout" color={theme.mut}>
                    Archive
                  </T>
                </Pressable>
              </View>
              {base ? (
                <T variant="monoSm" color={theme.mut} numberOfLines={1} style={styles.indent}>
                  from {base}
                </T>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
      {worktree.error ? (
        <T color={theme.err} testID="worktree-error">
          {worktree.error.text}
        </T>
      ) : null}
      <Button
        tall
        kind="secondary"
        label={COPY.newWorktree}
        loading={worktree.creating !== null}
        onPress={() => worktree.open(root)}
        testID="worktree-new"
      />
      {canRemove ? (
        <Button kind="ghost" color={theme.err} label="Remove workspace" onPress={onRemove} testID="workspace-remove" />
      ) : null}
    </>
  );
}

/**
 * Where a new session starts, as one tree: each workspace a tile that opens
 * to its worktrees (and New worktree), never its root. The tile holding
 * `selected` starts open, else the first. Choosing calls `onChoose`; it
 * doesn't change the Files selection. Without New workspace (switching only),
 * a workspace with no worktree isn't listed.
 */
export function WorkspaceTree({
  title = "Workspace",
  selected,
  onChoose,
  onNewWorkspace,
}: {
  title?: string;
  selected: string | null;
  onChoose(workspace_id: string): void;
  /** Without it the tree only switches: no New workspace, no New worktree. */
  onNewWorkspace?(): void;
}) {
  const theme = useTheme();
  const hostName = useHostName();
  const state = useHostState();
  const tree = selectWorkspaceTree(state);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([openTile(tree, selected)].filter((id) => id !== null)));
  // Files keeps its own selection: the new worktree is only this choice.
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
        {sections.length === 0 ? (
          <T color={theme.mut} style={styles.none}>
            {query.trim()
              ? `No workspace matches “${query.trim()}”.`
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
  bar: { flexDirection: "row", flexWrap: "wrap", gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm },
  head: { flexDirection: "row", alignItems: "center", gap: space.sm },
  search: { height: 44, borderRadius: radius.md, paddingHorizontal: space.md },
  none: { paddingVertical: space.md },
  option: { minHeight: 52, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.xxs, justifyContent: "center" },
  optionHead: { flexDirection: "row", alignItems: "center", gap: space.sm },
  dot: { width: 8, height: 8, borderRadius: radius.full },
  indent: { paddingLeft: space.lg },
  // The tree: a tile's lead (chevron or dot) is 16 wide; its children hang on a line under it.
  lead: { width: 16, alignItems: "center" },
  treeIndent: { paddingLeft: 16 + space.sm },
  branch: { marginLeft: space.md + space.sm, paddingLeft: space.xs, borderLeftWidth: StyleSheet.hairlineWidth },
  leaf: { minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.sm, paddingVertical: space.xs, gap: space.xxs, justifyContent: "center" },
  groupNote: { paddingLeft: space.xs, paddingVertical: space.sm },
  groupLabel: { paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: space.xxs },
  leafNote: { paddingHorizontal: space.sm, paddingVertical: space.xs },
  confirm: { gap: space.sm },
  strong: { fontFamily: fonts.sansSemi },
});
