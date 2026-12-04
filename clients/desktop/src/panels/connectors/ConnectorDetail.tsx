import { useEffect, useId, useRef, useState } from "react";
import { Loader2, MoreHorizontal, RotateCw, X } from "lucide-react";
import type { Connector, ConnectorGrant, ConnectorTool } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { shownGrant, statusLine } from "@/lib/connectors";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { ConnectorActivity } from "./Activity";
import { Overview } from "./Overview";
import { display, hostOf, Logo, TONE_DOT, TONE_TEXT } from "./parts";
import { Tools } from "./Tools";

export type DetailTab = "overview" | "tools" | "activity";

/** Runs one change at a time and says why it failed; shared by the tabs. */
export interface Runner {
  busy: string | null;
  run(what: string, fn: () => Promise<void>): Promise<void>;
  setError(msg: string | null): void;
}

/** A connector: its header (status, Check again, ⋯, close) over Overview, Tools and Activity. */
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
  root: string;
  rootName: string;
  onConnector(c: Connector): void;
  onGrants(grants: ConnectorGrant[]): void;
  onRemoved(): Promise<void>;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const id = connector.connector_id;
  const tabsId = useId();
  const [tab, setShownTab] = useState<DetailTab>("overview");
  // A tab mounts when first shown and then stays, so its search, open groups and calls survive a switch.
  const [visited, setVisited] = useState<ReadonlySet<DetailTab>>(() => new Set(["overview"]));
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
  const tabRefs = useRef<Record<DetailTab, HTMLButtonElement | null>>({ overview: null, tools: null, activity: null });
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

  const disconnect = () =>
    run("disconnect", async () => {
      await controller.revokeConnector(id);
      await onRemoved();
    });

  const status = statusLine(connector);
  const TABS: { id: DetailTab; label: string; count?: number }[] = [
    { id: "overview", label: "Overview" },
    { id: "tools", label: "Tools", count: connector.tool_count },
    { id: "activity", label: "Activity" },
  ];
  const go = (t: DetailTab) => {
    setTab(t);
    tabRefs.current[t]?.focus();
  };

  return (
    <>
      <header className="flex h-16 shrink-0 items-center gap-3 pr-3 pl-6">
        <Logo name={connector.name} large />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-semibold">{display(connector)}</h3>
          <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
            {connector.local ? (
              <span className="truncate">Local · sandboxed</span>
            ) : (
              <span className="truncate font-mono">{hostOf(connector.url)}</span>
            )}
            ·
            <span className={cn("inline-flex shrink-0 items-center gap-1", TONE_TEXT[status.tone])}>
              <span className={cn("size-1.5 rounded-full", TONE_DOT[status.tone])} aria-hidden />
              {status.text}
            </span>
          </div>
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
      {(["overview", "tools", "activity"] as const).map(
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
              {t === "overview" && (
                <Overview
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
