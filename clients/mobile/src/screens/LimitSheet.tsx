// The sheet at a relay limit (browser design 15.6, DESIGN.md Global States):
// what stopped, when it resets, and what still works. Shown once each time
// the limit is hit, with the usage the last ticket brought, if any.

import type { CloudUsage } from "@zwiim/sdk";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { limitSheet, relayUsage, type RelayLimit } from "../host/usage";
import { Button, Sheet, T } from "../ui/components";
import { space } from "../ui/tokens";
import { useTheme } from "../ui/theme";

export function LimitSheet({
  limit,
  hit,
  hostId,
  hostName,
}: {
  limit: RelayLimit;
  hit: boolean;
  hostId: string;
  hostName: string;
}) {
  const theme = useTheme();
  const [shown, setShown] = useState<{ usage: CloudUsage | null } | null>(null);
  useEffect(() => {
    if (hit) setShown({ usage: relayUsage.get(hostId) });
  }, [hit, hostId]);

  const sheet = shown ? limitSheet(limit, shown.usage, hostName) : null;
  return (
    <Sheet visible={sheet !== null} onClose={() => setShown(null)}>
      {sheet ? (
        <View style={styles.body}>
          <T variant="title">{sheet.title}</T>
          {sheet.lines.map((line) => (
            <T key={line} color={theme.mut}>
              {line}
            </T>
          ))}
          <Button tall label="OK" onPress={() => setShown(null)} />
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.sm },
});
