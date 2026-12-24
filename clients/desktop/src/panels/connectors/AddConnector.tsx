import { useCallback, useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import {
  hasCapability,
  type CatalogEntry,
  type Connector,
  type ImportCandidate,
  type NewCatalogConnector,
  type NewConnector,
  type NewPackageConnector,
  type NewRegistryConnector,
  type RegistryEntry,
} from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { agentsIn, grantPlace, guessName, isLocalUrl, LOCAL_NEEDS_MACOS, type Root } from "@/lib/connectors";
import { errorMessage, useController, useHost, useOnline, useRemoteHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { CatalogService } from "./Catalog";
import { ImportAll, ImportOne, origin, useCanImport, type Scan } from "./Import";
import { LocalPackage } from "./LocalPackage";
import { ErrorLine, Field, GroupHeading, INPUT, LinkButton, LocalTag, Logo, More, MONO_INPUT, SetupSheet, Steps } from "./parts";
import { RegistryService, titleOf, useRegistrySearch } from "./Registry";

type KeyAs = "none" | "bearer" | "x-api-key" | "custom" | "oauth";

const KEY_HINT: Record<KeyAs, string> = {
  none: "Nothing to enter. If its service asks you to sign in, Sign in shows once it's added.",
  bearer: "Just the key: it goes out as Bearer <key>. Saved on the Host. Agents never see it.",
  "x-api-key": "Just the key. Saved on the Host. Agents never see it.",
  custom: "The header's whole value, such as Token <key>. Saved on the Host. Agents never see it.",
  oauth: "You sign in with your browser once it's added, on the Host's computer. Agents never see the sign-in.",
};

/** What the Add side shows: the one search, or the setup of what was picked in it. */
type View =
  | { step: "search" }
  | { step: "service"; entry: CatalogEntry }
  | { step: "registry"; entry: RegistryEntry }
  | { step: "import"; server: ImportCandidate }
  | { step: "import_all" }
  | { step: "package" }
  | { step: "address" };

/**
 * Add a connector: one search over the popular services, the servers already
 * in the agents' settings and the MCP Registry, with a way out at the end to
 * paste an address or enter a package's name. What is picked opens its setup;
 * it is allowed in this workspace once added.
 */
export function AddConnector({
  root,
  rootName,
  start = "search",
  onAdded,
  onImported,
  onClose,
}: {
  root: Root;
  rootName: string | null;
  /** `import_all`: straight to the servers in the agents' settings. */
  start?: "search" | "import_all";
  onAdded(c: Connector): Promise<void>;
  onImported(ids: string[]): Promise<void>;
  onClose(): void;
}) {
  const controller = useController();
  const remote = useRemoteHost();
  const hasCatalog = useHost((s) => hasCapability(s.connection.compat, "connector.catalog"));
  const hasRegistry = useHost((s) => hasCapability(s.connection.compat, "connector.registry"));
  const hasStdio = useHost((s) => hasCapability(s.connection.compat, "connector.stdio"));
  const hasImport = useHost((s) => hasCapability(s.connection.compat, "connector.import"));
  // A Host with none of the lists to search goes straight to the address.
  const searchable = hasCatalog || hasRegistry || hasImport;
  const [view, setView] = useState<View>(start === "import_all" ? { step: "import_all" } : searchable ? { step: "search" } : { step: "address" });
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null);
  const [scan, setScan] = useState<Scan | null>(null);
  const [scanFailed, setScanFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!hasCatalog) return;
    let live = true;
    controller.listConnectorCatalog().then(
      (r) => live && setCatalog(r.entries),
      () => live && setCatalog([]),
    );
    return () => {
      live = false;
    };
  }, [controller, hasCatalog]);

  // The agents' settings are read on the Host's computer, so a remote one isn't asked.
  useEffect(() => {
    if (!hasImport || remote) return;
    let live = true;
    controller.scanConnectorImports().then(
      (r) => live && setScan(r),
      (e) => live && setScanFailed(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [controller, hasImport, remote]);

  /** Adds the connector and allows it here; throws when the Host refuses. */
  async function add(request: NewConnector | NewCatalogConnector | NewRegistryConnector | NewPackageConnector) {
    const r = await controller.createConnector(request);
    await controller.setConnectorGrant({
      connector_id: r.connector.connector_id,
      ...grantPlace(root),
      default_policy: "ask",
      new_tools: "ask",
    });
    await onAdded(r.connector);
  }

  const back = () => setView({ step: "search" });
  const footnote = `${agentsIn(rootName)} can use it once it's added`;
  switch (view.step) {
    case "service":
      return <CatalogService entry={view.entry} footnote={footnote} add={add} onBack={back} onClose={onClose} />;
    case "registry":
      return <RegistryService entry={view.entry} footnote={footnote} add={add} onBack={back} onClose={onClose} />;
    case "import":
      return (
        <ImportOne
          server={view.server}
          root={root}
          footnote={`${agentsIn(rootName)} can use it once it's imported`}
          onBack={back}
          onClose={onClose}
          onDone={onImported}
        />
      );
    case "import_all":
      return (
        <ImportAll
          scan={scan}
          failed={remote ? "Import on the Host's computer. It reads its own agents' settings, which this device can't." : scanFailed}
          root={root}
          rootName={rootName}
          onBack={back}
          onClose={onClose}
          onDone={onImported}
        />
      );
    case "package":
      return <LocalPackage initial={looksLikePackage(query) ? query.trim() : ""} footnote={footnote} add={add} onBack={back} onClose={onClose} />;
    case "address":
      return (
        <AddByAddress
          initial={/^https?:\/\//.test(query.trim()) ? query.trim() : ""}
          footnote={footnote}
          add={add}
          onBack={searchable ? back : null}
          onClose={onClose}
        />
      );
    case "search":
      return (
        <SearchAll
          query={query}
          onQuery={setQuery}
          catalog={hasCatalog ? catalog : []}
          scan={hasImport && !remote ? scan : null}
          scanning={hasImport && !remote && scan === null && scanFailed === null}
          registry={hasRegistry}
          packages={hasStdio}
          onPick={setView}
          onClose={onClose}
        />
      );
  }
}

/** Typed text that reads as a package's name: `@scope/name`, `mcp-server-x`. */
const looksLikePackage = (q: string) => /^(@[\w.-]+\/)?[\w.-]+$/.test(q.trim()) && !/^https?:/.test(q.trim());

/**
 * The one search: the servers in the agents' settings first (with Import
 * all), then the popular services, then the MCP Registry as the person types.
 * Arrow keys move from the box through the results.
 */
function SearchAll({
  query,
  onQuery,
  catalog,
  scan,
  scanning,
  registry,
  packages,
  onPick,
  onClose,
}: {
  query: string;
  onQuery(q: string): void;
  /** Null while it loads. */
  catalog: CatalogEntry[] | null;
  scan: Scan | null;
  scanning: boolean;
  /** The Host can search the MCP Registry. */
  registry: boolean;
  /** The Host can run a package from npm or PyPI. */
  packages: boolean;
  onPick(view: View): void;
  onClose(): void;
}) {
  const canLocal = packages;
  const can = useCanImport();
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const q = query.trim();
  const lower = q.toLowerCase();
  const found = useRegistrySearch(q, registry);
  const matches = (...texts: (string | null | undefined)[]) => !lower || texts.some((t) => t?.toLowerCase().includes(lower));

  const servers = (scan?.servers ?? []).filter((s) => s.added_as === null && matches(s.name, s.url, s.local?.package.name));
  const importable = servers.filter(can);
  const services = (catalog ?? []).filter((e) => matches(e.name, e.description));
  const nothing =
    q !== "" && !found.searching && servers.length === 0 && services.length === 0 && found.entries.length === 0 && !scanning;

  /** ↑ and ↓ walk the results; ↑ from the first goes back to the box. */
  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-result]:not([disabled])") ?? [])];
    if (rows.length === 0) return;
    e.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") rows[Math.min(rows.length - 1, at + 1)]?.focus();
    else if (at <= 0) box.current?.focus();
    else rows[at - 1]?.focus();
  }, []);

  return (
    <>
      <header className="shrink-0 px-6 pt-5 pb-3">
        <div className="flex items-center gap-3 pb-3">
          <h3 className="min-w-0 flex-1 text-lg leading-tight font-semibold">Add a connector</h3>
          <Tooltip content="Close">
            <Button size="icon-sm" variant="ghost" className="-mr-3" aria-label="Close" onClick={onClose}>
              <X />
            </Button>
          </Tooltip>
        </div>
        <label className="bg-background ring-input focus-within:ring-brand text-muted-foreground rounded-card flex h-11 items-center gap-2.5 px-3 ring-1 ring-inset">
          <Search className="size-4 shrink-0" aria-hidden />
          <input
            ref={box}
            autoFocus
            className="text-foreground placeholder:text-faint min-w-0 flex-1 bg-transparent text-sm outline-none"
            placeholder={registry ? "Search services, your agents' servers and the MCP Registry" : "Search services and your agents' servers"}
            aria-label="Search connectors to add"
            aria-controls="connector-results"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </label>
      </header>
      <div
        ref={list}
        id="connector-results"
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 pb-6"
        onKeyDown={onKeyDown}
      >
        {(servers.length > 0 || (scanning && !q)) && (
          <section aria-label="In your agents">
            <GroupHeading title="In your agents" count={servers.length || undefined} busy={scanning}>
              {importable.length > 1 && (
                <Button size="xs" variant="ghost" className="text-brand" onClick={() => onPick({ step: "import_all" })}>
                  Import all
                </Button>
              )}
            </GroupHeading>
            {servers.map((s) => {
              const ok = can(s);
              return (
                <Result
                  key={s.key}
                  testId={`import-${s.key}`}
                  name={s.name}
                  line={origin(s)}
                  local={!!s.local}
                  why={ok ? null : s.importable && s.local ? LOCAL_NEEDS_MACOS : (s.reason ?? "Zwiim can't import this one yet")}
                  onPick={ok ? () => onPick({ step: "import", server: s }) : null}
                />
              );
            })}
            {!q &&
              scan?.warnings.map((w) => (
                <p key={w.agent} className="text-muted-foreground pt-1 text-xs" role="note">
                  Couldn't read {w.agent}'s settings, so its servers aren't listed. {w.message}
                </p>
              ))}
          </section>
        )}
        {(services.length > 0 || catalog === null) && (
          <section aria-label="Popular">
            <GroupHeading title="Popular" busy={catalog === null} />
            {services.map((e) => (
              <Result
                key={e.catalog_id}
                testId={`service-${e.catalog_id}`}
                name={e.name}
                line={e.description}
                local={!!e.local}
                added={e.added}
                why={e.local && !canLocal ? LOCAL_NEEDS_MACOS : null}
                onPick={e.local && !canLocal ? null : () => onPick({ step: "service", entry: e })}
              />
            ))}
          </section>
        )}
        {registry && q && (found.searching || found.entries.length > 0 || found.error) && (
          <section aria-label="MCP Registry">
            <GroupHeading title="MCP Registry" busy={found.searching}>
              <span className="text-muted-foreground text-xs">Anyone can publish here</span>
            </GroupHeading>
            <ErrorLine>{found.error}</ErrorLine>
            {found.entries.map((e) => {
              const blocked = !!e.local && !canLocal;
              return (
                <Result
                  key={`${e.name}@${e.version}`}
                  testId={`registry-${e.name}`}
                  name={titleOf(e)}
                  line={e.description}
                  local={!!e.local}
                  why={blocked ? LOCAL_NEEDS_MACOS : e.available ? null : e.reason}
                  onPick={e.available && !blocked ? () => onPick({ step: "registry", entry: e }) : null}
                />
              );
            })}
            {found.more && (
              <Button size="sm" variant="ghost" disabled={found.searching} onClick={() => void found.loadMore()}>
                Show more
              </Button>
            )}
          </section>
        )}
        <p className="text-muted-foreground text-xs" role={nothing ? "status" : undefined}>
          {nothing ? `Nothing matches “${q}”. ` : "Not listed? "}
          <LinkButton onClick={() => onPick({ step: "address" })}>Paste its address</LinkButton>
          {packages && (
            <>
              {" or "}
              <LinkButton onClick={() => onPick({ step: "package" })}>enter a package name</LinkButton>
            </>
          )}
          .
        </p>
      </div>
    </>
  );
}

