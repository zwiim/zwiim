import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Loader2, Search } from "lucide-react";
import { hasCapability, type CatalogEntry, type NewCatalogConnector } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { openLink } from "@/lib/bridge";
import { LOCAL_NEEDS_MACOS, packageLine } from "@/lib/connectors";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { asChoice, FolderRow, type FolderDraft } from "./Folders";
import { Field, hostOf, INPUT, Logo } from "./parts";
import { RuntimeCard } from "./RuntimeCard";

/** What each way of signing in says before the service is added. */
const AUTH_NOTE = {
  oauth: "You sign in with your browser after adding, on the Host's computer. Agents never see the sign-in.",
  none: "This service needs no key or sign-in.",
} as const;

/** "Popular services": the Host's list, filtered by what is typed. */
export function CatalogList({
  note,
  onPick,
  onAddress,
  onRegistry,
  onPackage,
  onImport,
  onUnavailable,
  onCancel,
}: {
  note: React.ReactNode;
  onPick(entry: CatalogEntry): void;
  onAddress(): void;
  /** Opens the MCP Registry search; null on a Host without it. */
  onRegistry: (() => void) | null;
  /** Opens the form for a package from npm or PyPI; null on a Host that can't run one. */
  onPackage: (() => void) | null;
  /** Opens the import from the agents' settings; null on a Host without it. */
  onImport: (() => void) | null;
  /** The Host couldn't give the list: the form for an address is still there. */
  onUnavailable(): void;
  onCancel(): void;
}) {
  const controller = useController();
  const [entries, setEntries] = useState<CatalogEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const canLocal = useHost((s) => hasCapability(s.connection.compat, "connector.stdio"));
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;

  useEffect(() => {
    let live = true;
    controller
      .listConnectorCatalog()
      .then((r) => live && setEntries(r.entries))
      .catch(() => live && unavailable.current());
    return () => {
      live = false;
    };
  }, [controller]);

  const q = query.trim().toLowerCase();
  const shown = (entries ?? []).filter((e) => !q || [e.name, e.description].some((s) => s.toLowerCase().includes(q)));

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
        <div className="text-muted-foreground flex h-8 items-center text-2xs font-semibold tracking-wider uppercase">
          Popular services
        </div>
        <label className="bg-background ring-border text-faint rounded-control mb-2 flex h-8 items-center gap-2 px-2 ring-1 ring-inset">
          <Search className="size-3.5 shrink-0" />
          <input
            autoFocus
            className="text-foreground placeholder:text-faint text-ui min-w-0 flex-1 bg-transparent"
            placeholder="Filter"
            aria-label="Filter services"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {onImport && (
          <div className="text-muted-foreground flex items-center gap-2 pb-2 text-xs">
            Already set up in Claude Code, Codex or another agent?
            <Button size="sm" variant="outline" onClick={onImport}>
              Import from your agents
            </Button>
          </div>
        )}
        {!entries && <p className="text-faint py-2 text-xs">Loading…</p>}
        {entries && shown.length === 0 && <p className="text-muted-foreground py-2 text-xs">No service matches.</p>}
        {shown.map((e) => {
          const body = (
            <>
              <Logo name={e.name} />
              <span className="min-w-0 flex-1">
                <span className="text-ui block truncate font-medium">{e.name}</span>
                <span className="text-faint block truncate text-xs">{e.description}</span>
                {e.local && !canLocal && <span className="text-muted-foreground block text-xs">{LOCAL_NEEDS_MACOS}</span>}
              </span>
              {e.added && <span className="text-faint shrink-0 text-xs">Added</span>}
            </>
          );
          if (e.local && !canLocal) {
            return (
              <div key={e.catalog_id} data-testid={`service-${e.catalog_id}`} className="flex w-full items-center gap-3 px-2 py-2 opacity-60">
                {body}
              </div>
            );
          }
          return (
            <button
              key={e.catalog_id}
              type="button"
              data-testid={`service-${e.catalog_id}`}
              className="ease-std rounded-control hover:bg-muted flex w-full items-center gap-3 px-2 py-2 text-left transition-colors duration-120"
              onClick={() => onPick(e)}
            >
              {body}
            </button>
          );
        })}
      </div>
      <footer className="border-border flex h-14 shrink-0 items-center gap-2 border-t px-6">
        {note}
        {onRegistry && (
          <Button size="sm" variant="outline" className="ml-auto" onClick={onRegistry}>
            Search the MCP Registry
          </Button>
        )}
        {onPackage && (
          <Button size="sm" variant="outline" className={onRegistry ? undefined : "ml-auto"} onClick={onPackage}>
            Local package
          </Button>
        )}
        <Button size="sm" variant="outline" className={onRegistry || onPackage ? undefined : "ml-auto"} onClick={onAddress}>
          Add by address
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </footer>
    </>
  );
}

