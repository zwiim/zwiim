import { useCallback, useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import type { ImportCandidate, ImportResult } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { errorMessage, useController, useOnline, useRemoteHost } from "@/lib/host-context";
import { Caption, hostOf, Logo } from "./parts";

/** "Claude Code", "Claude Code and Codex", "A, B and C". */
const joined = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** What happened to one server, once Import has run. */
interface Outcome extends ImportResult {
  /** Why it couldn't be allowed in this workspace, when it couldn't. */
  grant_error?: string;
}

/**
 * "Import from your agents": the MCP servers already set up in the agents'
 * settings on the Host's computer. Importing copies them; taking one out of an
 * agent's settings is a choice per server, off by default.
 */
export function ImportAgents({
  root,
  rootName,
  onDone,
  onCancel,
  onClose,
}: {
  root: string;
  rootName: string;
  /** The connectors made, so the list shows them. */
  onDone(ids: string[]): Promise<void>;
  onCancel(): void;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const remote = useRemoteHost();
  const [found, setFound] = useState<{ servers: ImportCandidate[]; warnings: { agent: string; message: string }[] } | null>(
    null,
  );
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome> | null>(null);

  const scan = useCallback(() => {
    setFailed(null);
    setFound(null);
    controller
      .scanConnectorImports()
      .then(setFound)
      .catch((e) => setFailed(errorMessage(e)));
  }, [controller]);
  // The Host's files are read on the Host's computer, so a remote one isn't asked.
  useEffect(() => {
    if (!remote) scan();
  }, [remote, scan]);

  const importable = found?.servers.filter((s) => s.importable) ?? [];
  const added = found?.servers.filter((s) => s.added_as !== null) ?? [];
  const later = found?.servers.filter((s) => !s.importable && s.added_as === null) ?? [];
  const done = outcomes !== null;
  const chosen = importable.filter((s) => picked.has(s.key));

  const toggle = (set: Set<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  async function run() {
    setBusy(true);
    setFailed(null);
    try {
      const r = await controller.importConnectors(
        chosen.map((s) => ({ key: s.key, remove_from_agents: removing.has(s.key) })),
      );
      const made: Record<string, Outcome> = {};
      for (const result of r.results) {
        made[result.key] = result;
        if (!result.connector_id) continue;
        try {
          await controller.setConnectorGrant({
            connector_id: result.connector_id,
            workspace_id: root,
            default_policy: "ask",
            new_tools: "ask",
          });
        } catch (e) {
          made[result.key] = { ...result, grant_error: errorMessage(e) };
        }
      }
      setOutcomes(made);
    } catch (e) {
      setFailed(errorMessage(e));
    }
    setBusy(false);
  }

  const imported = Object.values(outcomes ?? {})
    .map((o) => o.connector_id)
    .filter((id): id is string => id !== null);

  return (
    <>
      <header className="flex h-16 shrink-0 items-center gap-3 pr-3 pl-6">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold">Import from your agents</h3>
          <div className="text-muted-foreground text-xs">MCP servers already set up in their settings on this computer</div>
        </div>
        <Tooltip content="Close">
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </Tooltip>
      </header>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-6 pb-4">
        {remote ? (
          <p className="text-muted-foreground text-ui py-2">
            Import on the Host's computer. It reads its own agents' settings, which this device can't.
          </p>
        ) : failed ? (
          <p className="text-destructive py-2 text-xs" role="alert">
            {failed}
          </p>
        ) : !found ? (
          <p className="text-faint py-2 text-xs">Looking at your agents' settings…</p>
        ) : (
          <>
            {found.warnings.map((w) => (
              <p key={w.agent} className="text-warn-text text-xs" role="note">
                Couldn't read {w.agent}'s settings, so its servers aren't listed. {w.message}
              </p>
            ))}
            {found.servers.length === 0 && (
              <p className="text-muted-foreground text-ui py-2">No MCP servers found in your agents' settings.</p>
            )}
            {importable.length > 0 && (
              <section aria-label="Can import">
                <Caption>
                  Can import
                  {!done && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto"
                      onClick={() =>
                        setPicked(chosen.length === importable.length ? new Set() : new Set(importable.map((s) => s.key)))
                      }
                    >
                      {chosen.length === importable.length ? "Select none" : "Select all"}
                    </Button>
                  )}
                </Caption>
                {importable.map((s) => (
                  <ImportRow
                    key={s.key}
                    server={s}
                    checked={picked.has(s.key)}
                    remove={removing.has(s.key)}
                    outcome={outcomes?.[s.key] ?? null}
                    locked={done || busy}
                    onCheck={() => setPicked((p) => toggle(p, s.key))}
                    onRemove={() => setRemoving((r) => toggle(r, s.key))}
                  />
                ))}
                {!done && (
                  <p className="text-faint pt-1 text-xs">
                    Importing copies a server. A key goes into the keychain on this Mac. The agent's own settings stay as
                    they are unless you choose to remove it.
                  </p>
                )}
              </section>
            )}
            {added.length > 0 && (
              <section aria-label="Already added">
                <Caption>Already added</Caption>
                {added.map((s) => (
                  <Plain key={s.key} server={s} line={`Already added as ${s.added_as}`} />
                ))}
              </section>
            )}
            {later.length > 0 && (
              <section aria-label="Not yet possible">
                <Caption>Not yet possible</Caption>
                {later.map((s) => (
                  <Plain key={s.key} server={s} line={s.reason ?? "Zwiim can't import this one yet"} />
                ))}
              </section>
            )}
          </>
        )}
      </div>
      <footer className="border-border flex h-14 shrink-0 items-center gap-2 border-t px-6">
        <span className="text-muted-foreground text-xs">Allowed in {rootName} when imported</span>
        {done ? (
          <Button size="sm" className="ml-auto" onClick={() => void onDone(imported)}>
            Done
          </Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={onCancel}>
              Cancel
            </Button>
            <Button size="sm" disabled={!online || busy || chosen.length === 0} onClick={() => void run()}>
              {busy && <Loader2 className="animate-spin" />}
              {chosen.length > 0 ? `Import ${chosen.length}` : "Import"}
            </Button>
          </>
        )}
      </footer>
    </>
  );
}

/** What importing a server came to, in a line. */
function result(outcome: Outcome): { text: string; bad: boolean }[] {
  if (outcome.error) return [{ text: `Couldn't import: ${outcome.error.message}`, bad: true }];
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

/** One server that can be imported: a checkbox, and when ticked the choice to remove it from its agents. */
function ImportRow({
  server,
  checked,
  remove,
  outcome,
  locked,
  onCheck,
  onRemove,
}: {
  server: ImportCandidate;
  checked: boolean;
  remove: boolean;
  outcome: Outcome | null;
  locked: boolean;
  onCheck(): void;
  onRemove(): void;
}) {
  const agents = joined(server.agents);
  return (
    <div data-testid={`import-${server.key}`} className="rounded-control hover:bg-muted px-2 py-2">
      <label className="flex items-center gap-3">
        <input type="checkbox" aria-label={`Import ${server.name}`} checked={checked} disabled={locked} onChange={onCheck} />
        <Logo name={server.name} />
        <span className="min-w-0 flex-1">
          <span className="text-ui block truncate font-medium">{server.name}</span>
          <span className="text-faint block truncate text-xs">
            {server.url ? hostOf(server.url) : server.name} · from {agents}
            {server.credential === "key" && " · has a key"}
          </span>
        </span>
      </label>
      {checked && !outcome && (
        <div className="space-y-0.5 pt-1 pl-13">
          <label className="text-ui flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={`Also remove ${server.name} from ${agents}'s settings`}
              checked={remove}
              disabled={locked}
              onChange={onRemove}
            />
            Also remove it from {agents}'s settings
          </label>
          <p className="text-faint pl-6 text-xs">Without this, {agents} will see the server twice.</p>
        </div>
      )}
      {outcome && (
        <div className="space-y-0.5 pt-1 pl-13" role="status">
          {result(outcome).map((line) => (
            <p key={line.text} className={line.bad ? "text-destructive text-xs" : "text-done text-xs"}>
              {line.text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** A server that can't be imported, with why. */
function Plain({ server, line }: { server: ImportCandidate; line: string }) {
  return (
    <div data-testid={`import-${server.key}`} className="flex items-center gap-3 px-2 py-2 opacity-70">
      <Logo name={server.name} />
      <span className="min-w-0 flex-1">
        <span className="text-ui block truncate font-medium">{server.name}</span>
        <span className="text-faint block truncate text-xs">
          {server.url ? hostOf(server.url) : "Runs a program"} · from {joined(server.agents)}
        </span>
        <span className="text-muted-foreground block text-xs">{line}</span>
      </span>
    </div>
  );
}
