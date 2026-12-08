// The session's side button (DESIGN.md, Screen 5): a pill on the right edge
// of the transcript that holds the worktree's tools. It shows the change count,
// a breathing dot while a terminal runs and the PR's tone. A tap fans the tools
// out beside it; a drag moves it up or down, kept for this phone. While the
// agent works it stays put (no grip), so a finger meant for the chat can't move it.

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeIn, FadeInRight, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { LucideIcon } from "lucide-react-native";
import { withAlpha } from "../appearance/color";
import { clampBottom, fanDirection } from "../sessions/side-button";
import { sideButton as spot } from "../services";
import { StatusDot, T, useReduceMotion } from "../ui/components";
import { GitPullRequest, Icon, Layers, X } from "../ui/icons";
import { FLOATING_SHADOW, fonts, motion, radius, SCRIM, sideButton, space, tabBar } from "../ui/tokens";
import { useScheme, useTheme } from "../ui/theme";
import { SIDE_DRAG_SLOP } from "../constants";

export type Tool = "changes" | "files" | "terminal" | "pr";

/** One of the worktree's tools, as the fan-out and the drawer's tabs show it. */
export interface WorktreeTool {
  tool: Tool;
  label: string;
  icon: LucideIcon;
  /** A count in ink (the changed files). */
  badge?: string | null;
  /** A small dot in this color (a running terminal, the PR's tone). */
  dot?: string | null;
}

/** iOS blurs what is under the pill; Android draws it solid (as the tab bar). */
const BLURS = Platform.OS === "ios";
const LIFTED_SCALE = 1.06;
const FAN_STAGGER_MS = 35;
const CLOSE_TOOLS = "Close tools";

/** Memoized: the session screen re-renders on every streamed event; the button needn't. */
export const SideButton = memo(function SideButton({
  changed,
  running,
  prColor,
  draggable,
  tools,
  onTool,
}: {
  changed: number;
  running: boolean;
  /** The PR icon's tint; null without a PR or conflicts to show. */
  prColor: string | null;
  draggable: boolean;
  tools: WorktreeTool[];
  onTool(tool: Tool): void;
}) {
  const theme = useTheme();
  const scheme = useScheme();
  const pill = useRef<View>(null);
  const bottom = useSharedValue(spot.bottom);
  const start = useSharedValue(0);
  const track = useSharedValue(0);
  const size = useSharedValue(0);
  const lifted = useSharedValue(0);
  const [layout, setLayout] = useState({ track: 0, size: 0 });
  const [fan, setFan] = useState<{ y: number; height: number } | null>(null);

  // The kept spot, re-fitted whenever the room for it changes.
  useEffect(() => {
    if (layout.track && layout.size) bottom.value = clampBottom(spot.bottom, layout.track, layout.size);
  }, [layout.track, layout.size]);

  const open = () => {
    pill.current?.measureInWindow((_x, y, _w, height) => setFan({ y, height }));
  };

  // Built once per drag lock, not per render: each new gesture is sent to the UI thread again.
  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(draggable)
      .activeOffsetY([-SIDE_DRAG_SLOP, SIDE_DRAG_SLOP])
      .onStart(() => {
        start.value = bottom.value;
        lifted.value = withTiming(1, { duration: motion.micro });
        scheduleOnRN(lift);
      })
      .onUpdate((e) => {
        bottom.value = clampBottom(start.value - e.translationY, track.value, size.value);
      })
      .onEnd(() => {
        scheduleOnRN(drop, bottom.value);
      })
      .onFinalize(() => {
        lifted.value = withTiming(0, { duration: motion.micro });
      });
    const tap = Gesture.Tap()
      .maxDistance(SIDE_DRAG_SLOP)
      .onEnd((_e, done) => {
        if (done) scheduleOnRN(open);
      });
    return Gesture.Race(pan, tap);
  }, [draggable]);

  const placed = useAnimatedStyle(() => ({
    transform: [{ translateY: -bottom.value }, { scale: 1 + (LIFTED_SCALE - 1) * lifted.value }],
  }));

  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={(e) => {
        const height = e.nativeEvent.layout.height;
        track.value = height;
        setLayout((l) => ({ ...l, track: height }));
      }}
    >
      <GestureDetector gesture={gesture}>
        <Animated.View
          ref={pill}
          accessible
          accessibilityRole="button"
          accessibilityLabel={changed ? `Changes, files and terminal. ${changed} changed` : "Changes, files and terminal"}
          onAccessibilityTap={open}
          onLayout={(e: LayoutChangeEvent) => {
            const height = e.nativeEvent.layout.height;
            size.value = height;
            setLayout((l) => ({ ...l, size: height }));
          }}
          style={[styles.pill, { borderColor: theme.lineStrong }, placed]}
          testID="side-button"
        >
          <View style={styles.clip}>
            {BLURS ? <BlurView tint={scheme} intensity={tabBar.blur} style={StyleSheet.absoluteFill} /> : null}
            <View
              style={[StyleSheet.absoluteFill, { backgroundColor: BLURS ? withAlpha(theme.raised, tabBar.alpha) : theme.raised }]}
            />
          </View>
          {draggable ? <View style={[styles.grip, { borderColor: theme.faint }]} testID="side-button-grip" /> : null}
          <Icon icon={Layers} color={theme.fg} size={20} />
          {changed ? <Badge text={String(changed)} /> : null}
          {running ? <StatusDot state="work" /> : null}
          {prColor ? <Icon icon={GitPullRequest} color={prColor} size={15} /> : null}
        </Animated.View>
      </GestureDetector>
      <FanOut
        at={fan}
        direction={fanDirection(spot.bottom, layout.track, layout.size)}
        tools={tools}
        onClose={() => setFan(null)}
        onTool={(t) => {
          setFan(null);
          onTool(t);
        }}
      />
    </View>
  );
});

