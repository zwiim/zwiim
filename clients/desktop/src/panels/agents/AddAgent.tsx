// Add another agent (spec §9.3): from the ACP registry, which the Host fetches,
// or the person's own command. Environment values are write-only: typed here,
// sent once on submit to the Host's keychain, and never shown again.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Loader2, Minus, Plus, Search, TriangleAlert, X } from "lucide-react";
import type { AgentSummary, RegistryList } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { customId } from "./library";

type Tab = "registry" | "command";
const TABS: { id: Tab; label: string }[] = [
  { id: "registry", label: "ACP registry" },
  { id: "command", label: "Your own command" },
];

/** The right side while adding: the warning, then the registry or the command form. */
export function AddAgent({ onAdded, onClose }: { onAdded(agent: string): void; onClose(): void }) {
  const [tab, setTab] = useState<Tab>("registry");
  const id = useId();
  const refs = useRef<Record<Tab, HTMLButtonElement | null>>({ registry: null, command: null });

  return (
    <>
      <header className="border-border flex h-16 shrink-0 items-center gap-3 border-b pr-3 pl-6">
        <span className="bg-secondary text-muted-foreground rounded-control grid size-7 shrink-0 place-items-center" aria-hidden>
          <Plus className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold">Add another agent</h3>
          <div className="text-muted-foreground text-xs">Any agent that speaks ACP</div>
        </div>
        <Tooltip content="Close">
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </Tooltip>
      </header>
      <div className="presence-fade flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-4 pb-6">
        <div className="mb-3 flex gap-0.5" role="tablist" aria-label="Add from">
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(n) => void (refs.current[t.id] = n)}
              type="button"
              role="tab"
              id={`${id}-${t.id}`}
              aria-selected={tab === t.id}
              // Only the shown tab's panel is rendered.
              aria-controls={tab === t.id ? `${id}-${t.id}-panel` : undefined}
              tabIndex={tab === t.id ? 0 : -1}
              className={cn(
                "text-ui rounded-control h-7 px-3 transition-colors duration-120 ease-std",
                tab === t.id ? "bg-accent text-foreground font-medium" : "text-muted-foreground hover:bg-muted",
              )}
              onClick={() => setTab(t.id)}
              onKeyDown={(e) => {
                const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (!by) return;
                e.preventDefault();
                const next = TABS[(i + by + TABS.length) % TABS.length]!.id;
                setTab(next);
                refs.current[next]?.focus();
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div
          role="note"
          className="bg-warn/10 ring-warn/25 text-muted-foreground rounded-card mb-4 flex items-start gap-2.5 px-3 py-2.5 text-xs ring-1 ring-inset"
        >
          <TriangleAlert className="text-warn-text mt-px size-4 shrink-0" aria-hidden />
          <span>
            Zwiim doesn't check these the way it checks its own. It still gives them Zwiim's instructions, approvals
            and tools.
          </span>
        </div>
        <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}`}>
          {tab === "registry" ? <RegistryTab onAdded={onAdded} /> : <CommandForm onSaved={onAdded} />}
        </div>
      </div>
    </>
  );
}

function RegistryTab({ onAdded }: { onAdded(agent: string): void }) {
  const controller = useController();
  const online = useOnline();
  const [list, setList] = useState<RegistryList | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      setFailed(null);
      try {
        setList(await controller.agentRegistry(refresh));
      } catch (e) {
        setFailed(errorMessage(e));
      }
    },
    [controller],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function add(registryId: string) {
    setAdding(registryId);
    setError(null);
    try {
      onAdded(await controller.addAgentFromRegistry(registryId));
    } catch (e) {
      setError(errorMessage(e));
      setAdding(null);
    }
  }

  const q = query.trim().toLowerCase();
  const shown = (list?.agents ?? []).filter(
    (a) => !q || [a.name, a.description, a.registry_id, ...a.authors].some((s) => s.toLowerCase().includes(q)),
  );

  return (
    <div className="flex flex-col gap-2">
      <label className="bg-background ring-border text-faint rounded-control flex h-8 items-center gap-2 px-2 ring-1 ring-inset">
        <Search className="size-3.5 shrink-0" />
        <input
          className="text-foreground placeholder:text-faint text-ui min-w-0 flex-1 bg-transparent"
          placeholder="Search the ACP registry"
          aria-label="Search the ACP registry"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {list?.stale && (
        <p className="text-warn-text text-xs" role="status">
          {list.stale} Showing the list from {new Date(list.fetched_at).toLocaleString()}.
        </p>
      )}
      {failed && (
        <div className="flex items-center gap-2" role="alert">
          <span className="text-destructive text-ui flex-1">{failed}</span>
          <Button size="xs" variant="outline" disabled={!online} onClick={() => void load(true)}>
            Try again
          </Button>
        </div>
      )}
      {!list && !failed && <p className="text-faint text-xs">Loading the ACP registry…</p>}
      {list && (
        <div className="rounded-card border" data-testid="registry-list">
          {shown.length === 0 && <p className="text-muted-foreground px-3.5 py-3 text-xs">No agents match.</p>}
          {shown.map((a) => (
            <div key={a.registry_id} className="flex min-h-13 items-center gap-3 border-t py-2 pr-3 pl-3.5 first:border-t-0">
              <span className="bg-secondary rounded-control text-ui grid size-6 shrink-0 place-items-center font-semibold" aria-hidden>
                {a.name.charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-ui truncate font-medium">{a.name}</div>
                <div className="text-muted-foreground line-clamp-2 text-xs">
                  {[a.authors.join(", "), a.description].filter(Boolean).join(" · ")}
                </div>
              </div>
              {a.added ? (
                <span className="text-muted-foreground text-xs">Added</span>
              ) : !a.runs_here ? (
                <span className="text-faint text-xs">Not for this Mac</span>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={`Add ${a.name}`}
                  disabled={!online || adding !== null}
                  onClick={() => void add(a.registry_id)}
                >
                  {adding === a.registry_id && <Loader2 className="animate-spin" />}
                  Add
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="text-destructive text-ui" role="alert">
          {error}
        </p>
      )}
      <p className="text-faint text-xs">From agentclientprotocol.com. Agents Zwiim already ships are left out.</p>
    </div>
  );
}

/** One environment variable in the form: its name, and a value only when one was typed. */
interface EnvRow {
  key: number;
  name: string;
  value: string;
  /** Its value is in the keychain already; an empty value keeps it. */
  stored: boolean;
}

/** Arguments as typed: split on spaces, with "quotes" or 'quotes' keeping one together. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

/** The arguments back as text, quoting the ones with spaces. */
export function joinArgs(args: string[]): string {
  return args.map((a) => (a === "" || /\s/.test(a) ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a)).join(" ");
}

/**
 * The "Your own command" form, and the Edit form of an added agent (`agent`).
 * Nothing saves until it is submitted; a registry agent changes only its name,
 * environment and tools.
 */
export function CommandForm({
  agent,
  onSaved,
  onCancel,
}: {
  agent?: AgentSummary;
  onSaved(agent: string): void;
  onCancel?(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const def = agent?.definition ?? null;
  const fromRegistry = agent?.source === "registry";
  const nextKey = useRef(0);
  const [name, setName] = useState(agent?.name ?? "");
  const [command, setCommand] = useState(def?.command ?? "");
  const [args, setArgs] = useState(def ? joinArgs(def.args) : "");
  const [env, setEnv] = useState<EnvRow[]>(() =>
    (def?.env ?? []).map((n) => ({ key: nextKey.current++, name: n, value: "", stored: true })),
  );
  const [tools, setTools] = useState(def?.supports_mcp ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const named = env.filter((r) => r.name.trim());
  const missing = named.find((r) => !r.stored && !r.value);
  const ready = online && !busy && name.trim() && (fromRegistry || command.trim()) && !missing;

  async function save() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const values: Record<string, string | null> = {};
      for (const r of named) values[r.name.trim()] = r.value ? r.value : null;
      const saved = await controller.saveCustomAgent({
        ...(agent ? { id: customId(agent.agent) } : {}),
        name: name.trim(),
        ...(fromRegistry ? {} : { command: command.trim(), args: splitArgs(args) }),
        env: values,
        supports_mcp: tools,
      });
      // Sent once: the typed values leave the form.
      setEnv((rows) => rows.map((r) => ({ ...r, value: "", stored: r.stored || !!r.value })));
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const set = (key: number, change: Partial<EnvRow>) =>
    setEnv((rows) => rows.map((r) => (r.key === key ? { ...r, ...change } : r)));

  return (
    <form
      className="flex flex-col gap-4"
      aria-label={agent ? `Edit ${agent.name}` : "Your own command"}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="Name">
        <Input aria-label="Name" placeholder="My agent" value={name} autoFocus={!!agent} onChange={(e) => setName(e.target.value)} />
      </Field>
      {!fromRegistry && (
        <>
          <Field label="Command" hint="Must be on this Mac's PATH, or a full path.">
            <Input
              aria-label="Command"
              className="font-mono"
              placeholder="my-agent"
              spellCheck={false}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </Field>
          <Field label="Arguments" hint='Separated by spaces; "quote" one with spaces in it.'>
            <Input
              aria-label="Arguments"
              className="font-mono"
              placeholder="--acp"
              spellCheck={false}
              value={args}
              onChange={(e) => setArgs(e.target.value)}
            />
          </Field>
        </>
      )}
      <Field label="Environment" hint="Values are kept in this Mac's keychain and never shown again.">
        <div className="flex flex-col gap-1.5" data-testid="agent-env">
          {env.map((r) => (
            <div key={r.key} className="flex items-center gap-1.5">
              <Input
                aria-label="Variable name"
                className="w-44 shrink-0 font-mono"
                placeholder="API_KEY"
                spellCheck={false}
                autoComplete="off"
                value={r.name}
                readOnly={r.stored}
                onChange={(e) => set(r.key, { name: e.target.value })}
              />
              <Input
                aria-label={`Value of ${r.name.trim() || "the variable"}`}
                className="flex-1 font-mono"
                type="password"
                // Not offered to Passwords: it is the agent's, kept in the Host's keychain.
                autoComplete="new-password"
                spellCheck={false}
                placeholder={r.stored ? "Kept in the keychain" : "Value"}
                value={r.value}
                onChange={(e) => set(r.key, { value: e.target.value })}
              />
              <Tooltip content="Remove">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${r.name.trim() || "variable"}`}
                  onClick={() => setEnv((rows) => rows.filter((x) => x.key !== r.key))}
                >
                  <Minus />
                </Button>
              </Tooltip>
            </div>
          ))}
          <div>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setEnv((rows) => [...rows, { key: nextKey.current++, name: "", value: "", stored: false }])}
            >
              <Plus /> Add a variable
            </Button>
          </div>
        </div>
      </Field>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-ui">Give it Zwiim's tools</div>
          <div className="text-muted-foreground text-xs">Git, browser and questions. Turn off if the agent refuses them.</div>
        </div>
        <Switch checked={tools} onChange={setTools} label="Give it Zwiim's tools" />
      </div>
      {missing && <p className="text-muted-foreground text-xs">Give {missing.name.trim()} a value.</p>}
      {error && (
        <p className="text-destructive text-ui" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" variant="brand" disabled={!ready}>
          {busy && <Loader2 className="animate-spin" />}
          {agent ? "Save" : "Add agent"}
        </Button>
      </div>
    </form>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-muted-foreground text-xs">{label}</div>
      {children}
      {hint && <p className="text-faint text-xs">{hint}</p>}
    </div>
  );
}
