import { useState } from "react";
import { Info } from "lucide-react";
import type { Connector, ConnectorGrant, ConnectorTool, LocalConnector } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { packageLine, scopeOf, waitsForSignIn, type Scope } from "@/lib/connectors";
import { useController, useOnline } from "@/lib/host-context";
import type { Runner } from "./ConnectorDetail";
import { Attention, hostOf, Row, Section } from "./parts";
import { BlockedHosts } from "./BlockedHosts";
import { Folders } from "./Folders";
import { InstallStep, RuntimeStep, runtimeWaits, useRuntimes } from "./RuntimeCard";
import { SignIn } from "./SignIn";

/** Where a connector is allowed, whether it is on, its key and the addresses it reaches. */
export function Overview({
  connector,
  grants,
  grant,
  root,
  rootName,
  tools,
  runner,
  onConnector,
  onGrants,
  onTools,
}: {
  connector: Connector;
  grants: ConnectorGrant[];
  grant: ConnectorGrant | null;
  root: string;
  rootName: string;
  tools: ConnectorTool[] | null;
  runner: Runner;
  onConnector(c: Connector): void;
  onGrants(grants: ConnectorGrant[]): void;
  onTools(tools: ConnectorTool[]): void;
}) {
  const controller = useController();
  const online = useOnline();
  const id = connector.connector_id;
  const { run } = runner;
  const scope = scopeOf(grant);
  const signIn = waitsForSignIn(connector);
  const refused = connector.status === "needs_reauth" && !signIn;
  const [replacing, setReplacing] = useState(false);
  const [key, setKey] = useState("");

  const turn = (enabled: boolean) =>
    run("enabled", async () => {
      onConnector((await controller.setConnectorEnabled(id, enabled)).connector);
    });

  /** Moving keeps each tool's row; one given for an earlier version asks. */
  const moveTo = (next: Scope) =>
    run("scope", async () => {
      if (next === scope) return;
      if (next === "nowhere") {
        if (grant) await controller.removeConnectorGrant(grant.grant_id);
        onGrants(grants.filter((g) => g.grant_id !== grant?.grant_id));
        return;
      }
      let made = (
        await controller.setConnectorGrant({
          connector_id: id,
          ...(next === "workspace" ? { workspace_id: root } : {}),
          default_policy: grant?.default_policy ?? "ask",
          new_tools: grant?.new_tools ?? "ask",
        })
      ).grant;
      const listed = new Set(tools?.map((t) => t.name));
      for (const row of grant?.tools ?? []) {
        if (!listed.has(row.name)) continue;
        const policy = row.changed ? "ask" : row.policy;
        made = (await controller.setConnectorToolPolicy(made.grant_id, row.name, policy)).grant;
      }
      if (grant) await controller.removeConnectorGrant(grant.grant_id);
      onGrants([...grants.filter((g) => g.grant_id !== grant?.grant_id && g.grant_id !== made.grant_id), made]);
    });

  const local = connector.local ?? null;
  /** Starts a local connector again: after its install failed, or once the Node or uv it waited for arrived. */
  const start = () =>
    run("check", async () => {
      onConnector((await controller.validateConnector(id)).connector);
    });

  const saveKey = () =>
    run("key", async () => {
      const r = await controller.setConnectorSecret(id, key);
      setKey("");
      setReplacing(false);
      onConnector(r.connector);
      // A refused key or a failed connection already has its own line above.
      const explained = r.connector.status === "needs_reauth" || r.connector.status === "error";
      if (r.validation_error && !explained) runner.setError(r.validation_error.message);
      onTools((await controller.connectorTools(id)).tools);
    });

  const keyField = (
    <span className="flex items-center gap-2">
      <input
        type="password"
        aria-label="New key"
        placeholder="Paste a new key"
        autoFocus={replacing}
        className="bg-background ring-input focus:ring-brand text-ui rounded-control h-8 w-52 px-2 font-mono ring-1 outline-none ring-inset"
        value={key}
        onChange={(e) => setKey(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && online && key.trim()) void saveKey();
          if (e.key === "Escape" && replacing) {
            e.stopPropagation();
            setReplacing(false);
          }
        }}
      />
      <Button size="sm" variant="outline" disabled={!online || !key.trim()} onClick={saveKey}>
        Save
      </Button>
    </span>
  );

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 pt-4 pb-6">
      {connector.status === "error" && connector.error && !(local && localBlocked(local)) && (
        <p className="text-destructive text-xs" role="alert">
          {connector.error}
        </p>
      )}
      {signIn && <SignIn connector={connector} />}
      {local && <LocalAttention connector={connector} local={local} busy={runner.busy === "check"} onStart={() => void start()} onConnector={onConnector} />}
      {refused && (
        <div className="bg-warn/10 ring-warn/30 rounded-card space-y-2 p-3 ring-1 ring-inset" role="status">
          <p className="text-ui">
            <span className="font-semibold">{connector.name} refused the key.</span>{" "}
            <span className="text-muted-foreground">Paste a new one below. Agents never see it.</span>
          </p>
          {keyField}
        </div>
      )}
      <Section title="Access">
        <Row
          title="Enabled"
          detail={
            connector.enabled
              ? `Agents allowed below can use ${connector.name}`
              : "Agents get none of its tools. Its key and settings are kept"
          }
        >
          <Switch checked={connector.enabled} label="Enabled" disabled={!online} onChange={(on) => void turn(on)} />
        </Row>
        <Row title="Allowed in" detail={`Agents in these workspaces can use ${connector.name}`}>
          <SegmentedControl<Scope>
            label="Allowed in"
            value={scope}
            onChange={(v) => void moveTo(v)}
            options={(
              [
                ["nowhere", "Nowhere"],
                ["workspace", rootName],
                ["all", "All workspaces"],
              ] as const
            ).map(([value, label]) => ({ value, label, disabled: !online, reason: "Offline" }))}
          />
        </Row>
      </Section>
      {local ? (
        <>
          {!local.folders.some((f) => f.path === null) && (
            <Folders key={JSON.stringify(local.folders)} connector={connector} onConnector={onConnector} />
          )}
          <BlockedHosts connector={connector} onConnector={onConnector} />
          <Section title="Package">
            <Row title="Runs" detail="In Zwiim's sandbox, on the Host's computer">
              <span className="text-muted-foreground max-w-72 truncate font-mono text-xs" title={packageLine(local.package)}>
                {packageLine(local.package)}
              </span>
            </Row>
            {local.bin && (
              <Row title="Command" detail="The program it starts from the package">
                <span className="text-muted-foreground max-w-72 truncate font-mono text-xs">{local.bin}</span>
              </Row>
            )}
          </Section>
        </>
      ) : (
        <Section title="Connection">
          {connector.auth === "oauth" && connector.issuer && (
            <Row title="Sign-in" detail="Its tokens are in the Host's system keychain; agents never see them">
              <span className="text-muted-foreground max-w-72 truncate font-mono text-xs">{hostOf(connector.issuer)}</span>
            </Row>
          )}
          {connector.credentials !== null && !refused && (
            <Row
              title="Key"
              detail={
                connector.credentials === "file"
                  ? "Stored unencrypted on the Host's disk; agents never see it"
                  : "In the Host's system keychain; agents never see it"
              }
            >
              {replacing ? (
                keyField
              ) : (
                <span className="flex items-center gap-2">
                  <span className="text-muted-foreground font-mono text-xs" aria-label="Key saved">
                    ••••••••
                  </span>
                  <Button size="sm" variant="outline" disabled={!online} onClick={() => setReplacing(true)}>
                    Replace
                  </Button>
                </span>
              )}
            </Row>
          )}
          {connector.endpoints.length > 0 && (
            <Row title="Sends requests to" detail="Only these addresses. Nothing else is reachable">
              <ul className="flex max-w-72 min-w-0 flex-wrap justify-end gap-1" aria-label="Reaches">
                {connector.endpoints.map((e) => (
                  <li key={e.origin} className="bg-accent rounded-chip truncate px-2 py-0.5 font-mono text-xs">
                    {e.origin}
                    {e.credentials && connector.credentials !== null && (
                      <span className="text-faint ml-1.5 font-sans">gets the key</span>
                    )}
                  </li>
                ))}
              </ul>
            </Row>
          )}
          <Row title="Address" detail="The MCP server agents reach through the Host">
            <span className="text-muted-foreground max-w-72 truncate font-mono text-xs">{connector.url}</span>
          </Row>
        </Section>
      )}
      <p className="text-muted-foreground flex items-start gap-1.5 px-1 text-xs">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        Open chats get changes here at once. A connector added, turned on or allowed after a chat started reaches only new
        chats.
      </p>
    </div>
  );
}

