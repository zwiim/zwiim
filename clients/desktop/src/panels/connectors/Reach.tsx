import { useState } from "react";
import { Bot, Folder, Globe, KeyRound } from "lucide-react";
import { supportsFreeSessions, type Connector, type ConnectorGrant, type ConnectorTool } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { CONNECTORS_CHATS_RULE, CONNECTORS_EVERY_WORKSPACE_AND_CHATS } from "@/constants";
import { grantPlace, packageLine, scopeOf, waitsForSignIn, type Root, type Scope } from "@/lib/connectors";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import type { Runner } from "./ConnectorDetail";
import { FoldersLane } from "./Folders";
import { ErrorLine, hostOf, INPUT } from "./parts";

const ICONS = { folders: Folder, sites: Globe, keys: KeyRound, agents: Bot } as const;

/**
 * One lane of Reach: an icon on the rail that joins everything the connector
 * can touch, the lane's name and a short summary, then its items.
 */
export function Lane({
  kind,
  title,
  summary,
  children,
}: {
  kind: keyof typeof ICONS;
  title: string;
  summary?: React.ReactNode;
  children: React.ReactNode;
}) {
  const Icon = ICONS[kind];
  return (
    <section aria-label={title} className="group/lane relative flex gap-4" data-testid={`lane-${kind}`}>
      <div className="flex w-8 shrink-0 flex-col items-center">
        <span className="bg-popover text-muted-foreground ring-border z-10 grid size-8 place-items-center rounded-full ring-1 ring-inset">
          <Icon className="size-4" aria-hidden />
        </span>
        <span className="bg-border w-px flex-1 group-last/lane:hidden" aria-hidden />
      </div>
      <div className="min-w-0 flex-1 pb-6 group-last/lane:pb-0">
        <div className="flex min-h-8 items-baseline gap-2 pt-1.5">
          <h4 className="text-sm font-semibold">{title}</h4>
          {summary && <span className="text-muted-foreground truncate text-xs">{summary}</span>}
        </div>
        <div className="divide-border divide-y">{children}</div>
      </div>
    </section>
  );
}

/** One thing a lane holds: what it is, a line on it, a note at the end and its one action. */
export function Item({
  title,
  detail,
  aside,
  testId,
  children,
}: {
  title: React.ReactNode;
  detail?: React.ReactNode;
  aside?: React.ReactNode;
  testId?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 py-1.5" data-testid={testId}>
      <div className="min-w-0 flex-1">
        <div className="text-ui truncate">{title}</div>
        {detail && <div className="text-muted-foreground truncate text-xs">{detail}</div>}
      </div>
      {aside && <span className="text-muted-foreground shrink-0 text-xs">{aside}</span>}
      {children}
    </div>
  );
}

/**
 * Reach: everything a connector can touch, on one rail. Folders and sites for
 * a local one (the sandbox allows nothing else), the service's addresses for a
 * remote one, its keys by name (never their values), and the agents that may
 * use it. Each item has one action.
 */
export function Reach({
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
  root: Root;
  rootName: string | null;
  tools: ConnectorTool[] | null;
  runner: Runner;
  onConnector(c: Connector): void;
  onGrants(grants: ConnectorGrant[]): void;
  onTools(tools: ConnectorTool[]): void;
}) {
  const controller = useController();
  const online = useOnline();
  const freeSessions = useHost((s) => supportsFreeSessions(s.connection.compat));
  const id = connector.connector_id;
  const { run } = runner;
  const scope = scopeOf(grant);
  const local = connector.local ?? null;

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
          ...(next === "workspace" ? grantPlace(root) : {}),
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

  const chat = root === null;
  const where =
    scope === "all"
      ? "Every workspace"
      : scope === "workspace"
        ? `Only ${rootName}`
        : chat
          ? "Not in chats"
          : "No workspace yet";
  // A chat has no workspace of its own to be limited to: it is on for every workspace or not at all.
  const choices: [Scope, string][] = chat
    ? [
        ["nowhere", "Nowhere"],
        ["all", CONNECTORS_EVERY_WORKSPACE_AND_CHATS],
      ]
    : [
        ["nowhere", "Nowhere"],
        ["workspace", rootName ?? ""],
        ["all", "All workspaces"],
      ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-5 pb-6">
      <div>
        {local && (
          <FoldersLane
            key={JSON.stringify(local.folders)}
            connector={connector}
            primary={local.runtime_needed === null && local.install !== "failed"}
            onConnector={onConnector}
          />
        )}
        {local ? <SitesLane connector={connector} onConnector={onConnector} /> : <ServiceLane connector={connector} />}
        {(connector.app_sites?.length ?? 0) > 0 && <AppSitesLane sites={connector.app_sites!} />}
        <KeysLane connector={connector} runner={runner} onConnector={onConnector} onTools={onTools} />
        <Lane kind="agents" title="Agents" summary={where}>
          <Item title="Allowed in" detail={chat || freeSessions ? CONNECTORS_CHATS_RULE : undefined}>
            <SegmentedControl<Scope>
              label="Allowed in"
              value={scope}
              onChange={(v) => void moveTo(v)}
              options={choices.map(([value, label]) => ({
                value,
                label,
                disabled: !online,
                reason: "Offline",
                long: value === "workspace",
              }))}
            />
          </Item>
          <Item
            title="Turned on"
            detail={connector.enabled ? "Agents allowed above get its tools" : "Its keys and settings are kept"}
          >
            <Switch checked={connector.enabled} label="Turned on" disabled={!online} onChange={(on) => void turn(on)} />
          </Item>
        </Lane>
      </div>
      <div className="text-muted-foreground mt-6 space-y-1 pl-12 text-xs">
        {local && (
          <p>
            Runs <span className="font-mono">{packageLine(local.package)}</span>
            {local.bin && (
              <>
                {" "}
                as <span className="font-mono">{local.bin}</span>
              </>
            )}{" "}
            in Zwiim's sandbox on the Host's computer.
          </p>
        )}
        <p>Open chats get changes here at once. A connector added, turned on or allowed after a chat started reaches only new chats.</p>
      </div>
    </div>
  );
}

