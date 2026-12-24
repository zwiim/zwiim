// The shared pieces the current screens need (DESIGN.md, Components).

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type TextProps,
  type TextStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { LucideIcon } from "lucide-react-native";
import { ChevronDown, ChevronLeft, ChevronRight, Icon, Laptop, Plus, X } from "./icons";
import { DISABLED_OPACITY, fonts, MONO_MAX_SCALE, motion, PRESSED_OPACITY, PRESSED_SCALE, radius, ROW_MIN_HEIGHT, SCRIM, segmented, space, startRow, TAP, type } from "./tokens";
import { useTheme } from "./theme";
import { withAlpha } from "../appearance/color";
import { COPY } from "../constants";
import { whileUsed } from "./while-used";

type Variant = keyof typeof type;

/** Text in one of the type scale's styles; mono variants cap the font scale. */
export function T({
  variant = "body",
  color,
  style,
  ...rest
}: TextProps & { variant?: Variant; color?: string; style?: TextStyle | TextStyle[] }) {
  const theme = useTheme();
  const mono = variant === "mono" || variant === "monoSm" || variant === "term";
  return (
    <Text
      maxFontSizeMultiplier={mono ? MONO_MAX_SCALE : undefined}
      style={[type[variant], { color: color ?? theme.fg }, style]}
      {...rest}
    />
  );
}

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

export type DotState = "need" | "work" | "idle" | "done" | "err" | "off";

/**
 * The breathing opacity (.55 to 1 on a 1.6s loop) shared by the working marks;
 * a steady 1 when not `active` or under Reduce Motion.
 */
export function useBreathing(active: boolean): Animated.Value {
  const reduce = useReduceMotion();
  const breathing = active && !reduce;
  useEffect(() => (breathing ? breathe() : undefined), [breathing]);
  return breathing ? BREATH : STILL;
}

/** The one breathing opacity: every working mark shares its phase, so they pulse together. */
const BREATH = new Animated.Value(1);
const STILL = new Animated.Value(1);
/** Runs the breathing loop while any mark breathes. */
const breathe = whileUsed(() => {
  const half = { duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true };
  const loop = Animated.loop(
    Animated.sequence([
      Animated.timing(BREATH, { toValue: 0.55, ...half }),
      Animated.timing(BREATH, { toValue: 1, ...half }),
    ]),
  );
  loop.start();
  return () => {
    loop.stop();
    BREATH.setValue(1);
  };
});

/** A status dot; `work` is neutral and breathes (static under Reduce Motion). */
export function StatusDot({ state }: { state: DotState }) {
  const theme = useTheme();
  const opacity = useBreathing(state === "work");
  const color = { need: theme.need, work: theme.mut, idle: theme.faint, done: theme.done, err: theme.err, off: theme.faint }[
    state
  ];
  const hollow = state === "off";
  const dot = (
    <Animated.View
      style={[
        styles.dot,
        hollow ? { borderWidth: 1.5, borderColor: color } : { backgroundColor: color },
        { opacity },
      ]}
    />
  );
  // Needs you and working carry a 4pt halo.
  if (state !== "need" && state !== "work") return dot;
  return <View style={[styles.halo, { backgroundColor: `${color}33` }]}>{dot}</View>;
}

export type ButtonKind = "primary" | "need" | "done" | "secondary" | "ghost" | "destructive" | "inverse";

