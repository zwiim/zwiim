// Connectors (spec §7.7): outside services agents reach through the Host. The
// composer's plug opens a dialog with the list on the left (search, + beside
// it) and the one picked on the right: its state in a sentence, what stops
// it, then Reach, Tools and Activity. + opens the one search to add one.

import { useCallback, useEffect, useRef, useState } from "react";
import { Lock, Plug, Plus, Search } from "lucide-react";
import { hasCapability, type Connector, type ConnectorGrant } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Tooltip } from "@/components/ui/tooltip";
import { CONNECTORS_IN_CHATS, CONNECTORS_NOT_ALLOWED_ANYWHERE, CONNECTORS_NOT_IN_CHATS } from "@/constants";
import {
  allowedHere,
  count,
  notInChatsLine,
  rootOf,
  SESSION_WARNING,
  sessionCost,
  statusLine,
  usable,
} from "@/lib/connectors";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { AddConnector } from "./AddConnector";
import { ConnectorDetail } from "./ConnectorDetail";
import { display, load, Logo, TONE_TEXT, usage, type Loaded } from "./parts";

/** What the right side shows: a connector, the search to add one, the import from the agents, or (none yet) the empty state. */
type Selected = string | "add" | "import" | null;

export function ConnectorsDialog({ workspaceId, onClose }: { workspaceId: string | null; onClose(): void }) {
  const controller = useController();
  const workspaces = useHost((s) => s.workspaces);
  const root = rootOf(workspaces, workspaceId);
  // A chat has no workspace to name: it gets the connectors that are on for every workspace.
  const rootName = root === null ? null : (workspaces?.find((w) => w.workspace_id === root)?.name ?? "this workspace");
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected>(null);
  const [query, setQuery] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);
  const canImport = useHost((s) => hasCapability(s.connection.compat, "connector.import"));

  const reload = useCallback(async () => {
    try {
      const d = await load(controller);
      setData(d);
      setFailed(null);
      return d;
    } catch (e) {
      setFailed(errorMessage(e));
      return null;
    }
  }, [controller]);

  useEffect(() => {
    void reload().then((d) => {
      if (!d) return;
      const first = d.connectors.find((c) => allowedHere(d.grants[c.connector_id] ?? [], root)) ?? d.connectors[0];
      setSelected((cur) => cur ?? first?.connector_id ?? null);
    });
  }, [reload, root]);

  const update = useCallback((c: Connector) => {
    setData((d) => d && { ...d, connectors: d.connectors.map((x) => (x.connector_id === c.connector_id ? c : x)) });
  }, []);
  // The Host says when a sign-in finishes or fails, and when a check changes a connector.
  useEffect(
    () =>
      controller.client.subscribe({
        feed: (u) => {
          if (u.type !== "event") return;
          if (u.event.type === "connector.updated") update(u.event.payload.connector);
          // A connector that waited for Node or uv may start now.
          if (u.event.type === "connector.runtime.updated" && u.event.payload.state.state === "ready") void reload();
        },
      }),
    [controller, update, reload],
  );
  const updateGrants = useCallback((id: string, grants: ConnectorGrant[]) => {
    setData((d) => d && { ...d, grants: { ...d.grants, [id]: grants } });
  }, []);

  const q = query.trim().toLowerCase();
  const matching = (data?.connectors ?? []).filter(
    (c) => !q || [c.name, c.label, c.url].some((s) => s.toLowerCase().includes(q)),
  );
  const here = matching.filter((c) => allowedHere(data?.grants[c.connector_id] ?? [], root));
  const elsewhere = matching.filter((c) => !here.includes(c));
  const current = data?.connectors.find((c) => c.connector_id === selected) ?? null;
  const fileKeys = data?.connectors.some((c) => c.credentials === "file") ?? false;
  const cost = data ? sessionCost(data.connectors, data.grants, root) : 0;
  const empty = data !== null && data.connectors.length === 0;

  return (
    <Dialog
      onClose={onClose}
      aria-label="Connectors"
      className="h-[min(640px,calc(100vh-48px))] max-w-[900px] flex-row overflow-hidden"
    >
      <nav className="border-border bg-sidebar flex w-64 shrink-0 flex-col border-r px-2 pb-2" aria-label="Connectors">
        <h2 className="flex h-12 shrink-0 items-center px-2 text-base font-semibold">Connectors</h2>
        <div className="mb-2 flex gap-2">
          <label className="bg-background ring-border text-faint rounded-control flex h-8 min-w-0 flex-1 items-center gap-2 px-2 ring-1 ring-inset">
            <Search className="size-3.5 shrink-0" />
            <input
              className="text-foreground placeholder:text-faint text-ui min-w-0 flex-1 bg-transparent"
              placeholder="Search"
              aria-label="Search connectors"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <Tooltip content="Add connector">
            <Button
              ref={addButton}
              size="icon-sm"
              variant="outline"
              className="size-8"
              aria-label="Add connector"
              aria-pressed={selected === "add"}
              onClick={() => setSelected("add")}
            >
              <Plus />
            </Button>
          </Tooltip>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!data && !failed && <p className="text-faint px-2 py-2 text-xs">Loading…</p>}
          {failed && (
            <p className="text-destructive px-2 py-2 text-xs" role="alert">
              {failed}
            </p>
          )}
          {empty && <p className="text-muted-foreground px-2 py-2 text-xs">None yet.</p>}
          {here.length > 0 && (
            <ListSection title={rootName === null ? CONNECTORS_IN_CHATS : `In ${rootName}`} count={here.length}>
              {here.map((c) => (
                <ListItem key={c.connector_id} connector={c} line={usage(c)} selected={selected} onSelect={setSelected} />
              ))}
            </ListSection>
          )}
          {cost > SESSION_WARNING && (
            <p role="note" className="text-warn-text px-2 pt-1 pb-2 text-xs">
              Together their tools take about {count(cost)} of an agent's context, over {count(SESSION_WARNING)}.
              Agents here have less room for your work. Turn off tools you don't need.
            </p>
          )}
          {elsewhere.length > 0 && (
            <ListSection title={rootName === null ? CONNECTORS_NOT_IN_CHATS : "Other workspaces"} count={elsewhere.length}>
              {elsewhere.map((c) => (
                <ListItem
                  key={c.connector_id}
                  connector={c}
                  line={
                    root === null
                      ? notInChatsLine(data?.grants[c.connector_id] ?? [], workspaces)
                      : data?.grants[c.connector_id]?.length
                        ? "In other workspaces"
                        : CONNECTORS_NOT_ALLOWED_ANYWHERE
                  }
                  selected={selected}
                  onSelect={setSelected}
                />
              ))}
            </ListSection>
          )}
        </div>
        <p className="text-faint flex items-center justify-center gap-1.5 pt-2 text-xs">
          <Lock className="size-3" aria-hidden />
          {fileKeys ? "Some keys are stored unencrypted on the Host's disk" : "Keys stay in the system keychain"}
        </p>
      </nav>
      <section className="flex min-w-0 flex-1 flex-col">
        {selected === "add" || selected === "import" ? (
          <AddConnector
            key={selected}
            root={root}
            rootName={rootName}
            start={selected === "import" ? "import_all" : "search"}
            onClose={onClose}
            onAdded={async (c) => {
              await reload();
              setSelected(c.connector_id);
            }}
            onImported={async (ids) => {
              const d = await reload();
              setSelected(ids[0] ?? d?.connectors[0]?.connector_id ?? null);
              addButton.current?.focus();
            }}
          />
        ) : current ? (
          <ConnectorDetail
            key={current.connector_id}
            connector={current}
            grants={data?.grants[current.connector_id] ?? []}
            root={root}
            rootName={rootName}
            onConnector={update}
            onGrants={(g) => updateGrants(current.connector_id, g)}
            onRemoved={async () => {
              const d = await reload();
              setSelected(d?.connectors[0]?.connector_id ?? null);
              addButton.current?.focus();
            }}
            onClose={onClose}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            {empty && (
              <EmptyState
                icon={<Plug />}
                title="Give your agents more reach"
                body="Connect an MCP server, such as GitHub, Linear or Sentry. You choose which tools agents may use, and which ones ask first."
                actions={
                  <>
                    <Button size="sm" onClick={() => setSelected("add")}>
                      Add connector
                    </Button>
                    {canImport && (
                      <Button size="sm" variant="outline" onClick={() => setSelected("import")}>
                        Import from your agents
                      </Button>
                    )}
                  </>
                }
              />
            )}
          </div>
        )}
      </section>
    </Dialog>
  );
}

