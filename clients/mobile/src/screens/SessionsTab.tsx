// The Sessions tab (DESIGN.md, Screen 4): every session of the host, what
// waits for the user first. NEEDS YOU rows open the request sheet; WORKING
// and RECENT rows open the session; `+` starts a new one.
// Everything follows the host's feed and each live session's stream, so it
// updates without a refresh and rebuilds itself after a reconnect.

import { memo, useCallback, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useCurrentHost, useHostState, useNow } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import { elapsed, requestTitle, sessionLook, sessionSections, type SessionItem } from "../sessions/model";
import { requestKey, sessionsSummary, type Waiting } from "../sessions/queue";
import { currentHost } from "../services";
import {
  Button,
  EmptyState,
  NeedsYouRow,
  SectionHeader,
  SessionRow,
  T,
  type DotState,
} from "../ui/components";
import { Icon, Plus } from "../ui/icons";
import { space, TAP } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { ConnectingPlaceholder, HostFrame, useHostName } from "./HostFrame";
import { QueueSheet, ReviewBar } from "./QueueSheet";
import { RequestSheet } from "./requests";
import { COPY } from "../constants";

/** A row's mono meta: agent · workspace · what it is doing or its state. */
export function sessionMeta(item: SessionItem): string {
  const doing = item.state === "working" ? (item.activity ?? "working") : sessionLook(item.state).label;
  return [item.agent, item.workspace, doing].filter(Boolean).join(" · ");
}

/**
 * One session's row, drawn again only when what it shows changes: the tab
 * re-renders on every clock tick and host update, with up to RECENT_LIMIT rows.
 */
const SessionListRow = memo(function SessionListRow({
  session_id,
  title,
  meta,
  dot,
  time,
  onOpen,
}: {
  session_id: string;
  title: string;
  meta: string;
  dot: DotState;
  time: string;
  onOpen(session_id: string): void;
}) {
  return (
    <SessionRow
      testID={`session-${session_id}`}
      title={title}
      meta={meta}
      dot={dot}
      time={time}
      onPress={() => onOpen(session_id)}
    />
  );
});

const ago = (ms: number, now: number) => {
  const e = elapsed(ms, now);
  return e === "now" ? e : `${e} ago`;
};

export function SessionsTab() {
  const theme = useTheme();
  const nav = useRootNavigation();
  const name = useHostName();
  const state = useHostState();
  const sections = useMemo(
    () => sessionSections(state, currentHost.requestSeenAt),
    [state.workspaces, state.sessionsByWorkspace, state.freeSessions, state.sessions],
  );
  const now = useNow(sections.needsYou.length > 0 || sections.working.length > 0);
  const open = useCallback((session_id: string) => nav.navigate("Session", { session_id }), [nav]);
  const create = () => nav.navigate("NewSession");
  // The request whose sheet is open, by key, so it closes once the host resolves it.
  const [reviewing, setReviewing] = useState<string | null>(null);
  const waiting = sections.needsYou as Waiting[];
  const shown = waiting.find((i) => requestKey(i) === reviewing) ?? null;
  const lastShown = useRef<Waiting | null>(null);
  if (shown) lastShown.current = shown;
  const sheetItem = shown ?? lastShown.current;
  const [queueOpen, setQueueOpen] = useState(false);
  const [barHeight, setBarHeight] = useState(0);
  const live = useCurrentHost().view?.status === "live";
  const showBar = live && waiting.length > 0;

  const row = (item: SessionItem, time: string) => (
    <SessionListRow
      key={item.session_id}
      session_id={item.session_id}
      title={item.title}
      meta={sessionMeta(item)}
      dot={sessionLook(item.state).dot}
      time={time}
      onOpen={open}
    />
  );

  let body;
  if (!sections.loaded) body = <ConnectingPlaceholder />;
  else if (!sections.needsYou.length && !sections.working.length && !sections.recent.length) {
    body = (
      <EmptyState
        glyph="●"
        title="No sessions yet"
        body={`Sessions you start in Zwiim on ${name} show up here.`}
        action={<Button label={COPY.newSession} onPress={create} testID="sessions-new-empty" />}
      />
    );
  } else {
    body = (
      <>
        {sections.needsYou.length ? (
          <View testID="needs-you">
            <SectionHeader title="Needs you" count={sections.needsYou.length} color={theme.needText} />
            {waiting.map((item) => (
              <NeedsYouRow
                key={requestKey(item)}
                testID={`request-${item.session_id}`}
                title={item.title}
                ask={requestTitle(item.request)}
                where={item.workspace}
                wait={item.waitingSince ? elapsed(item.waitingSince, now) : "now"}
                onPress={() => setReviewing(requestKey(item))}
              />
            ))}
          </View>
        ) : null}
        {sections.working.length ? (
          <View testID="working">
            <SectionHeader title="Working" count={sections.working.length} />
            {sections.working.map((item) => row(item, elapsed(item.updatedAt, now)))}
          </View>
        ) : null}
        {sections.recent.length ? (
          <View testID="recent">
            <SectionHeader title="Recent" />
            {sections.recent.map((item) => row(item, ago(item.updatedAt, now)))}
            {sections.more ? (
              <T variant="monoSm" color={theme.mut} style={styles.more}>
                +{sections.more} older
              </T>
            ) : null}
          </View>
        ) : null}
      </>
    );
  }
  const accessory = (
    <Pressable accessibilityRole="button" accessibilityLabel={COPY.newSession} onPress={create} style={styles.add} testID="sessions-new">
      <Icon icon={Plus} color={theme.fg} size={24} />
    </Pressable>
  );
  return (
    <View style={styles.page}>
      <HostFrame
        title={COPY.tabSessions}
        subtitle={sessionsSummary(sections)}
        accessory={accessory}
        bottomExtra={showBar ? barHeight + space.sm : 0}
      >
        {body}
        {sheetItem ? (
          <RequestSheet
            // One sheet per request, so a draft (plan feedback, picks) never carries over.
            key={requestKey(sheetItem)}
            visible={shown !== null}
            onClose={() => setReviewing(null)}
            session_id={sheetItem.session_id}
            free={sheetItem.free}
            request={sheetItem.request}
            hostName={name}
          />
        ) : null}
      </HostFrame>
      {showBar ? (
        <ReviewBar
          needsYou={waiting}
          onPress={() => setQueueOpen(true)}
          onLayout={(e) => setBarHeight(e.nativeEvent.layout.height)}
        />
      ) : null}
      <QueueSheet visible={queueOpen} onClose={() => setQueueOpen(false)} needsYou={waiting} hostName={name} now={now} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  more: { paddingHorizontal: space.lg, paddingTop: space.sm },
  add: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center" },
});