export function Button({
  label,
  onPress,
  kind = "primary",
  disabled,
  loading,
  tall,
  color,
  icon,
  leading,
  testID,
}: {
  label: string;
  onPress(): void;
  kind?: ButtonKind;
  /** A leading icon, as on Scan pairing code. */
  icon?: LucideIcon;
  /** A leading mark that isn't a line icon, as the Google G on Sign in. */
  leading?: ReactNode;
  disabled?: boolean;
  loading?: boolean;
  /** 48pt, as in sheets and bottom actions. */
  tall?: boolean;
  /** Text color for `ghost`: white over the camera, `err` for a removal. */
  color?: string;
  testID?: string;
}) {
  const theme = useTheme();
  const look = {
    primary: { bg: theme.accent, fg: theme.accentInk },
    need: { bg: theme.need, fg: theme.needInk },
    // Merge only (DESIGN.md, PR panel).
    done: { bg: theme.done, fg: theme.doneInk },
    // Its own surface and edge, so it reads on a sheet's `raised` too.
    secondary: { bg: theme.surface, fg: theme.fg, border: theme.lineStrong },
    ghost: { bg: "transparent", fg: theme.fg },
    destructive: { bg: "transparent", fg: theme.err },
    inverse: { bg: theme.fg, fg: theme.bg },
  }[kind] as { bg: string; fg: string; border?: string };
  const off = disabled || loading;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      onPress={onPress}
      disabled={off}
      // 40pt reaches the 44pt target through its slop; 48pt already does.
      hitSlop={tall ? undefined : { top: 2, bottom: 2 }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: look.bg,
          // A minimum, not a height: a long label wraps instead of being cut off.
          minHeight: tall ? 48 : 40,
          opacity: disabled ? DISABLED_OPACITY : pressed ? PRESSED_OPACITY : 1,
          transform: [{ scale: pressed && !off ? PRESSED_SCALE : 1 }],
        },
        look.border ? { borderWidth: 1, borderColor: look.border } : null,
      ]}
    >
      {loading ? <ActivityIndicator color={look.fg} /> : (
        <View style={styles.buttonRow}>
          {icon ? <Icon icon={icon} color={color ?? look.fg} size={20} /> : leading}
          <T color={color ?? look.fg} style={styles.buttonText}>
            {label}
          </T>
        </View>
      )}
    </Pressable>
  );
}

/**
 * A bottom sheet for one decision; it rises above the keyboard when it holds a field.
 * The scrim fades while only the sheet slides (a cross-fade under Reduce Motion).
 * `onClosed` runs once it has fully gone, so the next native picker can present.
 */
export function Sheet({
  visible,
  onClose,
  onClosed,
  children,
}: {
  visible: boolean;
  onClose(): void;
  onClosed?(): void;
  children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const { height } = useWindowDimensions();
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  // While it slides away, keep showing what it held.
  const held = useRef(children);
  if (visible) held.current = children;
  const closed = useRef(onClosed);
  closed.current = onClosed;
  const wasMounted = useRef(mounted);
  useEffect(() => {
    if (visible) setMounted(true);
  }, [visible]);
  useEffect(() => {
    if (!mounted) return;
    const run = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: motion.medium,
      easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    run.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    return () => run.stop();
  }, [visible, mounted, progress]);
  useEffect(() => {
    // iOS reports it through the Modal's onDismiss.
    if (wasMounted.current && !mounted && Platform.OS !== "ios") closed.current?.();
    wasMounted.current = mounted;
  }, [mounted]);
  const translateY = reduce ? 0 : progress.interpolate({ inputRange: [0, 1], outputRange: [height, 0] });
  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      onRequestClose={onClose}
      onDismiss={() => closed.current?.()}
      statusBarTranslucent
    >
      <View style={styles.flex} pointerEvents={visible ? "auto" : "none"}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, { opacity: progress }]} />
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <Pressable style={styles.flex} onPress={onClose} accessibilityLabel={COPY.close} />
          <Animated.View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.raised,
                paddingBottom: Math.max(insets.bottom, space.lg),
                maxHeight: "92%",
                opacity: reduce ? progress : 1,
                transform: [{ translateY }],
              },
            ]}
          >
            {held.current}
          </Animated.View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

/** The connection path, never color-coded: `⌂ local`, `☁ cloud`, `connecting…`. */
export function PathPill({ label }: { label: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.pill, { backgroundColor: theme.surface }]}>
      <T variant="monoSm" color={theme.mut} numberOfLines={1} testID="host-path">
        {label}
      </T>
    </View>
  );
}

