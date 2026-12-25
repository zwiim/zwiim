// The Browser's ⋯ › Clear cookies… and Clear Google cookies…: a confirm that
// names the profile the shown tab uses (the one every workspace shares, or
// this workspace's own), then the Host clears it.

import { useEffect, useState } from "react";
import type { BrowserClearScope, BrowserTab } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { errorMessage, useController } from "@/lib/host-context";

/** Which profile a tab uses, as far as the client can tell before asking. */
type Profile = "shared" | "own" | null;

export function ClearProfileDialog({
  tab,
  scope,
  workspaceId,
  onClose,
}: {
  tab: BrowserTab;
  scope: BrowserClearScope;
  /** The workspace on screen, whose repository setting a chat's tab follows; null: none, so the shared profile. */
  workspaceId: string | null;
  onClose(): void;
}) {
  const controller = useController();
  const [profile, setProfile] = useState<Profile>(tab.owner.kind === "session" && workspaceId !== null ? null : "shared");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (tab.owner.kind !== "session" || workspaceId === null) return;
    let gone = false;
    controller.client.request("repository.settings.get", { workspace_id: workspaceId }).then(
      (s) => !gone && setProfile(s.values["browser.profile"] === "own" ? "own" : "shared"),
      () => !gone && setProfile("shared"),
    );
    return () => {
      gone = true;
    };
  }, [controller, tab.owner.kind, workspaceId]);

  const which = profile === "own" ? "this workspace's own browser profile" : "the browser profile shared by all workspaces and your own tabs";
  const what = scope === "google" ? "Google's cookies" : "every cookie, the cache and the open sites' data";
  const after =
    scope === "google"
      ? "You will be signed out of Google, Gmail and YouTube there. Other sites stay signed in."
      : "You will be signed out of every site there.";

  const clear = () => {
    setBusy(true);
    setError(null);
    controller.clearBrowserProfile(tab.tab_id, scope).then(onClose, (e) => {
      setBusy(false);
      setError(errorMessage(e));
    });
  };

  return (
    <Dialog onClose={onClose} className="max-w-md">
      <DialogHeader title={scope === "google" ? "Clear Google cookies?" : "Clear cookies?"} />
      <div className="text-ui flex flex-col gap-3 p-4">
        <p>{profile ? `This clears ${what} in ${which}.` : "Checking which browser profile this tab uses…"}</p>
        <p className="text-muted-foreground text-xs">{after}</p>
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" variant="destructive" disabled={!profile || busy} onClick={clear}>
            {scope === "google" ? "Clear Google cookies" : "Clear cookies"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