/** Whether something keeps a local connector from starting: its install, its Node or uv, or a folder to approve. */
const localBlocked = (local: LocalConnector) =>
  local.install === "installing" ||
  local.install === "failed" ||
  local.runtime_needed !== null ||
  local.folders.some((f) => f.path === null);

/**
 * What keeps a local connector from starting, on one card, most pressing
 * first: its install, then the Node or uv it runs on, then the folders to
 * approve. Only the first step's button is the primary one. Nothing once it
 * can start.
 */
function LocalAttention({
  connector,
  local,
  busy,
  onStart,
  onConnector,
}: {
  connector: Connector;
  local: LocalConnector;
  busy: boolean;
  /** Starts it again: after its install failed, or once the Node or uv it waited for arrived. */
  onStart(): void;
  onConnector(c: Connector): void;
}) {
  const online = useOnline();
  const needed = local.runtime_needed;
  const { status, set } = useRuntimes((r) => r === needed?.runtime && connector.status !== "active" && onStart());
  const install = local.install === "installing" || local.install === "failed";
  const runtime = needed !== null && runtimeWaits(status, needed.runtime, needed.need);
  const folders = local.folders.some((f) => f.path === null);
  if (!install && !runtime && !folders) return null;
  // The first step that asks something of the person carries the primary button.
  const downloading = needed !== null && status?.[needed.runtime].state === "installing";
  const first = local.install === "failed" ? "install" : runtime && !downloading ? "runtime" : folders ? "folders" : null;
  return (
    <Attention label="Needs attention" tone={local.install === "failed" ? "bad" : "warn"}>
      {install && (
        <InstallStep local={local} busy={busy} online={online} primary={first === "install"} onTryAgain={onStart} />
      )}
      {runtime && (
        <RuntimeStep
          runtime={needed.runtime}
          need={needed.need}
          found={needed.found}
          status={status}
          set={set}
          primary={first === "runtime"}
        />
      )}
      {folders && (
        <Folders
          key={JSON.stringify(local.folders)}
          connector={connector}
          primary={first === "folders"}
          onConnector={onConnector}
        />
      )}
    </Attention>
  );
}
