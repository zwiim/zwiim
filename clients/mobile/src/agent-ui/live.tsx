// A surface kept live on the phone: read from the Host, the agent's updates
// applied on top of the person's values, their buttons sent to the agent and
// their links asked about first. The chat card and the full-screen view both
// draw through it, from the same copy.

import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Linking } from "react-native";
import { isWebUrl, type SurfaceAction } from "@zwiim/agent-ui";
import type { AgentUiCard } from "@zwiim/sdk";
import { currentHost } from "../services";
import { Button, Sheet, T } from "../ui/components";
import { useTheme } from "../ui/theme";
import { COPY } from "../constants";
import { copyKey, surfaceCopies } from "./copies";
import { SurfaceView } from "./surface";

/** The locale the phone writes numbers, money and dates in. */
const locale = () => Intl.NumberFormat().resolvedOptions().locale;

type Card = Pick<AgentUiCard, "surface_id" | "shown_at">;

/**
 * The surface's copy, `null` until first read, or `failed`. The Host's copy
 * is read each time it mounts and replaces the person's only when the agent
 * changed it since; an update one version on applies on top, a gap reads it
 * again.
 */
export function useLiveSurface(sessionId: string, card: Card) {
  const key = copyKey(sessionId, card);
  const state = useSyncExternalStore(
    useCallback((changed: () => void) => surfaceCopies.subscribe(key, changed), [key]),
    () => surfaceCopies.get(key) ?? null,
  );
  const [failed, setFailed] = useState(false);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    currentHost
      .openAgentUi(sessionId, card.surface_id)
      .then((opened) => {
        if (!live) return;
        surfaceCopies.open(key, opened, locale());
        setFailed(false);
      })
      .catch(() => live && !surfaceCopies.get(key) && setFailed(true));
    return () => {
      live = false;
    };
  }, [key, sessionId, card.surface_id, reads]);
  useEffect(
    () =>
      currentHost.onAgentUi((event) => {
        if (event.session_id !== sessionId || event.surface_id !== card.surface_id) return;
        if (surfaceCopies.event(key, event) === "reread") setReads((n) => n + 1);
      }),
    [key, sessionId, card.surface_id],
  );
  return { state, failed };
}

/** The surface drawn live, or what stands in for it while it opens or when it can't. */
export function LiveSurface({ sessionId, card }: { sessionId: string; card: Card }) {
  const theme = useTheme();
  const key = copyKey(sessionId, card);
  const { state, failed } = useLiveSurface(sessionId, card);
  const [link, setLink] = useState<string | null>(null);
  // Only a web link is asked about; any other scheme (`tel:`, an app's) is never opened.
  const onOpenUrl = useCallback((url: string) => isWebUrl(url) && setLink(url.trim()), []);
  const setValue = useCallback((pointer: string, value: unknown) => surfaceCopies.setValue(key, pointer, value), [key]);
  const onAction = useCallback(
    (action: SurfaceAction) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void currentHost.sendAgentUiAction(sessionId, card.surface_id, action).catch(() => {});
    },
    [sessionId, card.surface_id],
  );
  if (!state) {
    return (
      <T variant="callout" color={theme.mut}>
        {failed ? "This UI couldn't open." : "Opening…"}
      </T>
    );
  }
  return (
    <>
      <SurfaceView state={state} setValue={setValue} onAction={onAction} onOpenUrl={onOpenUrl} />
      <LinkSheet url={link} onClose={() => setLink(null)} />
    </>
  );
}

/** "This UI wants to open" a link: the person says Open or Cancel first. */
function LinkSheet({ url, onClose }: { url: string | null; onClose(): void }) {
  const theme = useTheme();
  return (
    <Sheet visible={url !== null} onClose={onClose}>
      <T variant="title">Open this link?</T>
      <T color={theme.mut}>This UI wants to open a page in your browser.</T>
      <T variant="mono" selectable>
        {url ?? ""}
      </T>
      <Button
        tall
        label="Open"
        onPress={() => {
          if (url) void Linking.openURL(url).catch(() => {});
          onClose();
        }}
      />
      <Button tall kind="secondary" label={COPY.cancel} onPress={onClose} />
    </Sheet>
  );
}