/**
 * Where a local connector's server may connect. It starts with nowhere: the
 * sites allowed are listed with Remove, and the ones it tried and was refused
 * are folded under one line with Review, each then with Allow.
 */
function SitesLane({ connector, onConnector }: { connector: Connector; onConnector(c: Connector): void }) {
  const controller = useController();
  const online = useOnline();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const local = connector.local!;
  const id = connector.connector_id;

  async function change(origin: string, allow: boolean) {
    setBusy(origin);
    setError(null);
    try {
      const r = await (allow ? controller.allowConnectorEndpoint(id, origin) : controller.removeConnectorEndpoint(id, origin));
      onConnector(r.connector);
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(null);
  }

  const blocked = local.blocked_hosts;
  const allowed = local.allowed_hosts;
  const tried = blocked.length === 1 ? "1 site tried and was blocked" : `${blocked.length} sites tried and were blocked`;
  return (
    <Lane
      kind="sites"
      title="Sites"
      summary={allowed.length ? `Only ${allowed.length === 1 ? "this one" : `these ${allowed.length}`}. Changes apply when it next starts` : "None allowed"}
    >
      {allowed.map((origin) => (
        <Item key={origin} testId={`allowed-${origin}`} title={<span className="font-mono">{hostOf(origin)}</span>}>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Remove ${hostOf(origin)}`}
            disabled={!online || busy !== null}
            onClick={() => void change(origin, false)}
          >
            Remove
          </Button>
        </Item>
      ))}
      {allowed.length === 0 && blocked.length === 0 && (
        <Item title={<span className="text-muted-foreground">It can't reach any site yet. One it tries shows up here to allow.</span>} />
      )}
      {blocked.length > 0 && (
        <Item title={tried} detail={reviewing ? undefined : "Allow one only if you expect it to go there"}>
          <Button size="sm" variant="outline" aria-expanded={reviewing} onClick={() => setReviewing((r) => !r)}>
            {reviewing ? "Hide" : "Review"}
          </Button>
        </Item>
      )}
      {reviewing &&
        blocked.map((b) => (
          <Item
            key={b.origin}
            testId={`blocked-${b.origin}`}
            title={<span className="font-mono">{hostOf(b.origin)}</span>}
            detail={`Blocked, tried ${b.count === 1 ? "once" : `${b.count} times`}`}
          >
            <Button
              size="sm"
              variant="outline"
              aria-label={`Allow ${hostOf(b.origin)}`}
              disabled={!online || busy !== null}
              onClick={() => void change(b.origin, true)}
            >
              Allow
            </Button>
          </Item>
        ))}
      <ErrorLine>{error}</ErrorLine>
    </Lane>
  );
}

/** A remote connector's service: the addresses it sends requests to, and which of them get its key. */
function ServiceLane({ connector }: { connector: Connector }) {
  const keyed = connector.credentials !== null;
  return (
    <Lane kind="sites" title="Sites" summary="Only these, for its server">
      {connector.endpoints.map((e) => (
        <Item
          key={e.origin}
          title={<span className="font-mono">{hostOf(e.origin)}</span>}
          aside={e.credentials && keyed ? "Gets the key" : undefined}
        />
      ))}
      <Item title={<span className="font-mono">{connector.url}</span>} detail="Its MCP server, reached through the Host" />
    </Lane>
  );
}

/** The sites a connector's apps load from, as its server declared them: nothing to allow. */
function AppSitesLane({ sites }: { sites: readonly string[] }) {
  return (
    <Lane kind="sites" title="App sites" summary="Its apps load from these, as its server declares">
      {/* One row a host, its https and wss the same site to a person. */}
      {[...new Set(sites.map(hostOf))].map((host) => (
        <Item key={host} title={<span className="font-mono">{host}</span>} />
      ))}
    </Lane>
  );
}

/**
 * A connector's keys by name, never their values, each with Replace key; a
 * sign-in says where it signed in. A local connector's keys are its
 * environment variables, replaced one at a time.
 */
function KeysLane({
  connector,
  runner,
  onConnector,
  onTools,
}: {
  connector: Connector;
  runner: Runner;
  onConnector(c: Connector): void;
  onTools(tools: ConnectorTool[]): void;
}) {
  const local = connector.local ?? null;
  const refused = connector.status === "needs_reauth" && !waitsForSignIn(connector);
  // A Host from before key names were listed has one unnamed key at most.
  const names: (string | null)[] = local?.keys ?? (connector.credentials !== null ? [null] : []);
  const oauth = connector.auth === "oauth";
  if (names.length === 0 && !oauth) return null;
  const stored = connector.credentials === "file" ? "Stored unencrypted on the Host's disk" : "In the Host's keychain";
  return (
    <Lane kind="keys" title="Keys" summary="Agents never see them">
      {oauth && (
        <Item
          title="Browser sign-in"
          detail={
            connector.issuer
              ? `Signed in at ${hostOf(connector.issuer)}. Its tokens are in the Host's keychain`
              : "Not signed in yet"
          }
        />
      )}
      {names.map((name) => (
        <KeyItem
          key={name ?? ""}
          connector={connector}
          field={local?.keys ? name : null}
          title={name ? <span className="font-mono">{name}</span> : "API key"}
          detail={refused && !local ? "Refused by the service. Paste a new one above" : stored}
          hidden={refused && !local}
          runner={runner}
          onConnector={onConnector}
          onTools={onTools}
        />
      ))}
    </Lane>
  );
}

function KeyItem({
  connector,
  field,
  title,
  detail,
  hidden,
  runner,
  onConnector,
  onTools,
}: {
  connector: Connector;
  /** The key's name, sent so only it is replaced; null for a connector's one key. */
  field: string | null;
  title: React.ReactNode;
  detail: string;
  /** No Replace here: the banner above already asks for the key. */
  hidden: boolean;
  runner: Runner;
  onConnector(c: Connector): void;
  onTools(tools: ConnectorTool[]): void;
}) {
  const online = useOnline();
  const [replacing, setReplacing] = useState(false);
  return (
    <div data-testid={`key-${field ?? "key"}`}>
      <Item title={title} detail={detail} aside={!replacing && <span aria-label="Key saved">••••••••</span>}>
        {!hidden && !replacing && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={field ? `Replace key ${field}` : "Replace key"}
            disabled={!online}
            onClick={() => setReplacing(true)}
          >
            Replace key
          </Button>
        )}
      </Item>
      {replacing && (
        <div className="pb-2">
          <KeyField
            connector={connector}
            field={field}
            runner={runner}
            onConnector={onConnector}
            onTools={onTools}
            onDone={() => setReplacing(false)}
          />
        </div>
      )}
    </div>
  );
}