const lift = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
const drop = (at: number) => {
  spot.set(at);
  lift();
};

/** A count on ink, as the tab bar's badge but in the action color. */
function Badge({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: theme.accent }]}>
      <T variant="monoSm" color={theme.accentInk} style={styles.badgeText}>
        {text}
      </T>
    </View>
  );
}

/**
 * The tools beside the button, over a dim that closes them: above it, or below
 * when the button sits in the upper half. Drawn in a `Modal` so a tap anywhere
 * outside closes them, the header and composer included.
 */
function FanOut({
  at,
  direction,
  tools,
  onClose,
  onTool,
}: {
  at: { y: number; height: number } | null;
  direction: "up" | "down";
  tools: WorktreeTool[];
  onClose(): void;
  onTool(tool: Tool): void;
}) {
  const theme = useTheme();
  const reduce = useReduceMotion();
  const { height } = useWindowDimensions();
  if (!at) return null;
  const column =
    direction === "up" ? { bottom: height - at.y + space.md } : { top: at.y + at.height + space.md };
  return (
    <Modal transparent visible statusBarTranslucent navigationBarTranslucent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel={CLOSE_TOOLS} onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: SCRIM }]} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={CLOSE_TOOLS}
        onPress={onClose}
        style={[styles.close, { top: at.y, height: at.height, backgroundColor: theme.fg }]}
        testID="side-button-close"
      >
        <Icon icon={X} color={theme.bg} size={20} />
      </Pressable>
      <View style={[styles.fan, column]}>
        {tools.map((t, i) => (
          <Animated.View
            key={t.tool}
            // The one nearest the button comes first.
            entering={
              reduce
                ? FadeIn.duration(motion.short)
                : FadeInRight.delay((direction === "up" ? tools.length - 1 - i : i) * FAN_STAGGER_MS).duration(motion.short)
            }
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.badge ? `${t.label}, ${t.badge}` : t.label}
              onPress={() => onTool(t.tool)}
              style={({ pressed }) => [styles.item, { backgroundColor: pressed ? theme.surface : theme.raised }]}
              testID={`fan-${t.tool}`}
            >
              <Icon icon={t.icon} color={theme.fg} size={19} />
              <T style={styles.itemText}>{t.label}</T>
              {t.badge ? <Badge text={t.badge} /> : null}
              {t.dot ? <View style={[styles.dot, { backgroundColor: t.dot }]} /> : null}
            </Pressable>
          </Animated.View>
        ))}
      </View>
    </Modal>
  );
}

const BADGE = 17;
const DOT = 8;

const styles = StyleSheet.create({
  pill: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: sideButton.width,
    minHeight: 52,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderTopLeftRadius: sideButton.radius,
    borderBottomLeftRadius: sideButton.radius,
    borderWidth: StyleSheet.hairlineWidth,
    borderRightWidth: 0,
    ...FLOATING_SHADOW,
  },
  clip: {
    ...StyleSheet.absoluteFill,
    borderTopLeftRadius: sideButton.radius,
    borderBottomLeftRadius: sideButton.radius,
    overflow: "hidden",
  },
  grip: { width: 16, height: 6, borderTopWidth: 2, borderBottomWidth: 2, marginBottom: space.xxs },
  // Grows with the text size rather than clipping the count.
  badge: {
    minWidth: BADGE,
    minHeight: BADGE,
    borderRadius: radius.full,
    paddingHorizontal: space.xs,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontVariant: ["tabular-nums"] },
  close: {
    position: "absolute",
    right: 0,
    width: sideButton.width + space.sm,
    alignItems: "center",
    justifyContent: "center",
    borderTopLeftRadius: sideButton.radius,
    borderBottomLeftRadius: sideButton.radius,
  },
  fan: { position: "absolute", right: space.md, alignItems: "flex-end", gap: 10 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: 50,
    paddingLeft: space.lg,
    paddingRight: 18,
    borderRadius: radius.full,
    ...FLOATING_SHADOW,
  },
  itemText: { fontFamily: fonts.sansSemi },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
});
