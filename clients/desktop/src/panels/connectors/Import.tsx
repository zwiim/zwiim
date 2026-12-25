import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Loader2, X } from "lucide-react";
import { hasCapability, type ImportCandidate, type ImportItem, type ImportResult } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { agentsIn, grantPlace, LOCAL_NEEDS_MACOS, packageLine, type Root } from "@/lib/connectors";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { asChoice, FolderRow, type FolderDraft } from "./Folders";
import { ErrorLine, Field, GroupHeading, hostOf, joined, LocalTag, Logo, MONO_INPUT, SetupSheet, Steps, type SetupStep } from "./parts";
import { runtimeStep, useRuntimes } from "./RuntimeCard";

/** What the agents' settings hold, as the Host read them. */
export interface Scan {
  servers: ImportCandidate[];
  warnings: { agent: string; message: string }[];
}

/** What the person settles for an `npx` or `uvx` server before it is imported. */
interface LocalChoice {
  /** The version to install; null while the latest is being looked up. */
  version: string | null;
  folders: FolderDraft[];
  /** The keys the agent's settings don't hold, by variable name. */
  secrets: Record<string, string>;
  /** Why the version couldn't be looked up. */
  problem?: string;
}

const startChoice = (s: ImportCandidate): LocalChoice => ({
  version: s.local?.package.version ?? null,
  folders: (s.local?.folders ?? []).map((f) => ({ name: f.name, path: f.path, write: f.write })),
  secrets: {},
});

/** Whether a server's choices are all made. */
const decided = (s: ImportCandidate, c: LocalChoice) =>
  c.version !== null &&
  c.folders.every((f) => f.path.trim()) &&
  (s.local?.keys ?? []).every((k) => k.has_value || c.secrets[k.name]?.trim());

/** What happened to one server, once Import has run. */
interface Outcome extends ImportResult {
  /** Why it couldn't be allowed in this workspace, when it couldn't. */
  grant_error?: string;
}

/** Whether Zwiim can import it on this Host. */
export function useCanImport() {
  const canLocal = useHost((s) => hasCapability(s.connection.compat, "connector.stdio"));
  return (s: ImportCandidate) => s.importable && (!s.local || canLocal);
}

/** Where a server is and which agents have it: `mcp.context7.com in Claude Code and Codex`. */
export const origin = (s: ImportCandidate) =>
  `${s.local ? packageLine(s.local.package) : s.url ? hostOf(s.url) : "Runs a program"}, in ${joined(s.agents)}${
    s.credential === "key" ? ", with its key" : ""
  }`;

/**
 * The choices of the servers ticked for import, and the version lookups of
 * those whose settings name none (installed at the latest, which the person
 * sees first).
 */
function useChoices(chosen: ImportCandidate[]) {
  const controller = useController();
  const [choices, setChoices] = useState<Record<string, LocalChoice>>({});
  const choiceOf = (s: ImportCandidate) => choices[s.key] ?? startChoice(s);
  const change = (s: ImportCandidate, patch: Partial<LocalChoice>) =>
    setChoices((all) => ({ ...all, [s.key]: { ...(all[s.key] ?? startChoice(s)), ...patch } }));
  const lookups = useRef(new Set<string>());
  useEffect(() => {
    for (const s of chosen) {
      if (!s.local || s.local.package.version !== null || choices[s.key]?.version || lookups.current.has(s.key)) continue;
      lookups.current.add(s.key);
      controller.resolveConnectorPackage({ type: s.local.package.type, name: s.local.package.name }).then(
        (r) => setChoices((all) => ({ ...all, [s.key]: { ...(all[s.key] ?? startChoice(s)), version: r.package.version } })),
        (e) => setChoices((all) => ({ ...all, [s.key]: { ...(all[s.key] ?? startChoice(s)), problem: errorMessage(e) } })),
      );
    }
  });
  /** What the Host takes for each, with the choices made. */
  const items = (servers: ImportCandidate[], removing: (s: ImportCandidate) => boolean) =>
    servers.map((s): ImportItem => {
      const item: ImportItem = { key: s.key, remove_from_agents: removing(s) };
      if (!s.local) return item;
      const c = choiceOf(s);
      const secrets = Object.fromEntries(Object.entries(c.secrets).filter(([, v]) => v.trim()));
      return {
        ...item,
        ...(s.local.package.version === null && c.version ? { version: c.version } : {}),
        ...(c.folders.length ? { folders: c.folders.map((f) => asChoice(f)) } : {}),
        ...(Object.keys(secrets).length ? { secrets } : {}),
      };
    });
  return { choiceOf, change, items };
}