/** A field for a new key and Save: it replaces the key on the Host and connects again. */
export function KeyField({
  connector,
  field = null,
  runner,
  onConnector,
  onTools,
  onDone,
  autoFocus = true,
}: {
  connector: Connector;
  field?: string | null;
  runner: Runner;
  onConnector(c: Connector): void;
  onTools(tools: ConnectorTool[]): void;
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const controller = useController();
  const online = useOnline();
  const [key, setKey] = useState("");
  const id = connector.connector_id;
  const save = () =>
    runner.run("key", async () => {
      const r = await controller.setConnectorSecret(id, key, field ?? undefined);
      setKey("");
      onDone?.();
      onConnector(r.connector);
      // A refused key or a failed connection already has its own line above.
      const explained = r.connector.status === "needs_reauth" || r.connector.status === "error";
      if (r.validation_error && !explained) runner.setError(r.validation_error.message);
      onTools((await controller.connectorTools(id)).tools);
    });
  return (
    <span className="flex items-center gap-2">
      <input
        type="password"
        aria-label={field ? `New value for ${field}` : "New key"}
        placeholder="Paste the new key"
        autoFocus={autoFocus}
        className={cn(INPUT, "font-mono")}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && online && key.trim()) void save();
          if (e.key === "Escape" && onDone) {
            e.stopPropagation();
            onDone();
          }
        }}
      />
      <Button size="sm" variant="secondary" disabled={!online || !key.trim()} onClick={() => void save()}>
        Save
      </Button>
      {onDone && (
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      )}
    </span>
  );
}
