import { useState } from "react";
import { Loader2, X } from "lucide-react";
import {
  hasCapability,
  type CatalogEntry,
  type Connector,
  type NewCatalogConnector,
  type NewConnector,
  type NewPackageConnector,
  type NewRegistryConnector,
  type RegistryEntry,
} from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { guessName, isLocalUrl } from "@/lib/connectors";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { CatalogList, CatalogService } from "./Catalog";
import { LocalPackage } from "./LocalPackage";
import { Field, INPUT } from "./parts";
import { RegistryList, RegistryService } from "./Registry";

type KeyAs = "bearer" | "x-api-key" | "custom" | "oauth";

const KEY_HINT: Record<KeyAs, string> = {
  bearer:
    "Just the key: it goes out as Bearer <key>. Saved on the Host. Agents never see it. Leave empty for a server without a key.",
  "x-api-key": "Just the key. Saved on the Host. Agents never see it. Leave empty for a server without a key.",
  custom:
    "The header's whole value, e.g. Token <key>. Saved on the Host. Agents never see it. Leave empty for a server without a key.",
  oauth: "You sign in with your browser after adding, on the Host's computer. Agents never see the sign-in.",
};

/** What the Add view shows: the Host's list of services, one of them, a search of the MCP Registry, one of its results, or the form for an address. */
type View =
  | { step: "list" }
  | { step: "service"; entry: CatalogEntry }
  | { step: "registry" }
  | { step: "registry_service"; entry: RegistryEntry }
  | { step: "package" }
  | { step: "address" };

/** Add a connector: pick a service from the Host's list, or enter an address; it is allowed in this workspace once added. */
export function AddConnector({
  root,
  rootName,
  onAdded,
  onCancel,
  onClose,
  onImport,
}: {
  root: string;
  rootName: string;
  onAdded(c: Connector): Promise<void>;
  onCancel(): void;
  onClose(): void;
  /** Opens the import from the agents' settings; null on a Host without it. */
  onImport: (() => void) | null;
}) {
  const controller = useController();
  const hasCatalog = useHost((s) => hasCapability(s.connection.compat, "connector.catalog"));
  const hasRegistry = useHost((s) => hasCapability(s.connection.compat, "connector.registry"));
  const hasStdio = useHost((s) => hasCapability(s.connection.compat, "connector.stdio"));
  const [view, setView] = useState<View>(hasCatalog ? { step: "list" } : { step: "address" });

  /** Adds the connector and allows it here; throws when the Host refuses. */
  async function add(request: NewConnector | NewCatalogConnector | NewRegistryConnector | NewPackageConnector) {
    const r = await controller.createConnector(request);
    await controller.setConnectorGrant({
      connector_id: r.connector.connector_id,
      workspace_id: root,
      default_policy: "ask",
      new_tools: "ask",
    });
    await onAdded(r.connector);
  }

  const footerNote = <span className="text-muted-foreground text-xs">Allowed in {rootName} when added</span>;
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
      {view.step === "list" ? (
        <CatalogList
          note={footerNote}
          onPick={(entry) => setView({ step: "service", entry })}
          onAddress={() => setView({ step: "address" })}
          onRegistry={hasRegistry ? () => setView({ step: "registry" }) : null}
          onPackage={hasStdio ? () => setView({ step: "package" }) : null}
          onImport={onImport}
          onUnavailable={() => setView({ step: "address" })}
          onCancel={onCancel}
        />
      ) : view.step === "service" ? (
        <CatalogService
          entry={view.entry}
          note={footerNote}
          add={add}
          onBack={() => setView({ step: "list" })}
          onCancel={onCancel}
        />
      ) : view.step === "registry" ? (
        <RegistryList
          note={footerNote}
          onPick={(entry) => setView({ step: "registry_service", entry })}
          onBack={() => setView({ step: "list" })}
          onCancel={onCancel}
        />
      ) : view.step === "registry_service" ? (
        <RegistryService
          entry={view.entry}
          note={footerNote}
          add={add}
          onBack={() => setView({ step: "registry" })}
          onCancel={onCancel}
        />
      ) : view.step === "package" ? (
        <LocalPackage note={footerNote} add={add} onBack={() => setView({ step: "list" })} onCancel={onCancel} />
      ) : (
        <AddByAddress note={footerNote} add={add} back={hasCatalog ? () => setView({ step: "list" }) : null} onCancel={onCancel} />
      )}
    </>
  );
}

/** The form for a server's address, name, label and key. */
function AddByAddress({
  note,
  add,
  back,
  onCancel,
}: {
  note: React.ReactNode;
  add(request: NewConnector): Promise<void>;
  back: (() => void) | null;
  onCancel(): void;
}) {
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

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const secret = key.trim();
      await add({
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
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <>
      <form
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void submit();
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
        {note}
        {back && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={back}>
            Back
          </Button>
        )}
        <Button size="sm" variant="ghost" className={back ? undefined : "ml-auto"} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={!ready} onClick={() => void submit()}>
          {busy && <Loader2 className="animate-spin" />}
          Add {shownName.trim() || "connector"}
        </Button>
      </footer>
    </>
  );
}