/** Imports the items, then allows each one made in this workspace. */
async function importAndAllow(
  controller: ReturnType<typeof useController>,
  items: ImportItem[],
  root: Root,
): Promise<Record<string, Outcome>> {
  const r = await controller.importConnectors(items);
  const made: Record<string, Outcome> = {};
  for (const result of r.results) {
    made[result.key] = result;
    if (!result.connector_id) continue;
    try {
      await controller.setConnectorGrant({
        connector_id: result.connector_id,
        ...grantPlace(root),
        default_policy: "ask",
        new_tools: "ask",
      });
    } catch (e) {
      made[result.key] = { ...result, grant_error: errorMessage(e) };
    }
  }
  return made;
}

/** What importing a server came to, in lines. */
function result(outcome: Outcome): { text: string; bad: boolean }[] {
  if (outcome.error) return [{ text: `Couldn't import it: ${outcome.error.message}`, bad: true }];
  const lines = [{ text: "Imported", bad: false }];
  if (outcome.validation_error) {
    lines[0] = { text: `Imported, but it didn't connect: ${outcome.validation_error.message}`, bad: true };
  }
  if (outcome.grant_error) lines.push({ text: `Couldn't allow it here: ${outcome.grant_error}`, bad: true });
  if (outcome.removed_from?.length) {
    lines.push({ text: `Removed from ${joined(outcome.removed_from)}'s settings`, bad: false });
  }
  if (outcome.removal_error) lines.push({ text: `Couldn't remove it: ${outcome.removal_error}`, bad: true });
  return lines;
}

/** The ticked box for taking a server out of its agents' settings, off by default. */
function RemoveFromAgents({
  server,
  checked,
  disabled,
  onChange,
}: {
  server: ImportCandidate;
  checked: boolean;
  disabled: boolean;
  onChange(): void;
}) {
  const agents = joined(server.agents);
  return (
    <label className="flex items-start gap-2">
      <input
        type="checkbox"
        className="mt-0.5"
        aria-label={`Also remove ${server.name} from ${agents}'s settings`}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <span>
        <span className="text-ui block">Also remove it from {agents}'s settings</span>
        <span className="text-muted-foreground block text-xs">Without this, it shows up twice in {agents}.</span>
      </span>
    </label>
  );
}

