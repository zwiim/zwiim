// Review all (DESIGN.md, Sessions tab): a bar above the tab bar says how many
// agents need the person, and its sheet walks every waiting request in one
// pass. The queue is fixed when it opens and grows as new requests arrive; it
// moves on when the host resolves the current request (answered here or
// anywhere else), never on the reply alone.

import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRootNavigation } from "../app/navigation";
import { elapsed, requestTitle, type SessionItem } from "../sessions/model";
import { queueView, requestKey, reviewBarText, syncQueue, type Waiting } from "../sessions/queue";
import { Button, Sheet, T } from "../ui/components";
import { ChevronRight, Icon } from "../ui/icons";
import { TAB_BAR_HEIGHT, tabBarBottom } from "../ui/floating";
import { FLOATING_SHADOW, fonts, motion, PRESSED_OPACITY, radius, space } from "../ui/tokens";
import { COPY } from "../constants";
import { useTheme } from "../ui/theme";
import { RequestBody, RequestControls, useRespond } from "./requests";

/** The request titles' line on the bar, dimmed against its title. */
const LINE_OPACITY = 0.75;

/** The bar over the Sessions tab while requests wait; it opens the queue. */
export function ReviewBar({
  needsYou,
  onPress,
  onLayout,
}: {
  needsYou: readonly SessionItem[];
  onPress(): void;
  onLayout(e: LayoutChangeEvent): void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { title, line } = reviewBarText(needsYou);
  return (
    <Pressable
      testID="review-all"
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${line}. ${COPY.reviewAll}`}
      onPress={onPress}
      onLayout={onLayout}
      style={({ pressed }) => [
        styles.bar,
        {
          backgroundColor: theme.need,
          bottom: tabBarBottom(insets.bottom) + TAB_BAR_HEIGHT + space.sm,
        },
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.barText}>
        <T color={theme.needInk} style={styles.barTitle} numberOfLines={1}>
          {title}
        </T>
        <T variant="callout" color={theme.needInk} style={styles.barLine} numberOfLines={1}>
          {line}
        </T>
      </View>
      <View style={[styles.go, { backgroundColor: theme.needInk }]}>
        <T variant="callout" color={theme.need} style={styles.goText}>
          {COPY.reviewAll}
        </T>
        <Icon icon={ChevronRight} color={theme.need} size={16} />
      </View>
    </Pressable>
  );
}

/** The queue: every waiting request, one after another, then "All clear". */
export function QueueSheet({
  visible,
  onClose,
  needsYou,
  hostName,
  now,
}: {
  visible: boolean;
  onClose(): void;
  needsYou: readonly SessionItem[];
  hostName: string;
  now: number;
}) {
  const theme = useTheme();
  const [queue, setQueue] = useState<readonly string[]>([]);
  // Opened with what waits now; anything that arrives later joins the end.
  const synced = visible ? syncQueue(queue, needsYou) : queue;
  if (synced !== queue) setQueue(synced);
  useEffect(() => {
    if (!visible) setQueue([]);
  }, [visible]);
  const view = queueView(synced, needsYou);
  const currentKey = view.current ? requestKey(view.current) : null;

  // A light tap each time the queue moves on to another request.
  const shownKey = useRef<string | null>(null);
  useEffect(() => {
    if (visible && shownKey.current && currentKey !== shownKey.current) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    shownKey.current = visible ? currentKey : null;
  }, [visible, currentKey]);

  return (
    <Sheet visible={visible} onClose={onClose}>
      <View testID="queue-sheet" style={styles.sheet}>
        {view.total ? (
          <View testID="queue-progress" style={styles.progress}>
            {view.done.map((done, i) => (
              <View
                key={synced[i]}
                style={[
                  styles.segment,
                  {
                    backgroundColor: done || i === view.position - 1 ? theme.need : theme.lineStrong,
                  },
                ]}
              />
            ))}
          </View>
        ) : null}
        {view.current ? (
          <>
            <T variant="monoSm" color={theme.mut} style={styles.tabular}>
              {view.position} of {view.total}
            </T>
            <QueueCard
              key={currentKey}
              item={view.current}
              more={view.more}
              hostName={hostName}
              now={now}
              onClose={onClose}
            />
          </>
        ) : (
          <View style={styles.clear}>
            <T variant="title">All clear</T>
            <T color={theme.mut}>Nothing needs you</T>
            <Button testID="queue-done" tall label="Done" onPress={onClose} />
          </View>
        )}
      </View>
    </Sheet>
  );
}

/** One request in the queue: whose, what it asks, and its answers. */
function QueueCard({
  item,
  more,
  hostName,
  now,
  onClose,
}: {
  item: Waiting;
  more: boolean;
  hostName: string;
  now: number;
  onClose(): void;
}) {
  const theme = useTheme();
  const nav = useRootNavigation();
  const { height } = useWindowDimensions();
  // A plan handed off opens its new session; the queue gets out of the way.
  const { sending, error, send } = useRespond(item.session_id, item.request.request_id, hostName, onClose);
  const answer = (a: Parameters<typeof send>[0], key: string) => void send(a, key);
  const meta = [item.agent, item.workspace].filter(Boolean).join(" · ");
  // A tap meant for the request that just left must not land on this one.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), motion.short);
    return () => clearTimeout(t);
  }, []);
  const openSession = () => {
    onClose();
    nav.navigate("Session", { session_id: item.session_id });
  };
  return (
    <View style={styles.card} pointerEvents={ready ? "auto" : "none"}>
      <View style={styles.meta}>
        <T variant="monoSm" color={theme.mut} numberOfLines={1} style={styles.flex}>
          {meta || "agent"}
        </T>
        <T variant="monoSm" color={theme.needText} style={styles.tabular}>
          {item.waitingSince ? `Waiting ${elapsed(item.waitingSince, now)}` : "Waiting"}
        </T>
      </View>
      <T numberOfLines={2} style={styles.sessionTitle}>
        {item.title}
      </T>
      <T variant="title" numberOfLines={3}>
        {requestTitle(item.request)}
      </T>
      <ScrollView
        style={[styles.body, { maxHeight: height * 0.4 }]}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
      >
        <RequestBody request={item.request} sending={sending} more={more} onAnswer={answer} />
      </ScrollView>
      <Button testID="queue-open-session" kind="ghost" label="Open the session ›" onPress={openSession} />
      <RequestControls session_id={item.session_id} request={item.request} sending={sending} more={more} onAnswer={answer} />
      {error ? (
        <T variant="callout" color={theme.err} testID="queue-error">
          {error}
        </T>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  pressed: { opacity: PRESSED_OPACITY },
  bar: {
    position: "absolute",
    left: space.lg,
    right: space.lg,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: 10,
    paddingRight: 10,
    paddingLeft: space.lg,
    borderRadius: radius.sheet,
    ...FLOATING_SHADOW,
  },
  barText: { flex: 1, minWidth: 0 },
  barTitle: { fontFamily: fonts.sansSemi },
  barLine: { opacity: LINE_OPACITY },
  go: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: radius.md,
  },
  goText: { fontFamily: fonts.sansSemi },
  // Everything above the answers gives way first, so they stay on screen.
  sheet: { gap: space.md, flexShrink: 1 },
  progress: { flexDirection: "row", gap: space.xs },
  segment: { flex: 1, height: 4, borderRadius: 2 },
  card: { gap: space.sm, flexShrink: 1 },
  meta: { flexDirection: "row", alignItems: "center", gap: space.sm },
  sessionTitle: { fontFamily: fonts.sansSemi },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { gap: space.md },
  clear: { gap: space.sm, paddingVertical: space.lg },
});
