import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { ZwiimClientError, type Connector } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { openLink } from "@/lib/bridge";
import { isLocalUrl, SIGN_IN_TO_FINISH, wantsSignIn } from "@/lib/connectors";
import { errorMessage, useController, useOnline, useRemoteHost } from "@/lib/host-context";
import { INPUT } from "./parts";

/** Where a sign-in is. `at` is the connector as the Host last reported it: a newer report (done, or failed) ends it. */
type Phase =
  | { step: "idle" }
  | { step: "client" }
  | { step: "ready"; at: Connector; url: string; origins: string[] }
  | { step: "waiting"; at: Connector };

/**
 * A connector that waits for a browser sign-in, or a keyless one whose service
 * asked for it. The sign-in runs on the Host's computer, so a remote Host's
 * connector is only said to need it there.
 */
export function SignIn({
  connector,
  root,
  onReplaced,
}: {
  connector: Connector;
  root: string;
  onReplaced(c: Connector): Promise<void>;
}) {
  const controller = useController();
  const online = useOnline();
  const remote = useRemoteHost();
  const id = connector.connector_id;
  const keyless = wantsSignIn(connector);
  const latest = useRef(connector);
  latest.current = connector;
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown: Phase = "at" in phase && phase.at !== connector ? { step: "idle" } : phase;
  const first = !connector.issuer && connector.error === SIGN_IN_TO_FINISH;

  async function start(client?: { client_id: string; client_secret?: string }) {
    setBusy(true);
    setError(null);
    try {
      const r = await controller.startConnectorSignIn({ connector_id: id, ...(client ? { client } : {}) });
      setPhase({ step: "ready", at: latest.current, url: r.authorize_url, origins: r.origins });
    } catch (e) {
      if (e instanceof ZwiimClientError && e.code === "oauth_client_needed") setPhase({ step: "client" });
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    setPhase({ step: "idle" });
    void controller.cancelConnectorSignIn(id).catch(() => {});
  }

  /** The service wants a sign-in: connect it again with one, with the same name, address and label. */
  async function switchToSignIn() {
    setBusy(true);
    setError(null);
    try {
      await controller.revokeConnector(id);
      const made = await controller.createConnector({
        name: connector.name,
        url: connector.url,
        label: connector.label,
        network: isLocalUrl(connector.url) ? "local" : "public",
        auth: { kind: "oauth" },
      });
      await controller.setConnectorGrant({
        connector_id: made.connector.connector_id,
        workspace_id: root,
        default_policy: "ask",
        new_tools: "ask",
      });
      await onReplaced(made.connector);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const clientReady = clientId.trim() !== "";
  const detail = !keyless && !first && connector.error && connector.error !== "Sign in again" ? connector.error : null;
  return (
    <div className="bg-warn/10 ring-warn/30 rounded-card space-y-2 p-3 ring-1 ring-inset" role="status">
      <p className="text-ui">
        <span className="font-semibold">
          {keyless
            ? "This service wants a sign-in."
            : first
              ? `${connector.name} needs a sign-in.`
              : `${connector.name} needs you to sign in again.`}
        </span>
        {detail && <span className="text-muted-foreground"> {detail}</span>}
      </p>
      {remote ? (
        <p className="text-muted-foreground text-xs">Sign in on the Host's computer</p>
      ) : shown.step === "client" ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (clientReady && online && !busy) {
              const secret = clientSecret.trim();
              void start({ client_id: clientId.trim(), ...(secret ? { client_secret: secret } : {}) });
            }
          }}
        >
          <p className="text-muted-foreground text-xs">
            This service doesn't register apps by itself. Enter the client ID from its developer settings.
          </p>
          <div className="flex gap-2">
            <input
              autoFocus
              aria-label="Client ID"
              placeholder="Client ID"
              className={INPUT}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
            <input
              type="password"
              aria-label="Client secret"
              placeholder="Client secret (optional)"
              className={INPUT}
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={!online || busy || !clientReady}>
              {busy && <Loader2 className="animate-spin" />}
              Sign in
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setPhase({ step: "idle" })}>
              Cancel
            </Button>
          </div>
        </form>
      ) : shown.step === "ready" ? (
        <div className="space-y-2">
          <p className="text-xs">
            <span className="text-muted-foreground">Signs in at </span>
            <span className="font-mono">{shown.origins.join(", ")}</span>
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                void openLink(shown.url).catch(() => {});
                setPhase({ step: "waiting", at: shown.at });
              }}
            >
              Open browser
            </Button>
            <Button size="sm" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : shown.step === "waiting" ? (
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Loader2 className="size-3 animate-spin" aria-hidden />
            Waiting for the browser…
          </span>
          <Button size="sm" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="outline" disabled={!online || busy} onClick={() => void (keyless ? switchToSignIn() : start())}>
          {busy && <Loader2 className="animate-spin" />}
          {keyless ? "Use Sign in" : first ? "Sign in" : "Sign in again"}
        </Button>
      )}
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