/** One service: its key field when it takes a key, then Add; a sign-in follows adding where the service has one. */
export function CatalogService({
  entry,
  note,
  add,
  onBack,
  onCancel,
}: {
  entry: CatalogEntry;
  note: React.ReactNode;
  add(request: NewCatalogConnector): Promise<void>;
  onBack(): void;
  onCancel(): void;
}) {
  const online = useOnline();
  const [label, setLabel] = useState("Default");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const takesKey = entry.auth === "key";
  const local = entry.local ?? null;
  const [folders, setFolders] = useState<FolderDraft[]>(() =>
    (local?.folders ?? []).map((f) => ({ name: f.name, path: "", write: f.write })),
  );
  const ready = online && !busy && label.trim() && (!takesKey || key.trim()) && folders.every((f) => f.path.trim());

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await add({
        catalog_id: entry.catalog_id,
        label: label.trim(),
        ...(takesKey ? { secret: key.trim() } : {}),
        ...(local ? { folders: folders.map((f, i) => asChoice(f, local.folders[i]?.write ?? true)) } : {}),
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
        <Button type="button" size="sm" variant="ghost" className="-ml-2" onClick={onBack}>
          <ChevronLeft />
          Popular services
        </Button>
        <div className="flex items-center gap-3">
          <Logo name={entry.name} large />
          <div className="min-w-0 flex-1">
            <div className="text-ui font-medium">{entry.name}</div>
            <div className="text-muted-foreground text-xs">{entry.description}</div>
            <div className="text-faint truncate font-mono text-xs">
              {local ? packageLine(local.package) : hostOf(entry.url)}
            </div>
          </div>
          {entry.added && <span className="text-faint shrink-0 text-xs">Added</span>}
        </div>
        {local && (
          <>
            <p className="text-muted-foreground text-xs">
              Local · sandboxed. Runs on the Host's computer, with no network except the hosts you allow later.
            </p>
            <RuntimeCard runtime={local.package.type === "npm" ? "node" : "uv"} />
            {folders.length > 0 && (
              <Field label="Folders" hint="It sees only these folders, nothing else on this computer.">
                <div className="ring-border divide-border bg-muted rounded-card divide-y ring-1 ring-inset">
                  {folders.map((f, i) => (
                    <FolderRow
                      key={f.name}
                      name={f.name}
                      draft={f}
                      canWrite={local.folders[i]?.write ?? true}
                      onChange={(d) => setFolders(folders.map((x, j) => (j === i ? d : x)))}
                    />
                  ))}
                </div>
              </Field>
            )}
          </>
        )}
        {entry.key ? (
          <Field label="API key" hint="Saved on the Host. Agents never see it.">
            <input
              autoFocus
              type="password"
              aria-label="API key"
              className={INPUT}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <KeyHint hint={entry.key.hint} url={entry.key.hint_url} />
          </Field>
        ) : (
          !local && <p className="text-faint text-xs">{AUTH_NOTE[entry.auth as keyof typeof AUTH_NOTE]}</p>
        )}
        <div className="flex gap-3">
          <Field
            label="Label"
            hint={entry.added ? "Already added. Give this one its own label." : "To tell two accounts apart."}
          >
            <input aria-label="Label" className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <div className="flex-1" />
        </div>
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>
      <footer className="border-border flex h-14 shrink-0 items-center gap-2 border-t px-6">
        {note}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={!ready} onClick={() => void submit()}>
          {busy && <Loader2 className="animate-spin" />}
          Add {entry.name}
        </Button>
      </footer>
    </>
  );
}

/** Where to get the key, as a link the system opens. */
function KeyHint({ hint, url }: { hint: string; url: string | null }) {
  if (!url) return <p className="text-faint text-xs">{hint}</p>;
  return (
    <button
      type="button"
      className={cn("text-brand text-left text-xs underline-offset-2 hover:underline")}
      onClick={() => void openLink(url).catch(() => {})}
    >
      {hint}
    </button>
  );
}
