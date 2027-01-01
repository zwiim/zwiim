// The Editor's extensions, as the Host has them: its list, for Settings, and the snippets of those that are on.

import { useCallback, useEffect, useState } from "react";
import { hasCapability, type EditorExtension, type HostController, type SnippetPack } from "@zwiim/sdk";
import { errorMessage, useController, useHost } from "@/lib/host-context";

const CAPABILITY = "extensions";
const CAN_FORMAT = "extensions.format";

/** The Host has extensions. */
export const useHasExtensions = (): boolean => useHost((s) => hasCapability(s.connection.compat, CAPABILITY));

/** Runs `read` now, and again when the extensions may be others: one moved, or the Host was out of reach. */
function whenTheyMove(controller: HostController, read: () => void): () => void {
  read();
  return controller.client.subscribe({
    feed: (u) => {
      if (u.type === "snapshot" || (u.type === "event" && u.event.type === "extensions.changed")) read();
    },
  });
}

/** What can be done to one of the list. Each answers with the list after it. */
export type ExtensionChange = "extensions.add" | "extensions.remove";

export function useExtensions() {
  const controller = useController();
  const [list, setList] = useState<EditorExtension[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const stop = whenTheyMove(controller, () => {
      controller.client.request("extensions.list", {}).then(
        (r) => {
          if (!live) return;
          setList(r.extensions);
          setError(null);
        },
        (e) => live && setError(errorMessage(e)),
      );
    });
    return () => {
      live = false;
      stop();
    };
  }, [controller]);
  const change = useCallback(
    async (op: ExtensionChange, extension_id: string) => setList((await controller.client.request(op, { extension_id })).extensions),
    [controller],
  );
  const turn = useCallback(
    async (extension_id: string, on: boolean) => setList((await controller.client.request("extensions.set", { extension_id, on })).extensions),
    [controller],
  );
  return { list, error, change, turn };
}

/** The formatters that are on, while `on`; none where the Host has none. */
export function useFormatters(on: boolean): readonly EditorExtension[] {
  const controller = useController();
  const has = useHost((s) => hasCapability(s.connection.compat, CAN_FORMAT));
  const [formatters, setFormatters] = useState<readonly EditorExtension[]>([]);
  useEffect(() => {
    if (!on || !has) return;
    let live = true;
    let asked = 0;
    const stop = whenTheyMove(controller, () => {
      const mine = ++asked;
      controller.client.request("extensions.list", {}).then(
        (r) => live && mine === asked && setFormatters(r.extensions.filter((e) => e.kind === "formatter" && e.state === "on")),
        () => {},
      );
    });
    return () => {
      live = false;
      stop();
    };
  }, [controller, on, has]);
  return formatters;
}

/** Hands `take` the snippets of the extensions that are on, while `on`; none where the Host has no extensions. */
export function useSnippetPacks(on: boolean, take: (packs: readonly SnippetPack[]) => void): void {
  const controller = useController();
  const has = useHasExtensions();
  useEffect(() => {
    if (!on || !has) return;
    let live = true;
    let asked = 0;
    const stop = whenTheyMove(controller, () => {
      const mine = ++asked;
      // Without them typing goes on; the next move asks again.
      controller.client.request("extensions.snippets", {}).then((r) => live && mine === asked && take(r.packs), () => {});
    });
    return () => {
      live = false;
      stop();
      take([]);
    };
  }, [controller, on, has, take]);
}
