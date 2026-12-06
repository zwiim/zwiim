// The session drawer (DESIGN.md, Screen 5): the worktree's tools over the
// chat, slid in from the right. Its header names the worktree; tabs switch
// between Changes, Files, Terminal and the PR without closing it, each tool
// keeping its place until the drawer closes. A tap on the dim, the close
// button, a swipe right on its header or edge, or Android back closes it.

import { useEffect, useState, type ReactNode } from "react";
import { BackHandler, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { WorkspaceInfo } from "@zwiim/sdk";
import type { Loaded } from "../app/hooks";
import { changeTotals, fileProblem, notGitProblem } from "../files/model";
import { Button, EmptyState, SkeletonRows, T, useReduceMotion } from "../ui/components";
import { ChevronLeft, Icon, X } from "../ui/icons";
import { drawer, fonts, motion, radius, SCRIM, space } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { ChangeRow, Counts, DiffView, FileView, type Changes, type HeaderProps } from "./FilesScreens";
import { useHostName } from "./HostFrame";
import type { Tool, WorktreeTool } from "./SideButton";
import { COPY } from "../constants";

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
    drag.value = 0;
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

  // One per place it is attached: a gesture belongs to one detector.
  const swipe = () =>
    Gesture.Pan()
      .activeOffsetX(12)
      .failOffsetY([-12, 12])
      .onUpdate((e) => {
        drag.value = Math.max(0, e.translationX);
      })
      .onEnd((e) => {
        if (e.translationX > width / 3 || e.velocityX > FLING_VELOCITY) scheduleOnRN(onClose);
        else drag.value = withTiming(0, { duration: motion.short });
      });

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
        <GestureDetector gesture={swipe()}>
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
        {/* The edge is a handle too: the panels below scroll sideways. */}
        <GestureDetector gesture={swipe()}>
          <View style={styles.edge} />
        </GestureDetector>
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
 * The worktree's uncommitted changes: totals and one row per file; a row
 * opens its diff here, with Prev / Next and View file. Live as files change.
 */
export function ChangesPanel({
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
  // Diff ⇄ file of one path swap in place; anything else stacks.
  const [stack, setStack] = useState<Opened[]>([]);
  const top = stack[stack.length - 1];
  const show = (next: Opened) =>
    setStack((s) => {
      const below = s[s.length - 2];
      return below && below.path === next.path && below.kind === next.kind ? s.slice(0, -1) : [...s, next];
    });
  const back = () => setStack((s) => s.slice(0, -1));

  useEffect(() => {
    if (!active || !stack.length) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => sub.remove();
  }, [active, stack.length]);

  const id = workspace.workspace_id;
  if (top?.kind === "diff") {
    return (
      <DiffView
        workspace_id={id}
        path={top.path}
        Header={PanelHeader}
        inset={false}
        onBack={back}
        onPath={(path) => setStack((s) => [...s.slice(0, -1), { path, kind: "diff" }])}
        onViewFile={(path) => show({ path, kind: "file" })}
      />
    );
  }
  if (top?.kind === "file") {
    return (
      <FileView
        workspace_id={id}
        path={top.path}
        Header={PanelHeader}
        inset={false}
        onBack={back}
        onViewDiff={(path) => show({ path, kind: "diff" })}
      />
    );
  }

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
    return <EmptyState glyph="✓" title="No uncommitted changes" body="This worktree matches its last commit." />;
  }
  const totals = changeTotals(items);
  return (
    <ScrollView testID="changes-panel">
      <View style={styles.totals}>
        <T variant="callout" style={styles.totalsText}>
          {items.length === 1 ? "1 file" : `${items.length} files`}
        </T>
        <Counts size="sm" additions={totals.additions} deletions={totals.deletions} />
      </View>
      {items.map((item) => (
        <ChangeRow key={item.path} item={item} onPress={() => show({ path: item.path, kind: "diff" })} />
      ))}
      {truncated ? (
        <T variant="monoSm" color={theme.mut} style={styles.note}>
          More files changed than {hostName} lists here.
        </T>
      ) : null}
    </ScrollView>
  );
}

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
  close: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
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
  edge: { position: "absolute", left: 0, top: 0, bottom: 0, width: drawer.edgeGrab },
  panelHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingRight: space.sm,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  panelTitle: { fontFamily: fonts.monoMedium },
  totals: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  totalsText: { fontFamily: fonts.sansSemi },
  note: { paddingHorizontal: space.lg, paddingVertical: space.md },
});
