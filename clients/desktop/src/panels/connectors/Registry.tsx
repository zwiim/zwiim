import { useEffect, useState } from "react";
import { ChevronLeft, Loader2, Search } from "lucide-react";
import { hasCapability, type NewRegistryConnector, type RegistryEntry } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { LOCAL_NEEDS_MACOS, packageLine } from "@/lib/connectors";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { Field, hostOf, INPUT, LocalNote, LocalTag, Logo } from "./parts";
import { RuntimeCard } from "./RuntimeCard";

/** How long typing pauses before the Host is asked. */
const DEBOUNCE_MS = 350;

const titleOf = (e: RegistryEntry) => e.title ?? e.name;
/** The entry's key, when its address asks for one. */
const takesKey = (e: RegistryEntry) => e.headers.some((h) => h.secret);

/** "Search the MCP Registry": the Host's search of the official Registry, as the person types. */
export function RegistryList({
  note,
  onPick,
  onBack,
  onCancel,
}: {
  note: React.ReactNode;
  onPick(entry: RegistryEntry): void;
  onBack(): void;
  onCancel(): void;
}) {
  const controller = useController();
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<RegistryEntry[]>([]);
  const [more, setMore] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = query.trim();

  useEffect(() => {
    setEntries([]);
    setMore(null);
    setError(null);
    if (!q) {
      setSearching(false);
      return;
    }
    setSearching(true);
    let live = true;
    const timer = setTimeout(() => {
      controller
        .searchConnectorRegistry(q)
        .then((r) => {
          if (!live) return;
          setEntries(r.entries);
          setMore(r.next_cursor);
          setSearching(false);
        })
        .catch((e) => {
          if (!live) return;
          setError(errorMessage(e));
          setSearching(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [controller, q]);

  async function loadMore() {
    if (!more) return;
    setSearching(true);
    try {
      const r = await controller.searchConnectorRegistry(q, more);
      setEntries((now) => [...now, ...r.entries]);
      setMore(r.next_cursor);
    } catch (e) {
      setError(errorMessage(e));
    }
    setSearching(false);
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
        <div className="text-muted-foreground flex h-8 items-center text-2xs font-semibold tracking-wider uppercase">
          MCP Registry
        </div>
        <label className="bg-background ring-border text-faint rounded-control mb-2 flex h-8 items-center gap-2 px-2 ring-1 ring-inset">
          <Search className="size-3.5 shrink-0" />
          <input
            autoFocus
            className="text-foreground placeholder:text-faint text-ui min-w-0 flex-1 bg-transparent"
            placeholder="Search by name"
            aria-label="Search the MCP Registry"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {searching && <Loader2 className="size-3.5 shrink-0 animate-spin" />}
        </label>
        {!q && <p className="text-faint py-2 text-xs">Type what you're looking for, such as a service's name.</p>}
        {error && (
          <p className="text-destructive py-2 text-xs" role="alert">
            {error}
          </p>
        )}
        {q && !searching && !error && entries.length === 0 && (
          <p className="text-muted-foreground py-2 text-xs">Nothing in the Registry matches.</p>
        )}
        {entries.map((e) => (
          <RegistryRow key={`${e.name}@${e.version}`} entry={e} onPick={onPick} />
        ))}
        {more && (
          <Button size="sm" variant="ghost" disabled={searching} onClick={() => void loadMore()}>
            Show more
          </Button>
        )}
      </div>
      <footer className="border-border flex h-14 shrink-0 items-center gap-2 border-t px-6">
        {note}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onBack}>
          Back
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </footer>
    </>
  );
}

/** One result: addable ones open; the others say why they can't be. */
function RegistryRow({ entry, onPick }: { entry: RegistryEntry; onPick(entry: RegistryEntry): void }) {
  const canLocal = useHost((s) => hasCapability(s.connection.compat, "connector.stdio"));
  const blocked = !!entry.local && !canLocal;
  const body = (
    <>
      <Logo name={titleOf(entry)} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="text-ui truncate font-medium">{titleOf(entry)}</span>
          {entry.local && <LocalTag />}
        </span>
        <span className="text-faint block truncate text-xs">{entry.description}</span>
        {blocked ? (
          <span className="text-muted-foreground block text-xs">{LOCAL_NEEDS_MACOS}</span>
        ) : (
          !entry.available && <span className="text-muted-foreground block text-xs">{entry.reason}</span>
        )}
      </span>
    </>
  );
  const id = `registry-${entry.name}`;
  if (!entry.available || blocked) {
    return (
      <div data-testid={id} className="flex w-full items-center gap-3 px-2 py-2 opacity-60">
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-testid={id}
      className="ease-std rounded-control hover:bg-muted flex w-full items-center gap-3 px-2 py-2 text-left transition-colors duration-120"
      onClick={() => onPick(entry)}
    >
      {body}
    </button>
  );
}

/** One Registry server: its key field when it asks for one, then Add; a sign-in follows adding where the service wants one. */
export function RegistryService({
  entry,
  note,
  add,
  onBack,
  onCancel,
}: {
  entry: RegistryEntry;
  note: React.ReactNode;
  add(request: NewRegistryConnector): Promise<void>;
  onBack(): void;
  onCancel(): void;
}) {
  const online = useOnline();
  const [label, setLabel] = useState("Default");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const local = entry.local ?? null;
  const needsKey = takesKey(entry);
  // A local server's settings are kept as keys, each sent by its name.
  const [values, setValues] = useState<Record<string, string>>({});
  const filled = (name: string) => values[name]?.trim();
  const ready =
    online && !busy && label.trim() && (!needsKey || key.trim()) && (local?.env ?? []).every((v) => !v.required || filled(v.name));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await add({
        registry: { name: entry.name, version: entry.version },
        label: label.trim(),
        ...(needsKey ? { secret: key.trim() } : {}),
        ...(local
          ? { secrets: Object.fromEntries(local.env.filter((v) => filled(v.name)).map((v) => [v.name, values[v.name]!])) }
          : {}),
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
          MCP Registry
        </Button>
        <div className="flex items-center gap-3">
          <Logo name={titleOf(entry)} large />
          <div className="min-w-0 flex-1">
            <div className="text-ui font-medium">{titleOf(entry)}</div>
            <div className="text-muted-foreground text-xs">{entry.description}</div>
            <div className="text-muted-foreground truncate font-mono text-xs">
              {local ? packageLine(local.package) : `${entry.url ? hostOf(entry.url) : entry.name} · ${entry.version}`}
            </div>
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          Listed in the MCP Registry, which anyone can publish to. Zwiim hasn't checked it.
        </p>
        {local ? (
          <>
            <LocalNote />
            <RuntimeCard runtime={local.package.type === "npm" ? "node" : "uv"} />
            {local.note && <p className="text-muted-foreground text-xs">{local.note}</p>}
            {local.env.length > 0 && (
              <Field label="Keys and settings" note="Saved in the Host's keychain. Agents never see them.">
                <div className="ring-border divide-border bg-muted rounded-card divide-y ring-1 ring-inset">
                  {local.env.map((v) => (
                    <label key={v.name} className="flex items-center gap-2 px-4 py-2">
                      <span className="w-40 shrink-0">
                        <span className="text-ui block truncate font-mono">{v.name}</span>
                        <span className="text-muted-foreground block text-xs">{v.required ? "Needed" : "Optional"}</span>
                      </span>
                      <input
                        type="password"
                        aria-label={v.name}
                        className={INPUT}
                        value={values[v.name] ?? ""}
                        onChange={(e) => setValues({ ...values, [v.name]: e.target.value })}
                      />
                    </label>
                  ))}
                </div>
              </Field>
            )}
          </>
        ) : needsKey ? (
          <Field label="API key" hint="Saved on the Host. Agents never see it.">
            <input
              autoFocus
              type="password"
              aria-label="API key"
              className={INPUT}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </Field>
        ) : (
          <p className="text-faint text-xs">
            This server lists no key. If it asks you to sign in, Sign in appears once it is added.
          </p>
        )}
        <div className="flex gap-3">
          <Field label="Label" hint="To tell two accounts apart.">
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
          Add {titleOf(entry)}
        </Button>
      </footer>
    </>
  );
}
