// A working tool an agent showed in the chat (Agent UI): its title, open by
// default, and the surface drawn with the phone's own parts. It works out its
// values itself; a button's tap goes to the agent. Full screen shows the same
// copy on the whole phone.

import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { LayoutDashboard, Maximize2 } from "lucide-react-native";
import type { AgentUiCard as Card } from "@zwiim/sdk";
import { T } from "../ui/components";
import { ChevronDown, Icon } from "../ui/icons";
import { PRESSED_OPACITY, radius, space, TAP } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { LiveSurface } from "./live";

/** Surfaces the person folded while the app runs, by session and surface, so a recycled row comes back folded. */
const folded = new Set<string>();

export function AgentUiCard({ sessionId, card, onExpand }: { sessionId: string; card: Card; onExpand(): void }) {
  const theme = useTheme();
  const key = `${sessionId}/${card.surface_id}`;
  const [open, setOpen] = useState(() => !folded.has(key));
  const toggle = () => {
    if (open) folded.add(key);
    else folded.delete(key);
    setOpen(!open);
  };
  return (
    <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      <View style={[styles.head, open && { borderBottomColor: theme.line, borderBottomWidth: StyleSheet.hairlineWidth }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={card.title}
          accessibilityState={{ expanded: open }}
          onPress={toggle}
          style={({ pressed }) => [styles.title, pressed && { opacity: PRESSED_OPACITY }]}
        >
          <View style={!open && styles.turned}>
            <Icon icon={ChevronDown} color={theme.mut} size={16} />
          </View>
          <Icon icon={LayoutDashboard} color={theme.mut} size={16} />
          <T variant="callout" numberOfLines={1} style={styles.flex}>
            {card.title}
          </T>
        </Pressable>
        {open && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open ${card.title} full screen`}
            onPress={onExpand}
            style={({ pressed }) => [styles.expand, pressed && { opacity: PRESSED_OPACITY }]}
          >
            <Icon icon={Maximize2} color={theme.mut} size={16} />
          </Pressable>
        )}
      </View>
      {open && (
        <View style={styles.body}>
          <LiveSurface sessionId={sessionId} card={card} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center" },
  title: { flex: 1, minHeight: TAP, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md },
  turned: { transform: [{ rotate: "-90deg" }] },
  expand: { width: TAP, height: TAP, alignItems: "center", justifyContent: "center" },
  body: { padding: space.md },
});
