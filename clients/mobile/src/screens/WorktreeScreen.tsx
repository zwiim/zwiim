// A worktree with no session yet (DESIGN.md, Screen 5): the session screen's
// header and tools over an empty chat, with Start a session here. Opened from
// a Workspaces row. Once the worktree lists a session, that session takes its
// place; starting one replaces this screen too, so Back never returns to an
// empty screen that would jump straight forward again.

import { useEffect } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useHostState } from "../app/hooks";
import type { RootStack } from "../app/navigation";
import { contextLabel } from "../host/workspace";
import { sessionToOpen } from "../sessions/worktree";
import { currentHost } from "../services";
import { Button, EmptyState, T } from "../ui/components";
import { ChevronLeft, Icon } from "../ui/icons";
import { space, TAP } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { ConnectingPlaceholder } from "./HostFrame";
import { PrPill } from "./PrPanel";
import { useWorktreeTools, WorktreeSideButton, WorktreeToolsDrawer } from "./WorktreeTools";
import { COPY } from "../constants";

export function WorktreeScreen({ route, navigation }: NativeStackScreenProps<RootStack, "Worktree">) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { workspace_id } = route.params;
  const state = useHostState();
  const tools = useWorktreeTools(workspace_id, { session_id: null });
  const { worktree, workspace } = tools;
  const label = contextLabel(state.workspaces, workspace_id);
  const name = label?.worktree ?? worktree?.label ?? "";
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("Host"));

  // A session here (started on the Mac, or by this phone) takes this screen's place.
  const first = worktree ? sessionToOpen(worktree.sessions, currentHost.lastSession(workspace_id)) : null;
  useEffect(() => {
    if (first) navigation.replace("Session", { session_id: first });
  }, [first]);

  let body;
  if (state.workspaces === null) body = <ConnectingPlaceholder loads="workspaces" />;
  else if (!workspace || !worktree) {
    body = (
      <EmptyState
        glyph="✕"
        title="This worktree is gone"
        body="It was archived or removed."
        action={<Button kind="secondary" label={COPY.back} onPress={back} />}
      />
    );
  } else {
    body = (
      <EmptyState glyph="●" title={`No sessions in ${name} yet`} body="Start one and it will work in this worktree." />
    );
  }

  return (
    <View style={[styles.page, { backgroundColor: theme.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: theme.line }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={COPY.back} onPress={back} style={styles.back} testID="worktree-back">
          <Icon icon={ChevronLeft} color={theme.fg} size={24} />
        </Pressable>
        <View style={styles.headerText}>
          <T variant="headline" numberOfLines={1} testID="worktree-title">
            {name}
          </T>
          <View style={styles.subtitle}>
            {label?.workspace ? (
              <T variant="callout" color={theme.mut} numberOfLines={1} style={styles.shrink}>
                {label.workspace}
              </T>
            ) : null}
            {tools.head.pill && workspace ? <PrPill look={tools.head.pill} onPress={() => tools.setTool("pr")} /> : null}
          </View>
        </View>
      </View>
      <View style={styles.page}>
        {body}
        {workspace && worktree ? <WorktreeSideButton tools={tools} draggable /> : null}
      </View>
      {workspace && worktree ? (
        <View style={[styles.foot, { paddingBottom: Math.max(insets.bottom, space.sm) }]}>
          <Button
            tall
            label="Start a session here"
            onPress={() => navigation.replace("NewSession", { workspace_id })}
            testID="worktree-start"
          />
        </View>
      ) : null}
      {/* Nothing here takes a prompt: no session to ask. */}
      <WorktreeToolsDrawer tools={tools} canAsk={false} onAskFix={() => {}} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingRight: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center" },
  headerText: { flex: 1, minWidth: 0, paddingVertical: space.xs },
  subtitle: { flexDirection: "row", alignItems: "center", gap: space.sm, overflow: "hidden" },
  shrink: { flexShrink: 1 },
  foot: { paddingHorizontal: space.lg, paddingTop: space.sm },
});
