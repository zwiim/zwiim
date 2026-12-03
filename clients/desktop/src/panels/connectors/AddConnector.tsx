import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { hasCapability, type Connector } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { guessName, isLocalUrl } from "@/lib/connectors";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { Field, INPUT } from "./parts";

type KeyAs = "bearer" | "x-api-key" | "custom" | "oauth";

const KEY_HINT: Record<KeyAs, string> = {
  bearer:
    "Just the key: it goes out as Bearer <key>. Saved on the Host. Agents never see it. Leave empty for a server without a key.",
  "x-api-key": "Just the key. Saved on the Host. Agents never see it. Leave empty for a server without a key.",
  custom:
    "The header's whole value, e.g. Token <key>. Saved on the Host. Agents never see it. Leave empty for a server without a key.",
  oauth: "You sign in with your browser after adding, on the Host's computer. Agents never see the sign-in.",
};

/** Add a connector: its address, name, label and key; it is allowed in this workspace once added. */
export function AddConnector({
  root,
  rootName,
  onAdded,
  onCancel,
  onClose,
}: {
  root: string;
  rootName: string;
  onAdded(c: Connector): Promise<void>;
  onCancel(): void;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const canSignIn = useHost((s) => hasCapability(s.connection.compat, "connector.sign_in"));
  const [url, setUrl] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [label, setLabel] = useState("Default");
  const [key, setKey] = useState("");
  const [keyAs, setKeyAs] = useState<KeyAs>("bearer");
  const [header, setHeader] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownName = name ?? guessName(url);
  const headerReady = keyAs !== "custom" || !key.trim() || header.trim();
  const signIn = keyAs === "oauth";
  const ready = online && !busy && /^https?:\/\//.test(url.trim()) && shownName.trim() && label.trim() && headerReady;

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const secret = key.trim();
      const r = await controller.createConnector({
        name: shownName.trim(),
        url: url.trim(),
        label: label.trim(),
        network: isLocalUrl(url.trim()) ? "local" : "public",
        auth: signIn
          ? { kind: "oauth" }
          : !secret
            ? { kind: "none" }
            : keyAs === "bearer"
              ? { kind: "bearer" }
              : { kind: "header", header: keyAs === "custom" ? header.trim() : "X-API-Key" },
        ...(secret && !signIn ? { secret } : {}),
      });
      await controller.setConnectorGrant({
        connector_id: r.connector.connector_id,
        workspace_id: root,
        default_policy: "ask",
        new_tools: "ask",
      });
      await onAdded(r.connector);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <>
      <header className="flex h-16 shrink-0 items-center gap-3 pr-3 pl-6">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold">Add a connector</h3>
          <div className="text-muted-foreground text-xs">An MCP server your agents reach through this Host</div>
        </div>
        <Tooltip content="Close">
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </Tooltip>
      </header>
      <form
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void add();
        }}
      >
        <Field label="Server URL">
          <input
            autoFocus
            aria-label="Server URL"
            placeholder="https://mcp.example.com/mcp"
            className={INPUT}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <div className="flex gap-3">
          <Field label="Name" hint="Guessed from the address.">
            <input aria-label="Name" className={INPUT} value={shownName} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Label" hint="To tell two accounts apart.">
            <input aria-label="Label" className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
        </div>
        <div className="flex gap-3">
          <Field label="Send key as">
            <select aria-label="Send key as" className={INPUT} value={keyAs} onChange={(e) => setKeyAs(e.target.value as KeyAs)}>
              <option value="bearer">Authorization: Bearer</option>
              <option value="x-api-key">X-API-Key</option>
              <option value="custom">Custom header…</option>
              {canSignIn && <option value="oauth">Sign in</option>}
            </select>
          </Field>
          {keyAs === "custom" && (
            <Field label="Header name">
              <input
                aria-label="Header name"
                placeholder="Authorization"
                className={INPUT}
                value={header}
                onChange={(e) => setHeader(e.target.value)}
              />
            </Field>
          )}
        </div>
        {signIn ? (
          <p className="text-faint text-xs">{KEY_HINT.oauth}</p>
        ) : (
          <Field label="API key" hint={KEY_HINT[keyAs]}>
            <input type="password" aria-label="API key" className={INPUT} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
        )}
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>
      <footer className="border-border flex h-14 shrink-0 items-center gap-2 border-t px-6">
        <span className="text-muted-foreground text-xs">Allowed in {rootName} when added</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={!ready} onClick={() => void add()}>
          {busy && <Loader2 className="animate-spin" />}
          Add {shownName.trim() || "connector"}
        </Button>
      </footer>
    </>
  );
}
