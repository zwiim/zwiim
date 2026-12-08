// The session drawer (DESIGN.md, Screen 5): the worktree's tools over the
// chat, slid in from the right. Its header names the worktree; tabs switch
// between Changes, Files, Terminal and the PR without closing it, each tool
// keeping its place until the drawer closes. A tap on the dim, the close
// button, a swipe right on its header, or Android back closes it.

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { BackHandler, FlatList, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { WorkspaceInfo } from "@zwiim/sdk";
import { useHostState, type Loaded } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import { changeTotals, fileProblem, notGitProblem, type ChangeItem } from "../files/model";
import { noTerminals, terminalsIn } from "../host/workspace";
import { openTarget } from "../preview/model";
import { currentHost } from "../services";
import { Button, EmptyState, SkeletonRows, StatusDot, T, useReduceMotion } from "../ui/components";
import { ChevronLeft, Ellipsis, Icon, Plus, X } from "../ui/icons";
import { drawer, fonts, motion, radius, SCRIM, space, TAP } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { ChangeRow, Counts, DiffView, FileView, type Changes, type HeaderProps } from "./FilesScreens";
import { FilesBrowser } from "./FilesBrowser";
import { useHostName } from "./HostFrame";
import { TerminalBody, TerminalKillSheet, terminalError } from "./TerminalScreens";
import type { Tool, WorktreeTool } from "./SideButton";
import { COPY, STRICT_LIST } from "../constants";

/** A flung swipe closes the drawer however short it was. */
const FLING_VELOCITY = 800;

export function WorktreeDrawer({
  tool,
  title,
  subtitle,
  tools,
  onTool,
  onClose,
  panels,
}: {
  /** The tool shown; null closes the drawer. */
  tool: Tool | null;
  title: string;
  subtitle: string;
  tools: WorktreeTool[];
  onTool(tool: Tool): void;
  onClose(): void;
  /** Each tool's panel; `active` while it is the one shown. */
  panels: Record<Tool, (active: boolean) => ReactNode>;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const { width: screen } = useWindowDimensions();
  const width = screen * drawer.widthRatio;
  const open = tool !== null;
  const [shown, setShown] = useState<Tool | null>(tool);
  // Panels stay mounted once opened, so switching tools keeps each one's place.
  const [visited, setVisited] = useState<Tool[]>([]);
  const progress = useSharedValue(0);
  const drag = useSharedValue(0);

  useEffect(() => {
    if (tool) {
      setShown(tool);
      setVisited((v) => (v.includes(tool) ? v : [...v, tool]));
    }
  }, [tool]);
  useEffect(() => {
    // A swipe that closed it slides out from where the finger left it.
    if (open) drag.value = 0;
    const closed = () => {
      setShown(null);
      setVisited([]);
    };
    progress.value = withTiming(open ? 1 : 0, { duration: motion.medium }, (done) => {
      if (done && !open) scheduleOnRN(closed);
    });
  }, [open]);

  // Android back: an inner view first (each panel listens while it shows one), then the drawer.
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [open, onClose]);

  // On the header only: the panels below scroll sideways (code, diffs, terminal output).
  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX(12)
        .failOffsetY([-12, 12])
        .onUpdate((e) => {
          drag.value = Math.max(0, e.translationX);
        })
        .onEnd((e) => {
          if (e.translationX > width / 3 || e.velocityX > FLING_VELOCITY) scheduleOnRN(onClose);
          else drag.value = withTiming(0, { duration: motion.short });
        }),
    [width, onClose],
  );

  const panelStyle = useAnimatedStyle(() =>
    reduce
      ? { opacity: progress.value, transform: [{ translateX: drag.value }] }
      : { transform: [{ translateX: (1 - progress.value) * width + drag.value }] },
  );
  const dimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));

  if (!shown) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? "auto" : "none"}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: SCRIM }, dimStyle]}>
        <Pressable accessibilityLabel={COPY.close} onPress={onClose} style={StyleSheet.absoluteFill} />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        style={[
          styles.drawer,
          { top: insets.top, width, backgroundColor: theme.bg, borderColor: theme.lineStrong, paddingBottom: insets.bottom },
          panelStyle,
        ]}
        testID="drawer"
      >
        <GestureDetector gesture={swipe}>
          <View>
            <View style={styles.head}>
              <View style={styles.flex}>
                <T variant="headline" numberOfLines={1} ellipsizeMode="middle">
                  {title}
                </T>
                <T variant="callout" color={theme.mut} numberOfLines={1}>
                  {subtitle}
                </T>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={COPY.close}
                onPress={onClose}
                hitSlop={4}
                style={[styles.close, { backgroundColor: theme.surface }]}
                testID="drawer-close"
              >
                <Icon icon={X} color={theme.fg} size={20} />
              </Pressable>
            </View>
            <View style={[styles.tabs, { backgroundColor: theme.surface }]} accessibilityRole="tablist">
              {tools.map((t) => {
                const on = t.tool === shown;
                return (
                  <Pressable
                    key={t.tool}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={t.label}
                    onPress={() => onTool(t.tool)}
                    style={[styles.tab, on && { flex: 2.2, backgroundColor: theme.raised }]}
                    testID={`drawer-tab-${t.tool}`}
                  >
                    <Icon icon={t.icon} color={on ? theme.fg : theme.mut} size={15} />
                    {t.badge && t.tool !== "pr" ? (
                      <T variant="monoSm" color={on ? theme.fg : theme.mut} style={styles.tabular}>
                        {t.badge}
                      </T>
                    ) : null}
                    {t.dot && t.tool !== "pr" ? <View style={[styles.dot, { backgroundColor: t.dot }]} /> : null}
                    {on ? (
                      <T variant="callout" numberOfLines={1} style={styles.tabLabel}>
                        {t.label}
                      </T>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </GestureDetector>
        <View style={styles.flex}>
          {visited.map((t) => (
            <View key={t} style={[styles.flex, t !== shown && styles.hidden]}>
              {panels[t](t === shown && open)}
            </View>
          ))}
        </View>
      </Animated.View>
    </View>
  );
}

/** A view's header inside the drawer: back, the file's name in mono, its folder, and its actions. */
export function PanelHeader({ title, subtitle, onBack, trailing, testID }: HeaderProps) {
  const theme = useTheme();
  return (
    <View style={[styles.panelHead, { borderBottomColor: theme.line }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={COPY.back} onPress={onBack} style={styles.back} testID={`${testID}-back`}>
        <Icon icon={ChevronLeft} color={theme.fg} size={22} />
      </Pressable>
      <View style={styles.flex}>
        <T variant="mono" numberOfLines={1} style={styles.panelTitle} testID={`${testID}-title`}>
          {title}
        </T>
        {subtitle ? (
          <T variant="monoSm" color={theme.mut} numberOfLines={1} ellipsizeMode="head">
            {subtitle}
          </T>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

type Opened = { path: string; kind: "diff" | "file" };

/**
 * Files opened inside a panel, newest last: diff ⇄ file of one path swap in
 * place, anything else stacks. Android back closes the newest while `active`.
 */
function useOpened(active: boolean) {
  const [stack, setStack] = useState<Opened[]>([]);
  const show = useCallback(
    (next: Opened) =>
      setStack((s) => {
        const below = s[s.length - 2];
        return below && below.path === next.path && below.kind === next.kind ? s.slice(0, -1) : [...s, next];
      }),
    [],
  );
  const back = () => setStack((s) => s.slice(0, -1));
  const step = (path: string) => setStack((s) => [...s.slice(0, -1), { path, kind: "diff" }]);
  useEffect(() => {
    if (!active || !stack.length) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => sub.remove();
  }, [active, stack.length]);
  return { top: stack[stack.length - 1] ?? null, show, back, step };
}

/** The newest opened file, as its diff or as it is now, under the drawer's compact header. */
function OpenedView({ workspace_id, opened }: { workspace_id: string; opened: ReturnType<typeof useOpened> }) {
  const { top, show, back, step } = opened;
  if (!top) return null;
  return top.kind === "diff" ? (
    <DiffView
      workspace_id={workspace_id}
      path={top.path}
      Header={PanelHeader}
      inset={false}
      onBack={back}
      onPath={step}
      onViewFile={(path) => show({ path, kind: "file" })}
    />
  ) : (
    <FileView
      workspace_id={workspace_id}
      path={top.path}
      Header={PanelHeader}
      inset={false}
      onBack={back}
      onViewDiff={(path) => show({ path, kind: "diff" })}
    />
  );
}

const pathOf = (item: ChangeItem) => item.path;

/**
 * The worktree's changes: totals and one row per file; a row opens its diff
 * here, with Prev / Next and View file. Live as files change.
 */
export const ChangesPanel = memo(function ChangesPanel({
  workspace,
  changes,
  active,
}: {
  workspace: WorkspaceInfo;
  changes: Loaded<Changes>;
  active: boolean;
}) {
  const theme = useTheme();
  const hostName = useHostName();
  const opened = useOpened(active);
  const { show } = opened;
  // A list, not a scroll view: a worktree can have hundreds of changed files, and the drawer opens over them.
  const renderItem = useCallback(
    ({ item }: { item: ChangeItem }) => <ChangeRow item={item} onPress={() => show({ path: item.path, kind: "diff" })} />,
    [show],
  );
  if (opened.top) return <OpenedView workspace_id={workspace.workspace_id} opened={opened} />;

  if (!workspace.is_git_repo) {
    const p = notGitProblem(workspace);
    return <EmptyState glyph="⎇" title={p.title} body={p.body} />;
  }
  if (changes.error) {
    const p = fileProblem(changes.error, hostName, "changes");
    return <EmptyState glyph="⎇" title={p.title} body={p.body} action={<Button kind="secondary" label={COPY.tryAgain} onPress={changes.reload} />} />;
  }
  if (!changes.data) return <SkeletonRows />;
  const { items, truncated } = changes.data;
  if (!items.length) {
    return <EmptyState glyph="✓" title={COPY.noUncommitted} body="This worktree matches its last commit." />;
  }
  const totals = changeTotals(items);
  return (
    <FlatList
      testID="changes-panel"
      data={items}
      keyExtractor={pathOf}
      renderItem={renderItem}
      {...STRICT_LIST}
      ListHeaderComponent={
        <View style={styles.totals}>
          <T variant="callout" style={styles.totalsText}>
            {items.length === 1 ? "1 file" : `${items.length} files`}
          </T>
          <Counts size="sm" additions={totals.additions} deletions={totals.deletions} />
        </View>
      }
      ListFooterComponent={
        truncated ? (
          <T variant="monoSm" color={theme.mut} style={styles.note}>
            More files changed than {hostName} lists here.
          </T>
        ) : null
      }
    />
  );
});

/**
 * The worktree's files: folders, back and Find. A text
 * file opens here; an image, page or PDF opens Preview over the session.
 */
export const FilesPanel = memo(function FilesPanel({
  workspace,
  changes,
  active,
}: {
  workspace: WorkspaceInfo;
  changes: Loaded<Changes>;
  active: boolean;
}) {
  const nav = useRootNavigation();
  const opened = useOpened(active);
  const id = workspace.workspace_id;
  const open = (path: string) => {
    if (openTarget(path) === "Preview") nav.navigate("Preview", { workspace_id: id, path });
    else opened.show({ path, kind: "file" });
  };
  return (
    <>
      {opened.top ? <OpenedView workspace_id={id} opened={opened} /> : null}
      {/* Kept under the opened file, so back returns to the same folder. */}
      <View style={[styles.flex, opened.top && styles.hidden]}>
        <FilesBrowser workspace={workspace} changes={changes} active={active && !opened.top} onOpen={open} />
      </View>
    </>
  );
});

/**
 * The worktree's terminals: a chip each (a breathing dot while it runs), the
 * chosen one's output and command line, `+` for another, `⋯` to kill it. Its
 * output streams only while this panel shows. Never resizes the terminal.
 */
export const TerminalPanel = memo(function TerminalPanel({
  workspace,
  scope,
  active,
}: {
  workspace: WorkspaceInfo;
  scope: string;
  active: boolean;
}) {
  const theme = useTheme();
  const hostName = useHostName();
  const { terminals } = useHostState();
  const listed = terminalsIn(terminals, workspace.workspace_id);
  const [chosen, setChosen] = useState<string | null>(null);
  const [spawning, setSpawning] = useState(false);
  const [killing, setKilling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = listed.find((t) => t.terminal_id === chosen) ?? listed.find((t) => t.alive) ?? listed[0] ?? null;

  const spawn = async () => {
    setSpawning(true);
    setError(null);
    try {
      setChosen(await currentHost.spawnTerminal(workspace.workspace_id));
    } catch (e) {
      setError(terminalError(e, hostName, "start a terminal"));
    } finally {
      setSpawning(false);
    }
  };

  if (!listed.length) {
    return (
      <EmptyState
        glyph=">_"
        title={noTerminals(scope, hostName).title}
        body={noTerminals(scope, hostName).body}
        action={
          <>
            {error ? (
              <T color={theme.err} testID="terminal-error">
                {error}
              </T>
            ) : null}
            <Button label={COPY.newTerminal} loading={spawning} onPress={() => void spawn()} testID="terminal-new" />
          </>
        }
      />
    );
  }
  return (
    <View style={styles.flex}>
      <View style={styles.chipRow}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {listed.map((t) => {
            const on = t.terminal_id === current?.terminal_id;
            return (
              <Pressable
                key={t.terminal_id}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${t.title ?? "terminal"}, ${t.alive ? "running" : "exited"}`}
                onPress={() => setChosen(t.terminal_id)}
                style={[styles.chip, { backgroundColor: on ? theme.raised : theme.surface }]}
                testID={`terminal-chip-${t.terminal_id}`}
              >
                <StatusDot state={t.alive ? "work" : "idle"} />
                <T variant="monoSm" color={on ? theme.fg : theme.mut} numberOfLines={1}>
                  {t.title ?? "terminal"}
                </T>
              </Pressable>
            );
          })}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`New terminal in ${scope}`}
            disabled={spawning}
            onPress={() => void spawn()}
            style={[styles.chip, { backgroundColor: theme.surface }]}
            testID="terminal-new"
          >
            <Icon icon={Plus} color={theme.mut} size={16} />
          </Pressable>
        </ScrollView>
        {current?.alive ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Kill ${current.title ?? "terminal"}`}
            onPress={() => setKilling(true)}
            style={styles.more}
            testID="terminal-more"
          >
            <Icon icon={Ellipsis} color={theme.fg} size={20} />
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <T variant="callout" color={theme.err} style={styles.note} testID="terminal-error">
          {error}
        </T>
      ) : null}
      {current && active ? <TerminalBody key={current.terminal_id} terminal_id={current.terminal_id} inset={false} /> : null}
      {current ? <TerminalKillSheet terminal_id={current.terminal_id} visible={killing} onClose={() => setKilling(false)} /> : null}
    </View>
  );
});

const TAB_HEIGHT = 36;
const DOT = 7;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  hidden: { display: "none" },
  tabular: { fontVariant: ["tabular-nums"] },
  drawer: {
    position: "absolute",
    right: 0,
    bottom: 0,
    borderTopLeftRadius: drawer.radius,
    borderBottomLeftRadius: drawer.radius,
    borderLeftWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: space.lg, paddingLeft: space.xl - space.xs, paddingRight: space.md },
  close: { width: TAP, height: TAP, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  tabs: { flexDirection: "row", gap: space.xs, padding: space.xs, marginHorizontal: space.md, marginVertical: space.sm, borderRadius: radius.lg },
  tab: {
    flex: 1,
    height: TAB_HEIGHT,
    borderRadius: radius.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  tabLabel: { fontFamily: fonts.sansSemi },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  panelHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingRight: space.sm,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center" },
  panelTitle: { fontFamily: fonts.monoMedium },
  totals: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  totalsText: { fontFamily: fonts.sansSemi },
  note: { paddingHorizontal: space.lg, paddingVertical: space.md },
  chipRow: { flexDirection: "row", alignItems: "center", paddingRight: space.sm },
  chips: { gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 36,
    minWidth: TAP,
    justifyContent: "center",
    paddingHorizontal: space.md,
    borderRadius: radius.full,
  },
  more: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center" },
});