/** Which host this is, at the top of every Host tab; opens the Host switcher. */
export function HostBar({ name, dot, pill, onPress }: { name: string; dot: DotState; pill: string; onPress(): void }) {
  const theme = useTheme();
  return (
    <Pressable
      testID="host-bar"
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${pill}. Switch Host`}
      onPress={onPress}
      style={({ pressed }) => [styles.hostBar, { borderBottomColor: theme.line }, pressed && { backgroundColor: theme.surface }]}
    >
      <StatusDot state={dot} />
      <T variant="headline" numberOfLines={1} style={styles.shrink}>
        {name}
      </T>
      <PathPill label={pill} />
      <Icon icon={ChevronDown} color={theme.mut} size={16} />
    </Pressable>
  );
}

/** A host in a list: dot, name, mono meta line, and an optional trailing action. */
export function HostRow({
  name,
  meta,
  dot,
  onPress,
  onLongPress,
  trailing,
  testID,
}: {
  name: string;
  meta: string;
  dot: DotState;
  onPress(): void;
  /** More for the host: removing it from this phone. */
  onLongPress?(): void;
  trailing?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.hostRow, pressed && { backgroundColor: theme.raised }]}
    >
      <View style={[styles.hostDisc, { backgroundColor: theme.raised }]}>
        <Icon icon={Laptop} color={theme.fg} size={20} />
      </View>
      <View style={styles.hostRowText}>
        <T variant="headline" numberOfLines={1}>
          {name}
        </T>
        <View style={styles.hostMeta}>
          <StatusDot state={dot} />
          <T variant="monoSm" color={theme.mut} numberOfLines={1} style={styles.flex}>
            {meta}
          </T>
        </View>
      </View>
      {trailing ?? <Icon icon={ChevronRight} color={theme.faint} size={18} />}
    </Pressable>
  );
}

/** A section of a list: caption and a mono count (NEEDS YOU 2). */
export function SectionHeader({ title, count, color }: { title: string; count?: number; color?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.sectionHeader} accessibilityRole="header">
      <T variant="caption" color={color ?? theme.mut}>
        {title}
      </T>
      {count !== undefined ? (
        <T variant="monoSm" color={color ?? theme.mut} style={styles.tabular}>
          {count}
        </T>
      ) : null}
    </View>
  );
}

/** A session in a list: dot, title, mono meta line, mono time on the right. */
export function SessionRow({
  title,
  meta,
  dot,
  time,
  onPress,
  testID,
}: {
  title: string;
  meta: string;
  dot: DotState;
  time: string;
  onPress(): void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${meta}`}
      onPress={onPress}
      style={({ pressed }) => [styles.sessionRow, pressed && { backgroundColor: theme.surface }]}
    >
      <View style={styles.dotSlot}>
        <StatusDot state={dot} />
      </View>
      <View style={styles.hostRowText}>
        <T numberOfLines={1} style={styles.rowTitle}>
          {title}
        </T>
        <T variant="monoSm" color={theme.mut} numberOfLines={1}>
          {meta}
        </T>
      </View>
      <T variant="monoSm" color={theme.mut} style={styles.tabular}>
        {time}
      </T>
    </Pressable>
  );
}

/**
 * A NEEDS YOU row (DESIGN.md, Sessions tab): the session, what its agent asks
 * in the readable highlight shade, where it runs, and how long it has waited,
 * on the highlight's soft fill and ring. It opens the request.
 */
export function NeedsYouRow({
  title,
  ask,
  where,
  wait,
  onPress,
  testID,
}: {
  title: string;
  ask: string;
  where: string | null;
  wait: string;
  onPress(): void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={[title, ask, where, `waiting ${wait}`].filter(Boolean).join(", ")}
      onPress={onPress}
      style={({ pressed }) => [
        styles.needsYouRow,
        { backgroundColor: theme.needSoft, borderColor: theme.needLine, opacity: pressed ? PRESSED_OPACITY : 1 },
      ]}
    >
      <View style={styles.hostRowText}>
        <T numberOfLines={1} style={styles.rowTitle}>
          {title}
        </T>
        <T variant="callout" numberOfLines={1}>
          <T variant="callout" color={theme.needText}>
            {ask}
          </T>
          {where ? (
            <T variant="monoSm" color={theme.mut}>
              {` · ${where}`}
            </T>
          ) : null}
        </T>
      </View>
      <T variant="monoSm" color={theme.needText} style={styles.tabular}>
        {wait}
      </T>
    </Pressable>
  );
}