/** One result: a tile, its name and a line; one Zwiim can't add is dimmed with why. */
function Result({
  testId,
  name,
  line,
  local,
  added,
  why,
  onPick,
}: {
  testId: string;
  name: string;
  line: string;
  local: boolean;
  added?: boolean;
  why: string | null;
  onPick: (() => void) | null;
}) {
  const body = (
    <>
      <Logo name={name} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="text-ui truncate font-medium">{name}</span>
          {local && <LocalTag />}
        </span>
        <span className="text-muted-foreground block truncate text-xs">{line}</span>
        {why && <span className="text-muted-foreground block text-xs">{why}</span>}
      </span>
      {added && <span className="text-muted-foreground shrink-0 text-xs">Added</span>}
    </>
  );
  if (!onPick) {
    return (
      <div data-testid={testId} className="-mx-2 flex items-center gap-3 px-2 py-2 opacity-60">
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-testid={testId}
      data-result
      className={cn(
        "ease-std rounded-control -mx-2 flex w-[calc(100%+1rem)] items-center gap-3 px-2 py-2 text-left transition-colors duration-120",
        "hover:bg-muted focus-visible:bg-muted",
      )}
      onClick={onPick}
    >
      {body}
    </button>
  );
}

/** A server by its address: the address and name, then how it signs in. */
function AddByAddress({
  initial,
  footnote,
  add,
  onBack,
  onClose,
}: {
  initial: string;
  footnote: React.ReactNode;
  add(request: NewConnector): Promise<void>;
  onBack: (() => void) | null;
  onClose(): void;
}) {
  const online = useOnline();
  const canSignIn = useHost((s) => hasCapability(s.connection.compat, "connector.sign_in"));
  const [url, setUrl] = useState(initial);
  const [name, setName] = useState<string | null>(null);
  const [label, setLabel] = useState("Default");
  const [key, setKey] = useState("");
  const [keyAs, setKeyAs] = useState<KeyAs>("none");
  const [header, setHeader] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownName = name ?? guessName(url);
  const signIn = keyAs === "oauth";
  const keyed = keyAs !== "none" && !signIn;
  const headerReady = !keyed || (key.trim() !== "" && (keyAs !== "custom" || header.trim() !== ""));
  const addressReady = /^https?:\/\//.test(url.trim()) && shownName.trim() !== "";
  const ready = online && !busy && addressReady && label.trim() !== "" && headerReady;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const secret = keyed ? key.trim() : "";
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
        ...(secret ? { secret } : {}),
      });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <SetupSheet
      name={shownName || "A"}
      title={shownName.trim() || "A server by its address"}
      description="An MCP server your agents reach through the Host"
      onBack={onBack}
      onClose={onClose}
      onSubmit={() => void submit()}
      ready={ready}
      busy={busy}
      action={`Add ${shownName.trim() || "connector"}`}
      footnote={footnote}
      error={error}
    >
      <Steps
        steps={[
          {
            key: "address",
            title: "Its address",
            ready: addressReady,
            summary: <span className="font-mono">{url.trim()}</span>,
            body: (
              <>
                <Field label="Server URL">
                  <input
                    autoFocus
                    aria-label="Server URL"
                    placeholder="https://mcp.example.com/mcp"
                    className={MONO_INPUT}
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </Field>
                <Field label="Name" hint="Guessed from the address.">
                  <input aria-label="Name" className={INPUT} value={shownName} onChange={(e) => setName(e.target.value)} />
                </Field>
              </>
            ),
          },
          {
            key: "auth",
            title: "How it signs in",
            ready: headerReady,
            summary: signIn ? "With your browser" : keyed ? "With a key" : "No key",
            body: (
              <>
                <div className="flex gap-3">
                  <Field label="Sign-in">
                    <select aria-label="Sign-in" className={INPUT} value={keyAs} onChange={(e) => setKeyAs(e.target.value as KeyAs)}>
                      <option value="none">No key</option>
                      <option value="bearer">Key as Authorization: Bearer</option>
                      <option value="x-api-key">Key as X-API-Key</option>
                      <option value="custom">Key in a custom header…</option>
                      {canSignIn && <option value="oauth">Sign in with the browser</option>}
                    </select>
                  </Field>
                  {keyAs === "custom" && (
                    <Field label="Header name">
                      <input
                        aria-label="Header name"
                        placeholder="Authorization"
                        className={MONO_INPUT}
                        value={header}
                        onChange={(e) => setHeader(e.target.value)}
                      />
                    </Field>
                  )}
                </div>
                {!keyed ? (
                  <p className="text-muted-foreground text-xs">{KEY_HINT[keyAs]}</p>
                ) : (
                  <Field label="API key" hint={KEY_HINT[keyAs]}>
                    <input type="password" aria-label="API key" className={MONO_INPUT} value={key} onChange={(e) => setKey(e.target.value)} />
                  </Field>
                )}
              </>
            ),
          },
        ]}
      />
      <More>
        <Field label="Label" hint="To tell two accounts apart." className="max-w-xs">
          <input aria-label="Label" className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
      </More>
    </SetupSheet>
  );
}