/** What an `npx` or `uvx` server still needs, as steps: its version, its folders, the keys its settings leave out. */
function localSteps(
  server: ImportCandidate,
  local: NonNullable<ImportCandidate["local"]>,
  choice: LocalChoice,
  locked: boolean,
  onChoice: (patch: Partial<LocalChoice>) => void,
): SetupStep[] {
  const missing = local.keys.filter((k) => !k.has_value);
  const kept = local.keys.filter((k) => k.has_value);
  const from = local.package.type === "npm" ? "npm" : "PyPI";
  const steps: SetupStep[] = [
    {
      key: "version",
      title: "Check the version",
      auto: true,
      ready: choice.version !== null,
      summary: choice.problem ? (
        <span className="text-destructive">
          Couldn't look up {local.package.name}: {choice.problem}
        </span>
      ) : choice.version ? (
        <span className="font-mono">{`${local.package.name} ${choice.version} from ${from}`}</span>
      ) : (
        `Looking up the latest ${local.package.name}…`
      ),
      body: null,
    },
  ];
  if (choice.folders.length > 0) {
    steps.push({
      key: "folders",
      title: choice.folders.length === 1 ? "Check its folder" : "Check its folders",
      ready: choice.folders.every((f) => f.path.trim()),
      summary: choice.folders.map((f) => f.path.trim()).join(", "),
      body: (
        <>
          <p className="text-muted-foreground text-xs">
            From {joined(server.agents)}'s settings. It sees only these folders, nothing else on this computer.
          </p>
          <div className="divide-border divide-y">
            {choice.folders.map((f, i) => (
              <FolderRow
                key={f.name}
                name={f.name}
                draft={f}
                canWrite
                disabled={locked}
                onChange={(d) => onChoice({ folders: choice.folders.map((x, j) => (j === i ? d : x)) })}
              />
            ))}
          </div>
        </>
      ),
    });
  }
  if (local.keys.length > 0) {
    steps.push({
      key: "keys",
      title: "Add its keys",
      ready: missing.every((k) => choice.secrets[k.name]?.trim()),
      summary: local.keys.map((k) => k.name).join(", "),
      body: (
        <>
          <p className="text-muted-foreground text-xs">
            {missing.length > 0
              ? "Its settings name these without a value. Paste each one; it goes into the keychain."
              : "Kept from the agent's settings, in the keychain."}
          </p>
          {missing.map((k) => (
            <Field key={k.name} label={k.name}>
              <input
                type="password"
                aria-label={`${k.name} for ${server.name}`}
                className={MONO_INPUT}
                disabled={locked}
                value={choice.secrets[k.name] ?? ""}
                onChange={(e) => onChoice({ secrets: { ...choice.secrets, [k.name]: e.target.value } })}
              />
            </Field>
          ))}
          {kept.length > 0 && (
            <p className="text-muted-foreground text-xs">
              <span className="text-foreground font-mono">{kept.map((k) => k.name).join(", ")}</span>
              {missing.length > 0 ? ": kept from the agent's settings, in the keychain." : ""}
            </p>
          )}
        </>
      ),
    });
  }
  return steps;
}

/**
 * One server from the agents' settings, as a setup sheet: what it runs on, its
 * version, folders and keys, and whether to take it out of the agents'
 * settings; then Import.
 */
export function ImportOne({
  server,
  root,
  footnote,
  onBack,
  onClose,
  onDone,
}: {
  server: ImportCandidate;
  root: Root;
  footnote: React.ReactNode;
  onBack(): void;
  onClose(): void;
  /** The connector made, so the list shows it. */
  onDone(ids: string[]): Promise<void>;
}) {
  const controller = useController();
  const online = useOnline();
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { choiceOf, change, items } = useChoices([server]);
  const local = server.local ?? null;
  const runtime = local ? (local.package.type === "npm" ? "node" : "uv") : null;
  const { status, set } = useRuntimes(undefined, runtime !== null);
  const choice = choiceOf(server);
  const ready = online && !busy && outcome === null && (!local || decided(server, choice));

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const made = (await importAndAllow(controller, items([server], () => remove), root))[server.key];
      const id = made?.connector_id ?? null;
      // Something to read first: a failure, or a part that didn't go through.
      if (!made || !id || made.error || made.grant_error || made.removal_error) {
        setOutcome(made ?? null);
        setBusy(false);
        return;
      }
      await onDone([id]);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const steps: SetupStep[] = [];
  if (runtime) steps.push(runtimeStep(runtime, status, set));
  if (local) steps.push(...localSteps(server, local, choice, busy, (patch) => change(server, patch)));

  return (
    <SetupSheet
      name={server.name}
      title={server.name}
      description={`From ${joined(server.agents)}'s settings`}
      meta={local ? packageLine(local.package) : server.url ? hostOf(server.url) : undefined}
      notice={server.credential === "key" ? "Its key goes into the keychain on the Host's computer." : undefined}
      onBack={onBack}
      onClose={onClose}
      onSubmit={() => (outcome ? void onDone(outcome.connector_id ? [outcome.connector_id] : []) : void run())}
      ready={outcome !== null || ready}
      busy={busy}
      action={outcome ? "Done" : `Import ${server.name}`}
      footnote={footnote}
      error={error}
    >
      <Steps steps={steps} />
      {outcome ? (
        <div className="space-y-0.5" role="status">
          {result(outcome).map((line) => (
            <p key={line.text} className={line.bad ? "text-destructive text-xs" : "text-done text-xs"}>
              {line.text}
            </p>
          ))}
        </div>
      ) : (
        <RemoveFromAgents server={server} checked={remove} disabled={busy} onChange={() => setRemove((r) => !r)} />
      )}
    </SetupSheet>
  );
}