/** A command or other machine text, on the `code` surface; long lines scroll sideways. */
export function CommandBlock({ text, testID }: { text: string; testID?: string }) {
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      style={[styles.command, { backgroundColor: theme.code }]}
      contentContainerStyle={styles.commandContent}
      showsHorizontalScrollIndicator={false}
    >
      <T variant="mono" testID={testID} selectable>
        {text}
      </T>
    </ScrollView>
  );
}

/** What happened and the next step, under the Host bar or a title. */
export function Banner({ text, action }: { text: string; action?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={[styles.banner, { backgroundColor: theme.surface }]} testID="banner">
      <T variant="callout" style={styles.bannerText}>
        {text}
      </T>
      {action}
    </View>
  );
}

/** Placeholder rows while the first data is on its way: still `surface` blocks, read out as one "Loading". */
export function SkeletonRows({ count = 3 }: { count?: number }) {
  const theme = useTheme();
  return (
    <View style={styles.skeleton} accessible accessibilityLabel="Loading">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.skeletonRow}>
          <View style={[styles.skeletonLine, { backgroundColor: theme.surface, width: "55%" }]} />
          <View style={[styles.skeletonLine, { backgroundColor: theme.surface, width: "35%", height: 10 }]} />
        </View>
      ))}
    </View>
  );
}

/** One part of a step rail. */
export type RailSegment = "done" | "active" | "pending";

/**
 * A step rail: one part per step (done parts fill, the current one has a
 * sweep, still under Reduce Motion), then the step's name and "n of m".
 * The name is announced as it changes; the rail itself is not read out.
 */
export function StepRail({
  segments,
  text,
  count,
  announce,
}: {
  segments: RailSegment[];
  text: string;
  count: string;
  /** This rail is on the screen in front: only it speaks. */
  announce: boolean;
}) {
  const theme = useTheme();
  useEffect(() => {
    // Android announces the live region; iOS has none. Once per step, though
    // several rails show it (a tab's own placeholder takes over from its frame's).
    if (Platform.OS !== "ios" || !announce || text === lastAnnounced) return;
    lastAnnounced = text;
    AccessibilityInfo.announceForAccessibility(text);
  }, [text, announce]);
  return (
    <View style={styles.stepRail}>
      <View style={styles.railParts} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {segments.map((state, i) => (
          <RailPart key={i} state={state} />
        ))}
      </View>
      <View style={styles.railText}>
        <T variant="monoSm" numberOfLines={1} style={styles.flex} accessibilityLiveRegion="polite" testID="connect-step">
          {text}
        </T>
        <T variant="monoSm" color={theme.mut} style={styles.tabular}>
          {count}
        </T>
      </View>
    </View>
  );
}

/** The step a rail last read out on iOS. */
let lastAnnounced: string | null = null;

