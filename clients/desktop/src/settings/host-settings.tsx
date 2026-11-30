// The settings the host keeps for every device (`settings.get` / `settings.update`),
// read once by a page. A change resolves once the host kept it and rejects with
// its reason, so the row that made it says "Saved" or why not.

import { useCallback, useEffect, useState } from "react";
import type { HostSettings } from "@zwiim/sdk";
import { errorMessage, useController } from "@/lib/host-context";

export type HostValues = HostSettings["values"];

export function useHostSettings() {
  const controller = useController();
  const [values, setValues] = useState<HostValues | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    controller.client.request("settings.get", {}).then(
      (s) => live && setValues(s.values),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [controller]);

  const update = useCallback(
    (patch: HostValues) =>
      controller.client.request("settings.update", { values: patch }).then((s) => {
        setValues(s.values);
        return s.values;
      }),
    [controller],
  );

  return { values, error, update };
}

/** A page whose settings could not be read says why, in place of its rows. */
export function LoadError({ error }: { error: string | null }) {
  return error ? (
    <p className="text-destructive text-xs" role="alert">
      {error}
    </p>
  ) : null;
}
