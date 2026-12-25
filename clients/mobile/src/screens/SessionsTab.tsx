// The Sessions tab (DESIGN.md, Screen 4): every session of the host, what
// waits for the user first. NEEDS YOU rows open the request sheet; WORKING
// and RECENT rows open the session; the start row at the top starts a new one.
// Everything follows the host's feed and each live session's stream, so it
// updates without a refresh and rebuilds itself after a reconnect.

import { memo, useCallback, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { supportsFreeSessions } from "@zwiim/sdk";
import { useCurrentHost, useHostState, useNow } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import { elapsed, requestTitle, sessionLook, sessionMeta, sessionPlace, sessionSections, waitingIn, type SessionItem } from "../sessions/model";
import { requestKey, type Waiting } from "../sessions/queue";
import { filesTarget, startRowSub } from "../sessions/start";
import { currentHost } from "../services";
import {
  NeedsYouRow,
  SectionHeader,
  Segmented,
  SessionRow,
  StartRow,
  T,
  type DotState,
} from "../ui/components";
import { space } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { ConnectingPlaceholder, HostFrame, useHostName } from "./HostFrame";
import { QueueSheet, ReviewBar } from "./QueueSheet";
import { RequestSheet } from "./requests";
import { COPY } from "../constants";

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
  const { view: connection, sessionsView } = useCurrentHost();
  // Chats and workspaces' sessions have a switch each only on a Host that has chats; an older one lists what it has.
  const hasChats = supportsFreeSessions(connection?.compat ?? null);
  const shownView = hasChats ? sessionsView : "workspaces";
  const inChats = shownView === "chats";
  // What waits is counted across both views: the review bar and the queue are for everything that needs you.
  const everyone = useMemo(
    () => sessionSections(state, currentHost.requestSeenAt),
    [state.workspaces, state.sessionsByWorkspace, state.freeSessions, state.sessions],
  );
  const sections = useMemo(
    () => (hasChats ? sessionSections(state, currentHost.requestSeenAt, shownView) : everyone),
    [everyone, hasChats, shownView],
  );
  const now = useNow(sections.needsYou.length > 0 || sections.working.length > 0);
  const open = useCallback((session_id: string) => nav.navigate("Session", { session_id }), [nav]);
  const create = () => (inChats ? nav.navigate("NewSession", { chat: true }) : nav.navigate("NewSession"));
  // Where the start row's New session would start: the same default as New session's own.
  const { workspaceId } = useCurrentHost();
  const startsIn = filesTarget(state.workspaces, workspaceId, state.sessionsByWorkspace);
  // The request whose sheet is open, by key, so it closes once the host resolves it.
  const [reviewing, setReviewing] = useState<string | null>(null);
  const waiting = everyone.needsYou as Waiting[];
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
      meta={sessionMeta(item, inChats)}
      dot={sessionLook(item.state).dot}
      time={time}
      onOpen={open}
    />
  );

  let body;
  if (!sections.loaded) body = <ConnectingPlaceholder />;
  else if (!sections.needsYou.length && !sections.working.length && !sections.recent.length) {
    // The start row above is the one way to create: this only says what is here.
    body = (
      <T color={theme.mut} style={styles.none} testID="sessions-empty">
        {inChats
          ? "No chats yet. Ask anything here, then move a chat into a worktree when it should work on a project."
          : `No sessions yet. Sessions you start in Zwiim on ${name} show up here.`}
      </T>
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
                where={sessionPlace(item, inChats)}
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
  return (
    <View style={styles.page}>
      <HostFrame
        bottomExtra={showBar ? barHeight + space.sm : 0}
      >
        {hasChats && sections.loaded ? (
          <View style={styles.switch}>
            <Segmented
              label="Show"
              value={shownView}
              onChange={(v) => currentHost.chooseSessionsView(v)}
              options={[
                // The segment not shown says how many of its sessions wait on you.
                { value: "workspaces", label: COPY.tabWorkspaces, badge: inChats ? waitingIn(everyone.needsYou, "workspaces") : 0 },
                { value: "chats", label: COPY.chats, badge: inChats ? 0 : waitingIn(everyone.needsYou, "chats") },
              ]}
              testID="sessions-view"
            />
          </View>
        ) : null}
        {sections.loaded ? (
          <StartRow
            title={inChats ? COPY.newChat : COPY.newSession}
            sub={startRowSub(startsIn, shownView)}
            onPress={create}
            testID="sessions-new"
          />
        ) : null}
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
  switch: { paddingHorizontal: space.lg, paddingTop: space.sm },
  none: { paddingHorizontal: space.lg, paddingTop: space.lg },
});