/**
 * "Import from your agents": every MCP server found in the agents' settings
 * on the Host's computer, the ones Zwiim can import ticked. Importing copies
 * them; taking one out of an agent's settings is a choice per server, off by
 * default. Each row then says how it went.
 */
export function ImportAll({
  scan,
  failed,
  root,
  rootName,
  onBack,
  onClose,
  onDone,
}: {
  scan: Scan | null;
  failed: string | null;
  root: Root;
  rootName: string | null;
  onBack(): void;
  onClose(): void;
  /** The connectors made, so the list shows them. */
  onDone(ids: string[]): Promise<void>;
}) {
  const controller = useController();
  const online = useOnline();
  const can = useCanImport();
  const importable = scan?.servers.filter(can) ?? [];
  const added = scan?.servers.filter((s) => s.added_as !== null) ?? [];
  const later = scan?.servers.filter((s) => !can(s) && s.added_as === null) ?? [];
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const shownPicked = picked ?? new Set(importable.map((s) => s.key));
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome> | null>(null);
  const chosen = importable.filter((s) => shownPicked.has(s.key));
  const { choiceOf, change, items } = useChoices(chosen);
  const runtimes = (["node", "uv"] as const).filter((r) =>
    chosen.some((s) => s.local && (s.local.package.type === "npm" ? "node" : "uv") === r),
  );
  const { status, set } = useRuntimes(undefined, runtimes.length > 0);
  const done = outcomes !== null;
  const complete = chosen.every((s) => !s.local || decided(s, choiceOf(s)));

  const toggle = (all: Set<string>, key: string) => {
    const next = new Set(all);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setOutcomes(await importAndAllow(controller, items(chosen, (s) => removing.has(s.key)), root));
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }

  const imported = Object.values(outcomes ?? {})
    .map((o) => o.connector_id)
    .filter((id): id is string => id !== null);

  return (
    <>
      <header className="flex shrink-0 items-start gap-3 pt-5 pr-3 pb-4 pl-6">
        <Tooltip content="Back to search">
          <Button size="icon-sm" variant="ghost" className="-ml-2 mt-0.5" aria-label="Back to search" onClick={onBack}>
            <ChevronLeft />
          </Button>
        </Tooltip>
        <div className="min-w-0 flex-1">
          <h3 className="text-lg leading-tight font-semibold">Import from your agents</h3>
          <p className="text-muted-foreground text-ui">MCP servers already set up in their settings on the Host's computer</p>
        </div>
        <Tooltip content="Close">
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </Tooltip>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 pb-4">
        {failed ? (
          <ErrorLine>{failed}</ErrorLine>
        ) : !scan ? (
          <p className="text-muted-foreground text-ui">Looking at your agents' settings…</p>
        ) : (
          <>
            {scan.warnings.map((w) => (
              <p key={w.agent} className="text-muted-foreground text-xs" role="note">
                Couldn't read {w.agent}'s settings, so its servers aren't listed. {w.message}
              </p>
            ))}
            {scan.servers.length === 0 && <p className="text-muted-foreground text-ui">No MCP servers found in your agents' settings.</p>}
            {!done && runtimes.map((r) => {
              const step = runtimeStep(r, status, set);
              return step.ready ? null : <div key={r} className="bg-card rounded-card px-4 py-3">{step.body}</div>;
            })}
            {importable.length > 0 && (
              <section aria-label="Can import">
                <GroupHeading title="Can import" count={importable.length}>
                  {!done && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        setPicked(chosen.length === importable.length ? new Set() : new Set(importable.map((s) => s.key)))
                      }
                    >
                      {chosen.length === importable.length ? "Select none" : "Select all"}
                    </Button>
                  )}
                </GroupHeading>
                <div className="divide-border divide-y">
                  {importable.map((s) => {
                    const outcome = outcomes?.[s.key] ?? null;
                    const checked = shownPicked.has(s.key);
                    const locked = done || busy;
                    return (
                      <div key={s.key} data-testid={`import-${s.key}`} className="py-2">
                        <label className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            aria-label={`Import ${s.name}`}
                            checked={checked}
                            disabled={locked}
                            onChange={() => setPicked(toggle(shownPicked, s.key))}
                          />
                          <Logo name={s.name} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="text-ui truncate font-medium">{s.name}</span>
                              {s.local && <LocalTag />}
                            </span>
                            <span className="text-muted-foreground block truncate text-xs">{origin(s)}</span>
                          </span>
                        </label>
                        {checked && !outcome && (
                          <div className="space-y-3 pt-2 pl-17">
                            {s.local && (
                              <Steps steps={localSteps(s, s.local, choiceOf(s), locked, (patch) => change(s, patch))} />
                            )}
                            <RemoveFromAgents
                              server={s}
                              checked={removing.has(s.key)}
                              disabled={locked}
                              onChange={() => setRemoving((r) => toggle(r, s.key))}
                            />
                          </div>
                        )}
                        {outcome && (
                          <div className="space-y-0.5 pt-1 pl-17" role="status">
                            {result(outcome).map((line) => (
                              <p key={line.text} className={line.bad ? "text-destructive text-xs" : "text-done text-xs"}>
                                {line.text}
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            {added.length > 0 && (
              <section aria-label="Already added">
                <GroupHeading title="Already added" count={added.length} />
                {added.map((s) => (
                  <Plain key={s.key} server={s} line={`Added as ${s.added_as}`} />
                ))}
              </section>
            )}
            {later.length > 0 && (
              <section aria-label="Not yet possible">
                <GroupHeading title="Not yet possible" count={later.length} />
                {later.map((s) => (
                  <Plain
                    key={s.key}
                    server={s}
                    line={s.importable && s.local ? LOCAL_NEEDS_MACOS : (s.reason ?? "Zwiim can't import this one yet")}
                  />
                ))}
              </section>
            )}
            {importable.length > 0 && !done && (
              <p className="text-muted-foreground text-xs">
                Importing copies a server. A key goes into the keychain on the Host's computer. The agents' own settings stay
                as they are unless you choose to remove it.
              </p>
            )}
            <ErrorLine>{error}</ErrorLine>
          </>
        )}
      </div>
      <footer className="border-border flex h-14 shrink-0 items-center gap-2 border-t px-6">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{agentsIn(rootName)} can use them once imported</span>
        {done ? (
          <Button size="sm" onClick={() => void onDone(imported)}>
            Done
          </Button>
        ) : (
          <Button size="sm" disabled={!online || busy || chosen.length === 0 || !complete} onClick={() => void run()}>
            {busy && <Loader2 className="animate-spin" />}
            {chosen.length > 0 ? `Import ${chosen.length}` : "Import"}
          </Button>
        )}
      </footer>
    </>
  );
}

/** A server that can't be imported, with why. */
function Plain({ server, line }: { server: ImportCandidate; line: string }) {
  return (
    <div data-testid={`import-${server.key}`} className={cn("flex items-center gap-3 py-2 opacity-70")}>
      <Logo name={server.name} />
      <span className="min-w-0 flex-1">
        <span className="text-ui block truncate font-medium">{server.name}</span>
        <span className="text-muted-foreground block truncate text-xs">{origin(server)}</span>
        <span className="text-muted-foreground block text-xs">{line}</span>
      </span>
    </div>
  );
}
