// Hosts (DESIGN.md, Screen 2): the Macs this phone is paired with, with
// presence from each Mac's Cloud. Tapping an online Mac connects from the
// row, then opens the Host shell; a long press removes it from this phone.
// With none paired it is Connect your Mac: the steps to scan a Mac's code
// and have it allowed there, with Scan pairing code always in reach.

import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePairedHosts, useCurrentHost } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import { forgetPaired, hostName, type HostEntry } from "../host/paired";
import { hostRowState } from "../host/status";
import { preferences, secureStore } from "../platform/native";
import { currentHost } from "../services";
import { Button, HostRow, Sheet, SkeletonRows, T } from "../ui/components";
import { Check, Icon, ScanLine } from "../ui/icons";
import { fonts, radius, space } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { COPY, MS_PER_SECOND } from "../constants";

export function HostsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const nav = useRootNavigation();
  const { hosts, modes, loading, load } = usePairedHosts();
  const current = useCurrentHost();
  // A host being connected from its row; the shell opens once that settles.
  const [waiting, setWaiting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<HostEntry | null>(null);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  useEffect(() => {
    if (!waiting) return;
    if (current.host?.host_id !== waiting) return setWaiting(null);
    const status = current.view?.status;
    const settled = current.openError || (status && status !== "disconnected" && status !== "connecting" && status !== "handshaking");
    if (!settled) return;
    setWaiting(null);
    nav.navigate("Host");
  }, [waiting, current, nav]);

  const open = (host: HostEntry) => {
    void currentHost.select(host);
    // An offline host opens straight into its offline state.
    if (host.online) setWaiting(host.host_id);
    else nav.navigate("Host");
  };

  const remove = async (host: HostEntry) => {
    setRemoving(null);
    if (current.host?.host_id === host.host_id) await currentHost.clear();
    await forgetPaired(secureStore, preferences, host.host_id);
    await load();
  };

  const scan = () => nav.navigate("Pair", {});
  if (hosts?.length === 0) return <ConnectYourMac onScan={scan} />;

  const now = Math.floor(Date.now() / MS_PER_SECOND);
  return (
    <View style={[styles.page, { backgroundColor: theme.bg, paddingTop: insets.top }]}>
      <ScrollView
        refreshControl={<RefreshControl refreshing={loading && hosts !== null} onRefresh={() => void load()} tintColor={theme.mut} />}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + space.xl }]}
      >
        <T variant="display">Hosts</T>
        {hosts === null ? <SkeletonRows /> : null}
        {hosts?.length ? (
          <View style={[styles.card, { backgroundColor: theme.surface }]}>
            {hosts.map((item, i) => {
              const row = hostRowState(item, current, modes[item.host_id], now);
              return (
                <View key={item.host_id} style={i > 0 && [styles.divided, { borderTopColor: theme.line }]}>
                  <HostRow
                    testID={`host-${item.host_id}`}
                    name={hostName(item)}
                    meta={row.meta}
                    dot={row.dot}
                    onPress={() => open(item)}
                    onLongPress={() => setRemoving(item)}
                  />
                </View>
              );
            })}
          </View>
        ) : null}
        <View style={styles.add}>
          <Button testID="add-mac" kind="secondary" icon={ScanLine} label="Add a Mac" onPress={scan} />
        </View>
      </ScrollView>
      <Sheet visible={removing !== null} onClose={() => setRemoving(null)}>
        {removing ? (
          <View style={styles.sheet}>
            <T variant="title">Remove {hostName(removing)} from this phone?</T>
            <T color={theme.mut}>
              This phone forgets it. To stop this phone reaching it, remove the phone on the Mac too: Settings → Devices.
            </T>
            <Button tall testID="remove-mac" kind="destructive" label="Remove" onPress={() => void remove(removing)} />
            <Button tall kind="secondary" label={COPY.cancel} onPress={() => setRemoving(null)} />
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

type Mark = "done" | "now" | "todo";

/** Connect your Mac: open Zwiim there, scan its code, allow this phone there. */
function ConnectYourMac({ onScan }: { onScan(): void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.page,
        { backgroundColor: theme.bg, paddingTop: insets.top, paddingBottom: insets.bottom + space.xl },
      ]}
    >
      <ScrollView contentContainerStyle={styles.setup}>
        <T variant="display" testID="connect-your-mac">
          Connect your Mac
        </T>
        <View style={[styles.checklist, { backgroundColor: theme.surface }]}>
          <SetupItem first mark="now" title="Open Zwiim on your Mac" meta="Settings → Devices → Pair a device" />
          <SetupItem mark="todo" title="Scan the pairing code" meta="it lasts 5 minutes" />
          <SetupItem mark="todo" title="Click Allow on your Mac" meta="when it shows the same 4 digits as this phone" />
        </View>
        <T variant="callout" color={theme.mut}>
          No account needed on this phone.
        </T>
      </ScrollView>
      <View style={styles.setupActions}>
        <Button testID="scan-pairing-code" tall icon={ScanLine} label="Scan pairing code" onPress={onScan} />
      </View>
    </View>
  );
}

function SetupItem({ first, mark, title, meta }: { first?: boolean; mark: Mark; title: string; meta: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.item, { borderTopColor: theme.line }, first && styles.firstItem]}>
      {mark === "done" ? (
        <View style={[styles.mark, { backgroundColor: `${theme.done}2E` }]}>
          <Icon icon={Check} color={theme.done} size={13} />
        </View>
      ) : (
        <View style={[styles.mark, styles.ring, { borderColor: mark === "now" ? theme.accent : theme.faint }]}>
          {mark === "now" ? <View style={[styles.pip, { backgroundColor: theme.accent }]} /> : null}
        </View>
      )}
      <View style={styles.itemText}>
        <T style={styles.itemTitle} color={mark === "todo" ? theme.mut : theme.fg}>
          {title}
        </T>
        <T variant="monoSm" color={theme.mut}>
          {meta}
        </T>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  setup: { paddingHorizontal: space.lg, paddingTop: space.xl, gap: space.md },
  checklist: { borderRadius: radius.lg, overflow: "hidden", marginTop: space.sm },
  item: {
    flexDirection: "row",
    gap: space.md,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  mark: {
    width: 22,
    height: 22,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  firstItem: { borderTopWidth: 0 },
  ring: { borderWidth: 1.5 },
  pip: { width: 8, height: 8, borderRadius: radius.full },
  itemText: { flex: 1, gap: 3 },
  itemTitle: { fontFamily: fonts.sansMedium, lineHeight: 20 },
  setupActions: { paddingHorizontal: space.lg, gap: space.sm },
  list: { flexGrow: 1, paddingHorizontal: space.lg, paddingTop: space.xl, gap: space.md },
  card: { borderRadius: radius.lg, overflow: "hidden" },
  divided: { borderTopWidth: StyleSheet.hairlineWidth },
  add: { marginTop: "auto" },
  sheet: { gap: space.sm },
});