function ListSection({ title, count: n, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div className="pt-2">
      <h3 className="text-muted-foreground flex items-baseline gap-1.5 px-2 pt-1 pb-1 text-xs font-medium">
        {title}
        <span className="text-faint tabular-nums"> {n}</span>
      </h3>
      {children}
    </div>
  );
}

function ListItem({
  connector,
  line,
  selected,
  onSelect,
}: {
  connector: Connector;
  line: string | null;
  selected: Selected;
  onSelect(id: string): void;
}) {
  const status = statusLine(connector);
  const problem = !usable(connector);
  return (
    <button
      type="button"
      data-testid={`connector-${connector.connector_id}`}
      aria-current={selected === connector.connector_id ? "true" : undefined}
      className={cn(
        "ease-std rounded-control flex w-full items-center gap-2 px-2 py-2 text-left transition-colors duration-120",
        selected === connector.connector_id ? "bg-accent" : "hover:bg-muted",
      )}
      onClick={() => onSelect(connector.connector_id)}
    >
      <Logo name={connector.name} dot={status.tone} />
      <span className="min-w-0 flex-1">
        <span className="text-ui block truncate font-medium">{display(connector)}</span>
        <span className={cn("block truncate text-xs", problem ? TONE_TEXT[status.tone] : "text-faint")}>
          {problem ? status.text : line}
        </span>
      </span>
    </button>
  );
}
