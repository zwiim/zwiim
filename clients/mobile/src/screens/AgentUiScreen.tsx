// An Agent UI surface on the whole phone, opened from its chat card: the same
// copy, so the person's values follow them here and back.

import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { ScrollView, StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import type { RootStack } from "../app/navigation";
import { LiveSurface } from "../agent-ui/live";
import { ScreenHeader } from "../ui/components";
import { space } from "../ui/tokens";
import { Page, useBack } from "./FilesScreens";

export function AgentUiScreen({ route, navigation }: NativeStackScreenProps<RootStack, "AgentUi">) {
  const { session_id, surface_id, shown_at, title } = route.params;
  const back = useBack(navigation);
  return (
    <Page header={<ScreenHeader title={title} onBack={back} close testID="agent-ui" />}>
      <GestureHandlerRootView style={styles.flex}>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <LiveSurface sessionId={session_id} card={{ surface_id, shown_at }} />
        </ScrollView>
      </GestureHandlerRootView>
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: space.lg, gap: space.md },
});