function RailPart({ state }: { state: RailSegment }) {
  const theme = useTheme();
  const reduce = useReduceMotion();
  const fill = useRef(new Animated.Value(state === "done" ? 1 : 0)).current;
  const sweep = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const to = state === "done" ? 1 : 0;
    if (reduce) return void fill.setValue(to);
    const run = Animated.timing(fill, { toValue: to, duration: motion.medium, easing: Easing.out(Easing.ease), useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [state, reduce, fill]);
  const sweeping = state === "active" && !reduce && width > 0;
  useEffect(() => {
    if (!sweeping) return;
    sweep.setValue(0);
    const loop = Animated.loop(
      Animated.timing(sweep, { toValue: 1, duration: 1100, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [sweeping, sweep]);
  const sweepWidth = width * 0.4;
  return (
    <View style={[styles.railPart, { backgroundColor: theme.surface }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Animated.View style={[styles.railFill, { backgroundColor: theme.fg, transform: [{ scaleX: fill }] }]} />
      {state === "active" && reduce ? <View style={[styles.railFill, styles.railStill, { backgroundColor: theme.mut }]} /> : null}
      {sweeping ? (
        <Animated.View
          style={[
            styles.railSweep,
            {
              width: sweepWidth,
              backgroundColor: theme.mut,
              transform: [{ translateX: sweep.interpolate({ inputRange: [0, 1], outputRange: [-sweepWidth, width] }) }],
            },
          ]}
        />
      ) : null}
    </View>
  );
}

/** A pushed screen's header: back, a title and a mono line under it, and an action. */
export function ScreenHeader({
  title,
  subtitle,
  onBack,
  close,
  trailing,
  testID,
}: {
  title: string;
  subtitle?: string;
  onBack(): void;
  /** ✕ instead of ‹: leaving cancels. */
  close?: boolean;
  trailing?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.screenHeader, { borderBottomColor: theme.line }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={close ? COPY.close : COPY.back}
        onPress={onBack}
        style={styles.back}
        testID={`${testID}-back`}
      >
        <Icon icon={close ? X : ChevronLeft} color={theme.fg} size={24} />
      </Pressable>
      <View style={styles.hostRowText}>
        <T variant="headline" numberOfLines={1} testID={`${testID}-title`}>
          {title}
        </T>
        {subtitle ? (
          <T variant="monoSm" color={theme.mut} numberOfLines={1} testID={`${testID}-subtitle`}>
            {subtitle}
          </T>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

/** A mono choice that opens a sheet (`zwiim ▾`); `glyph` leads it in `mut` (`⎇`). `large`: the 44pt context chips. */
export function Chip({
  label,
  glyph,
  large,
  badge,
  onPress,
  testID,
}: {
  label: string;
  glyph?: string;
  large?: boolean;
  /** Mono text after the label in its own color: the branch's PR, `#12`. */
  badge?: { text: string; color: string };
  onPress(): void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[glyph, label, badge && `pull request ${badge.text}`].filter(Boolean).join(" ")}
      onPress={onPress}
      hitSlop={large ? undefined : 6}
      style={({ pressed }) => [styles.chip, large && styles.chipLarge, { backgroundColor: pressed ? theme.raised : theme.surface }]}
      testID={testID}
    >
      {glyph ? (
        <T variant="mono" color={theme.mut}>
          {glyph}
        </T>
      ) : null}
      <T variant="mono" numberOfLines={1} style={styles.shrink}>
        {label}
      </T>
      {badge ? (
        <T variant="monoSm" color={badge.color} testID={testID ? `${testID}-pr` : undefined}>
          {badge.text}
        </T>
      ) : null}
      <Icon icon={ChevronDown} color={theme.mut} size={14} />
    </Pressable>
  );
}

/**
 * A switch between a few views, one segment each, the chosen one raised. A segment's `badge` is how many in
 * it wait on the person (amber, and read as "2 waiting on you"); none when zero.
 */
export function Segmented<V extends string>({
  options,
  value,
  onChange,
  label,
  testID,
}: {
  options: readonly { value: V; label: string; badge?: number }[];
  value: V;
  onChange(value: V): void;
  /** What the group chooses, for a screen reader. */
  label: string;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={[styles.segmented, { backgroundColor: theme.surface }]}
      testID={testID}
    >
      {options.map((o) => {
        const on = o.value === value;
        const waiting = o.badge ?? 0;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={waiting > 0 ? `${o.label}, ${waiting} waiting on you` : o.label}
            onPress={() => !on && onChange(o.value)}
            style={[styles.segment, on && { backgroundColor: theme.raised }]}
            testID={testID ? `${testID}-${o.value}` : undefined}
          >
            <T variant="callout" color={on ? theme.fg : theme.mut} style={on && styles.segmentOn}>
              {o.label}
            </T>
            {waiting > 0 ? (
              <View style={[styles.segmentBadge, { backgroundColor: theme.need }]} testID={testID ? `${testID}-${o.value}-badge` : undefined}>
                <T variant="monoSm" color={theme.needInk} style={styles.tabular}>
                  {waiting}
                </T>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * The first row of a Sessions list: the one way to start in it (DESIGN.md, Screen 4). A round well with Plus in
 * the accent, the title, and under it in `mut` where it starts.
 */
export function StartRow({ title, sub, onPress, testID }: { title: string; sub: string; onPress(): void; testID?: string }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={sub}
      onPress={onPress}
      style={({ pressed }) => [styles.startRow, { backgroundColor: pressed ? theme.raised : theme.surface }]}
      testID={testID}
    >
      <View style={[styles.startWell, { backgroundColor: withAlpha(theme.accent, startRow.wellAlpha) }]}>
        <Icon icon={Plus} color={theme.accent} size={20} />
      </View>
      <View style={styles.hostRowText}>
        <T numberOfLines={1}>{title}</T>
        <T variant="callout" color={theme.mut} numberOfLines={1}>
          {sub}
        </T>
      </View>
    </Pressable>
  );
}

/** A mono glyph, a title, one line, one action. */
export function EmptyState({ glyph, title, body, action }: { glyph: string; title: string; body: string; action?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={styles.empty}>
      <T variant="mono" color={theme.mut}>
        {glyph}
      </T>
      <T variant="title">{title}</T>
      <T color={theme.mut}>{body}</T>
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8, borderRadius: radius.full },
  halo: { width: 16, height: 16, margin: -4, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  dotSlot: { width: 8, alignItems: "center" },
  tabular: { fontVariant: ["tabular-nums"] },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.xl,
    paddingBottom: space.sm,
  },
  sessionRow: { minHeight: ROW_MIN_HEIGHT, paddingHorizontal: space.lg, paddingVertical: 11, flexDirection: "row", alignItems: "center", gap: space.md },
  rowTitle: { fontFamily: fonts.sansMedium },
  needsYouRow: {
    minHeight: ROW_MIN_HEIGHT,
    marginHorizontal: space.md,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 11,
    borderRadius: radius.lg,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
  },
  command: { borderRadius: radius.md, flexGrow: 0 },
  commandContent: { padding: space.md },
  button: {
    minWidth: TAP,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  buttonText: { fontFamily: fonts.sansMedium, flexShrink: 1, textAlign: "center" },
  flex: { flex: 1 },
  scrim: { backgroundColor: SCRIM },
  sheet: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    paddingHorizontal: space.lg,
    paddingTop: space.xl,
    gap: space.md,
  },
  shrink: { flexShrink: 1 },
  pill: { borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: space.xxs },
  hostBar: {
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  hostRow: { minHeight: 64, paddingHorizontal: space.lg, flexDirection: "row", alignItems: "center", gap: space.md },
  hostDisc: { width: 40, height: 40, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  hostMeta: { flexDirection: "row", alignItems: "center", gap: space.sm },
  hostRowText: { flex: 1, gap: space.xxs },
  banner: {
    marginHorizontal: space.md,
    marginTop: space.md,
    borderRadius: radius.md,
    padding: space.md,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
  },
  bannerText: { flex: 1 },
  skeleton: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.lg },
  skeletonRow: { gap: space.sm },
  skeletonLine: { height: 14, borderRadius: radius.sm },
  stepRail: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm },
  railParts: { flexDirection: "row", gap: space.xs },
  railPart: { flex: 1, height: 3, borderRadius: 2, overflow: "hidden" },
  railFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, transformOrigin: "left" },
  railStill: { opacity: 0.5 },
  railText: { flexDirection: "row", alignItems: "center", gap: space.sm },
  railSweep: { position: "absolute", top: 0, bottom: 0, left: 0 },
  empty: { paddingHorizontal: space.lg, paddingVertical: space.xxl, gap: space.sm },
  screenHeader: {
    minHeight: ROW_MIN_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingRight: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center" },
  chip: {
    height: 32,
    maxWidth: 200,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
  },
  startRow: {
    minHeight: ROW_MIN_HEIGHT,
    marginHorizontal: space.lg,
    marginTop: space.md,
    paddingHorizontal: space.md,
    paddingVertical: 11,
    borderRadius: radius.lg,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
  },
  startWell: { width: startRow.well, height: startRow.well, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  segmented: { flexDirection: "row", height: segmented.height, borderRadius: radius.md, padding: segmented.inset },
  segment: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
    borderRadius: radius.md - segmented.inset,
  },
  segmentOn: { fontFamily: fonts.sansSemi },
  segmentBadge: { minWidth: 18, height: 18, borderRadius: radius.full, paddingHorizontal: space.xs, alignItems: "center", justifyContent: "center" },
  chipLarge: { height: TAP, maxWidth: 220, gap: space.sm, paddingHorizontal: space.md },
  emptyAction: { marginTop: space.md, alignItems: "flex-start" },
});
