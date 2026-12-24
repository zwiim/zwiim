import { useEffect, useId, useRef, useState } from "react";
import { Loader2, MoreHorizontal, RotateCw, X } from "lucide-react";
import type { Connector, ConnectorGrant, ConnectorTool, LocalConnector } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { RUNTIME_NAME, scopeOf, shownGrant, statusLine, waitsForSignIn, type Root, type Scope } from "@/lib/connectors";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { ConnectorActivity } from "./Activity";
import { display, Logo, TONE_DOT } from "./parts";
import { KeyField, Reach } from "./Reach";
import { RuntimeAction, runtimeWaits, useRuntimes } from "./RuntimeCard";
import { SignIn } from "./SignIn";
import { Tools } from "./Tools";

export type DetailTab = "reach" | "tools" | "activity";

/** Runs one change at a time and says why it failed; shared by the tabs. */
export interface Runner {
  busy: string | null;
  run(what: string, fn: () => Promise<void>): Promise<void>;
  setError(msg: string | null): void;
}

/**
 * A connector: its name and its state as one sentence (Check again, ⋯, close),
 * then the one thing to do when something stops it, then Reach, Tools and
 * Activity.
 */
export function ConnectorDetail({
  connector,
  grants,
  root,
  rootName,
  onConnector,
  onGrants,
  onRemoved,
  onClose,
}: {
  connector: Connector;
  grants: ConnectorGrant[];
  root: Root;
  rootName: string | null;
  onConnector(c: Connector): void;
  onGrants(grants: ConnectorGrant[]): void;
  onRemoved(): Promise<void>;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const id = connector.connector_id;
  const tabsId = useId();
  const [tab, setShownTab] = useState<DetailTab>("reach");
  // A tab mounts when first shown and then stays, so its search, open groups and calls survive a switch.
  const [visited, setVisited] = useState<ReadonlySet<DetailTab>>(() => new Set(["reach"]));
  const setTab = (t: DetailTab) => {
    setShownTab(t);
    setVisited((v) => (v.has(t) ? v : new Set([...v, t])));
  };
  const [tools, setTools] = useState<ConnectorTool[] | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Record<DetailTab, HTMLButtonElement | null>>({ reach: null, tools: null, activity: null });
  const grant = shownGrant(grants, root);

  useEffect(() => {
    let live = true;
    controller.connectorTools(id).then(
      (r) => live && setTools(r.tools),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
    // Signing in turns a connector active: its tools are read again.
  }, [controller, id, connector.status]);

  async function run(what: string, fn: () => Promise<void>) {
    if (busy !== null) return;
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  const runner: Runner = { busy, run, setError };

  const checkAgain = () =>
    run("check", async () => {
      const r = await controller.validateConnector(id);
      onConnector(r.connector);
      setAdded(r.changes.added);
      setTools((await controller.connectorTools(id)).tools);
    });

  /** Starts it again: after its install failed, or once what it waited for arrived. */
  const start = () =>
    run("check", async () => {
      onConnector((await controller.validateConnector(id)).connector);
    });

  const turnOn = () =>
    run("enabled", async () => {
      onConnector((await controller.setConnectorEnabled(id, true)).connector);
    });

  const disconnect = () =>
    run("disconnect", async () => {
      await controller.revokeConnector(id);
      await onRemoved();
    });

  const status = statusLine(connector);
  const TABS: { id: DetailTab; label: string; count?: number }[] = [
    { id: "reach", label: "Reach" },
    { id: "tools", label: "Tools", count: connector.tool_count },
    { id: "activity", label: "Activity" },
  ];
  const go = (t: DetailTab) => {
    setTab(t);
    tabRefs.current[t]?.focus();
  };

  return (
    <>
      <header className="flex shrink-0 items-start gap-3 pt-5 pr-3 pb-4 pl-6">
        <Logo name={connector.name} large />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-lg leading-tight font-semibold">{display(connector)}</h3>
          <p className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-ui" data-testid="connector-state">
            <span className={cn("size-2 shrink-0 rounded-full", TONE_DOT[status.tone])} aria-hidden />
            <span className="truncate">{sentence(connector, scopeOf(grant), rootName)}</span>
          </p>
        </div>
        <Tooltip content="Check again">
          <Button size="icon-sm" variant="ghost" aria-label="Check again" disabled={!online} onClick={checkAgain}>
            {busy === "check" ? <Loader2 className="animate-spin" /> : <RotateCw />}
          </Button>
        </Tooltip>
        <div className="relative">
          <Tooltip content="More">
            <Button
              ref={more}
              size="icon-sm"
              variant="ghost"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
            >
              <MoreHorizontal />
            </Button>
          </Tooltip>
          <Menu open={menu} anchor={more} side="bottom" align="end" label={display(connector)} onClose={() => setMenu(false)}>
            <MenuItem onSelect={() => setTab("activity")}>Activity</MenuItem>
            <MenuItem disabled={!online} onSelect={() => void (connector.enabled ? run("enabled", async () => onConnector((await controller.setConnectorEnabled(id, false)).connector)) : turnOn())}>
              {connector.enabled ? "Turn off" : "Turn on"}
            </MenuItem>
            <MenuItem disabled={!online} onSelect={() => void checkAgain()}>
              Check again
            </MenuItem>
            <div className="bg-border my-1 h-px" role="separator" />
            <MenuItem className="text-destructive" disabled={!online} onSelect={() => setConfirming(true)}>
              Disconnect…
            </MenuItem>
          </Menu>
        </div>
        <Tooltip content="Close">
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </Tooltip>
      </header>
      {confirming && (
        <div className="bg-destructive/5 border-border flex shrink-0 items-center gap-2 border-y px-6 py-2" role="alertdialog" aria-label={`Disconnect ${connector.name}?`}>
          <span className="text-ui flex-1">Disconnect {connector.name}? Agents lose it and its key is deleted.</span>
          <Button size="xs" variant="destructive" disabled={!online || busy !== null} onClick={disconnect}>
            {busy === "disconnect" && <Loader2 className="animate-spin" />}
            Disconnect
          </Button>
          <Button
            size="xs"
            variant="ghost"
            autoFocus
            onClick={() => {
              setConfirming(false);
              more.current?.focus();
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      <Blocker
        connector={connector}
        busy={busy}
        runner={runner}
        onStart={() => void start()}
        onTurnOn={() => void turnOn()}
        onConnector={onConnector}
        onTools={setTools}
      />
      <div className="border-border flex shrink-0 gap-5 border-b px-6" role="tablist" aria-label={`${connector.name} views`}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(n) => void (tabRefs.current[t.id] = n)}
            type="button"
            role="tab"
            id={`${tabsId}-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`${tabsId}-${t.id}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            className={cn(
              "text-ui relative -mb-px flex h-9 items-center gap-1.5 border-b-2 transition-colors duration-120 outline-none focus-visible:underline",
              tab === t.id ? "border-foreground text-foreground font-medium" : "text-muted-foreground hover:text-foreground border-transparent",
            )}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => {
              const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
              if (!by) return;
              e.preventDefault();
              go(TABS[(i + by + TABS.length) % TABS.length]!.id);
            }}
          >
            {t.label}
            {t.count !== undefined && (
              <span className="bg-muted text-muted-foreground rounded-chip px-1 text-2xs tabular-nums">{t.count}</span>
            )}
          </button>
        ))}
      </div>
      {error && (
        <p className="text-destructive px-6 pt-3 text-xs" role="alert">
          {error}
        </p>
      )}
      {(["reach", "tools", "activity"] as const).map(
        (t) =>
          visited.has(t) && (
            <div
              key={t}
              role="tabpanel"
              id={`${tabsId}-${t}-panel`}
              aria-labelledby={`${tabsId}-${t}`}
              hidden={tab !== t}
              className="min-h-0 flex-1 flex-col data-[shown=true]:flex"
              data-shown={tab === t}
            >
              {t === "reach" && (
                <Reach
                  connector={connector}
                  grants={grants}
                  grant={grant}
                  root={root}
                  rootName={rootName}
                  tools={tools}
                  runner={runner}
                  onConnector={onConnector}
                  onGrants={onGrants}
                  onTools={setTools}
                />
              )}
              {t === "tools" && (
                <Tools
                  connector={connector}
                  grants={grants}
                  grant={grant}
                  tools={tools}
                  added={added}
                  failed={error !== null}
                  runner={runner}
                  onConnector={onConnector}
                  onGrants={onGrants}
                  onTools={setTools}
                />
              )}
              {t === "activity" && <ConnectorActivity connector={connector} />}
            </div>
          ),
      )}
    </>
  );
}

/** Its state as one plain sentence, for the header. */
function sentence(c: Connector, scope: Scope, rootName: string | null): string {
  const local = c.local ?? null;
  if (c.status !== "active" && local) {
    if (local.install === "installing") return `Installing ${local.package.name}. It starts once that's done.`;
    if (local.runtime_needed) return `Waiting for ${RUNTIME_NAME[local.runtime_needed.runtime]}.`;
    if (local.folders.some((f) => f.path === null)) {
      return local.folders.length === 1 ? "Waiting for you to choose its folder." : "Waiting for you to choose its folders.";
    }
    if (local.install === "failed") return `Couldn't install ${local.package.name}.`;
  }
  switch (c.status) {
    case "active":
      if (!c.enabled) return "Turned off. Agents get none of its tools.";
      if (rootName === null) {
        return scope === "all" ? "Ready for agents in chats and every workspace." : "Ready, but chats can't use it yet.";
      }
      return scope === "all"
        ? "Ready for agents in every workspace."
        : scope === "workspace"
          ? `Ready for agents in ${rootName}.`
          : "Ready, but no workspace may use it yet.";
    case "needs_reauth":
      return waitsForSignIn(c) ? "Waiting for you to sign in." : `${c.name} refused its key.`;
    case "error":
      return "Can't connect.";
    case "validating":
      return "Checking the connection…";
    case "revoking":
    case "revoked":
      return "Disconnecting…";
  }
}

/** Whether something keeps a local connector from starting: its install, its Node or uv, or a folder to approve. */
const localBlocked = (local: LocalConnector) =>
  local.install === "installing" ||
  local.install === "failed" ||
  local.runtime_needed !== null ||
  local.folders.some((f) => f.path === null);

/**
 * The one thing to do when something stops the connector, under its header:
 * the most pressing only (its install, then its Node or uv, its sign-in, its
 * key, a failed connection, being turned off). A folder to approve is asked
 * for in Reach, where the folders are. Nothing when it works.
 */
function Blocker({
  connector,
  busy,
  runner,
  onStart,
  onTurnOn,
  onConnector,
  onTools,
}: {
  connector: Connector;
  busy: string | null;
  runner: Runner;
  onStart(): void;
  onTurnOn(): void;
  onConnector(c: Connector): void;
  onTools(tools: ConnectorTool[]): void;
}) {
  const online = useOnline();
  const local = connector.local ?? null;
  const needed = local?.runtime_needed ?? null;
  const signIn = waitsForSignIn(connector);
  const refused = connector.status === "needs_reauth" && !signIn;

  let tone: "need" | "bad" = "need";
  let body: React.ReactNode = null;
  let action: React.ReactNode = null;
  if (local?.install === "failed") {
    tone = "bad";
    body = `${local.install_error ?? "The install didn't finish."} What it already downloaded is kept.`;
    action = (
      <Button size="sm" disabled={!online || busy !== null} onClick={onStart}>
        {busy === "check" && <Loader2 className="animate-spin" />}
        Try again
      </Button>
    );
  } else if (local?.install === "installing") {
    body = (
      <span className="flex items-center gap-2">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Installing {local.package.name} {local.package.version}…
      </span>
    );
  } else if (needed) {
    return <RuntimeBlocker connector={connector} needed={needed} onStart={onStart} />;
  } else if (signIn) {
    body = <SignIn connector={connector} />;
  } else if (refused) {
    body = (
      <div className="space-y-2">
        <p className="text-ui">Paste a new key to connect again. Agents never see it.</p>
        <KeyField connector={connector} runner={runner} onConnector={onConnector} onTools={onTools} autoFocus={false} />
      </div>
    );
  } else if (connector.status === "error" && connector.error && !(local && localBlocked(local))) {
    tone = "bad";
    body = connector.error;
    action = (
      <Button size="sm" variant="secondary" disabled={!online || busy !== null} onClick={onStart}>
        {busy === "check" && <Loader2 className="animate-spin" />}
        Check again
      </Button>
    );
  } else if (connector.status === "active" && !connector.enabled) {
    body = "Turn it on to give agents its tools again.";
    action = (
      <Button size="sm" variant="secondary" disabled={!online || busy !== null} onClick={onTurnOn}>
        Turn on
      </Button>
    );
  }
  if (!body) return null;
  return <Strip tone={tone} action={action}>{body}</Strip>;
}

/** Node or uv a local connector waits for, kept live; it starts the connector once ready. */
function RuntimeBlocker({
  connector,
  needed,
  onStart,
}: {
  connector: Connector;
  needed: NonNullable<LocalConnector["runtime_needed"]>;
  onStart(): void;
}) {
  const { status, set } = useRuntimes((r) => r === needed.runtime && connector.status !== "active" && onStart());
  if (!runtimeWaits(status, needed.runtime, needed.need)) return null;
  return (
    <Strip tone="need" action={null}>
      <RuntimeAction runtime={needed.runtime} need={needed.need} found={needed.found} status={status} set={set} primary />
    </Strip>
  );
}

function Strip({ tone, action, children }: { tone: "need" | "bad"; action: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="shrink-0 px-6 pb-4">
      <div
        className={cn(
          "rounded-card flex items-center gap-3 px-4 py-3 ring-1 ring-inset",
          tone === "bad" ? "bg-destructive/5 ring-destructive/25" : "bg-brand-soft ring-brand/20",
        )}
        role={tone === "bad" ? "alert" : "status"}
        data-testid="blocker"
      >
        <div className="text-ui min-w-0 flex-1">{children}</div>
        {action}
      </div>
    </div>
  );
}
