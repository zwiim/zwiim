// The frame of every Host tab (DESIGN.md, Information Architecture): the
// Host bar with its switcher, the connection's banner, the tab's title, then
// the tab. Content shows only while live; while reconnecting it stays,
// dimmed, unless the host itself is offline.

import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { hostName } from "../account/hosts";
import { useAccount } from "../app/account";
import { useAccountHosts, useCurrentHost, useNow } from "../app/hooks";
import { useRootNavigation } from "../app/navigation";
import { connectionText, connectStep, hostProblem, hostRowState } from "../host/status";
import { currentHost } from "../services";
import { Banner, Button, HostBar, HostRow, Sheet, SkeletonRows, T } from "../ui/components";
import { floatingBarSpace } from "../ui/floating";
import { space } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { CONNECT_STEP_COPY, COPY, MS_PER_SECOND } from "../constants";

/**
 * A tab's frame: the Host bar, the connection's banner, then the tab. The
 * tab shows only while live (dimmed while reconnecting, hidden while the host
 * is offline) unless `always`. `accessory` sits in the title row. `fill`: no
 * title, and the tab fills the rest of the screen and scrolls itself.
 */
export function HostFrame({
  title,
  subtitle,
  always,
  accessory,
  fill,
  bottomExtra = 0,
  loads,
  children,
}: {
  title?: string;
  /** A line under the title, such as what works and what waits. */
  subtitle?: string | null;
  always?: boolean;
  accessory?: ReactNode;
  fill?: boolean;
  /** Room for something floating above the tab bar (the review bar). */
  bottomExtra?: number;
  /** What the placeholder says is loading once connected (default sessions). */
  loads?: Loads;
  children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { host, view, openError } = useCurrentHost();
  const now = useNow(view?.status === "reconnecting" && view.retryAt !== null);
  const [switching, setSwitching] = useState(false);
  const { signOut } = useAccount();
  if (!host) return null;
  const name = hostName(host);
  const text = connectionText(view, now);
  const problem = hostProblem(view, openError, name);
  const banner = problem?.kind === "banner" ? problem : null;
  const status = view?.status;
  const clearance = floatingBarSpace(insets.bottom, bottomExtra);

  let content: ReactNode = null;
  if (always || status === "live") content = children;
  else if (status === "reconnecting" && view?.error?.code !== "host_offline") {
    // Last-known state, not actionable, under any banner but "offline".
    content = (
      <View style={[styles.dim, fill && styles.page]} pointerEvents="none">
        {children}
      </View>
    );
  } else if (banner) content = null;
  else if (!openError) content = <ConnectingPlaceholder loads={loads} />;

  return (
    <View style={[styles.page, { backgroundColor: theme.bg, paddingTop: insets.top }]}>
      <HostBar name={name} dot={text.dot} pill={text.pill} onPress={() => setSwitching(true)} />
      {banner ? (
        <Banner
          text={banner.text}
          action={
            banner.action === "switch" ? (
              <Button kind="secondary" label="Switch" onPress={() => void currentHost.setMode("auto")} />
            ) : banner.action === "sign_in" ? (
              <Button kind="secondary" label={COPY.signIn} onPress={() => void signOut()} />
            ) : (
              <Button kind="secondary" label={COPY.retry} onPress={() => currentHost.retry()} />
            )
          }
        />
      ) : null}
      {fill ? (
        <View style={[styles.page, { paddingBottom: clearance }]}>{content}</View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: clearance }} keyboardShouldPersistTaps="handled">
          <View style={styles.titleRow}>
            <T variant="display" style={styles.title}>
              {title}
            </T>
            {accessory && status === "live" ? accessory : null}
          </View>
          {subtitle && status === "live" ? (
            <T variant="callout" color={theme.mut} style={styles.subtitle} testID="frame-subtitle">
              {subtitle}
            </T>
          ) : null}
          {content}
        </ScrollView>
      )}
      <HostSwitcher visible={switching} onClose={() => setSwitching(false)} />
    </View>
  );
}

/**
 * What stands in for a Host tab's content until the host's first state is
 * here: a line naming how far connecting has got, over breathing rows.
 */
export function ConnectingPlaceholder({ loads = "sessions" }: { loads?: Loads }) {
  const theme = useTheme();
  const { host, view } = useCurrentHost();
  const step = connectStep(view);
  const text =
    step === "reaching"
      ? CONNECT_STEP_COPY.reaching(host ? hostName(host) : "")
      : step === "securing"
        ? CONNECT_STEP_COPY.securing
        : step === "loading"
          ? loads === "workspaces"
            ? CONNECT_STEP_COPY.loadingWorkspaces
            : CONNECT_STEP_COPY.loadingSessions
          : null;
  return (
    <View>
      {text ? (
        <T variant="callout" color={theme.mut} style={styles.step} accessibilityLiveRegion="polite" testID="connect-step">
          {text}
        </T>
      ) : null}
      <SkeletonRows />
    </View>
  );
}

/** What a Host tab loads once connected. */
type Loads = "sessions" | "workspaces";

export function useHostName(): string {
  const { host } = useCurrentHost();
  return host ? hostName(host) : "";
}

/** The Host switcher (DESIGN.md, Key Flow 6): pick a host, the bar follows at once. */
function HostSwitcher({ visible, onClose }: { visible: boolean; onClose(): void }) {
  const theme = useTheme();
  const nav = useRootNavigation();
  const current = useCurrentHost();
  const { hosts, modes, unreachable, load } = useAccountHosts();
  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  const now = Math.floor(Date.now() / MS_PER_SECOND);
  return (
    <Sheet visible={visible} onClose={onClose}>
      <T variant="title">Hosts</T>
      {unreachable ? <T color={theme.mut}>Can't reach Zwiim Cloud.</T> : hosts === null ? <SkeletonRows count={2} /> : null}
      <View style={styles.switcher}>
        {(hosts ?? []).map((h) => {
          const row = hostRowState(h, current, modes[h.host_id], now);
          return (
            <HostRow
              key={h.host_id}
              testID={`switch-${h.host_id}`}
              name={hostName(h)}
              meta={h.host_id === current.host?.host_id ? `${row.meta} · this Host` : row.meta}
              dot={row.dot}
              onPress={() => {
                onClose();
                if (!h.paired) nav.navigate("Pair", { host: h });
                else void currentHost.select(h);
              }}
            />
          );
        })}
      </View>
      <Button
        tall
        kind="secondary"
        label="All Hosts"
        onPress={() => {
          onClose();
          nav.navigate("Hosts");
        }}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm },
  title: { flex: 1 },
  subtitle: { paddingHorizontal: space.lg, marginTop: -space.xs, paddingBottom: space.sm },
  step: { paddingHorizontal: space.lg, paddingTop: space.lg, textAlign: "center" },
  dim: { opacity: 0.6 },
  switcher: { marginHorizontal: -space.lg },
});
