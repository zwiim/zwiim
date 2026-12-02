// The Agents library (spec §9.3), in the Connectors pattern: search and the
// agents in groups on the left (the list scrolls; the title and search stay),
// the one picked on the right. Opened with ⌘⇧A, the model picker's +,
// Settings › Manage agents… and first run's "Other agents".

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Plus, Search } from "lucide-react";
import type { AgentSummary } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { Dialog } from "@/components/ui/dialog";
import { useController, useHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { AddAgent } from "./AddAgent";
import { AgentPage } from "./AgentPage";
import { downloadOf, GROUPS, groupOf, matches, percentOf, type Group } from "./library";
import { useAgentAuth } from "./SignIn";

/** The right side's add page, as `selected`. */
const ADD = "add";

export function AgentsLibrary({
  initial,
  remote,
  onClose,
}: {
  /** The agent to show first, or the add page; the first listed when absent. */
  initial?: string;
  remote: boolean;
  onClose(): void;
}) {
  const controller = useController();
  const agents = useHost((s) => s.agents);
  const downloads = useHost((s) => s.downloads);
  const auth = useAgentAuth(controller);
  /** An agent, "add" for Add another agent, or null before the list loads. */
  const [selected, setSelected] = useState<string | null>(initial ?? null);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  /** An agent just added: its row takes focus once the list shows it. */
  const [added, setAdded] = useState<string | null>(null);

  useEffect(() => {
    controller.refreshAgents().catch(() => {});
  }, [controller]);
  // Asked again for another agent while open: show that one.
  useEffect(() => {
    if (initial) setSelected(initial);
  }, [initial]);

  const statusOf = (a: AgentSummary) => auth.statuses?.find((s) => s.agent === a.agent);
  const shown = (agents ?? []).filter((a) => matches(a, query));
  const groups = GROUPS.map((g) => ({ ...g, agents: shown.filter((a) => groupOf(a, statusOf(a)) === g.id) })).filter(
    (g) => g.agents.length > 0,
  );
  const ordered = groups.flatMap((g) => g.agents);
  const current = agents?.find((a) => a.agent === selected) ?? null;
  // One Tab stop in the list (arrows move within it): the selected row, else the first.
  const tabStop = ordered.some((a) => a.agent === selected) ? selected : ordered[0]?.agent;

  // Nothing picked (or the picked one went away): the first listed.
  useEffect(() => {
    if (agents && !current && selected !== ADD && ordered[0]) setSelected(ordered[0].agent);
  }, [agents, current, selected, ordered]);

  useEffect(() => {
    if (!added) return;
    const row = list.current?.querySelector<HTMLButtonElement>(`[data-testid="agent-row-${CSS.escape(added)}"]`);
    if (!row) return;
    row.focus();
    setAdded(null);
  });

  const landOn = (agent: string) => {
    setQuery("");
    setSelected(agent);
    setAdded(agent);
  };

  /** ↑ ↓ walk the list and show each agent; Home and End jump to its ends. */
  function onListKey(e: KeyboardEvent) {
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-agent-row]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
    if (next === undefined || rows.length === 0) return;
    e.preventDefault();
    const row = rows[Math.max(0, Math.min(rows.length - 1, next))]!;
    row.focus();
    row.click();
  }

  return (
    <Dialog
      onClose={onClose}
      aria-label="Agents"
      className="h-[min(600px,calc(100vh-48px))] max-w-[860px] flex-row overflow-hidden"
    >
      <nav className="border-border bg-sidebar flex w-64 shrink-0 flex-col border-r" aria-label="Agent list">
        <h2 className="flex h-12 shrink-0 items-center px-4 text-base font-semibold">Agents</h2>
        <div className="shrink-0 px-2 pb-1">
          <label className="bg-background ring-border text-faint rounded-control flex h-8 items-center gap-2 px-2 ring-1 ring-inset">
            <Search className="size-3.5 shrink-0" />
            <input
              className="text-foreground placeholder:text-faint text-ui min-w-0 flex-1 bg-transparent"
              placeholder="Search agents"
              aria-label="Search agents"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowDown") return;
                e.preventDefault();
                const first = list.current?.querySelector<HTMLButtonElement>("[data-agent-row]");
                first?.focus();
                first?.click();
              }}
            />
          </label>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" onKeyDown={onListKey}>
          {agents === null && <p className="text-faint px-2 py-2 text-xs">Looking for agents…</p>}
          {agents !== null && groups.length === 0 && (
            <p className="text-muted-foreground px-2 py-5 text-xs">No agents match.</p>
          )}
          {groups.map((g) => (
            <section key={g.id} aria-label={g.title} className="pt-2">
              <h3 className="text-muted-foreground flex h-7 items-center justify-between px-2 text-2xs font-semibold tracking-wider uppercase">
                {g.title}
                <span className="text-faint font-normal tabular-nums">{g.agents.length}</span>
              </h3>
              {g.agents.map((a) => (
                <Row
                  key={a.agent}
                  agent={a}
                  group={g.id}
                  percent={percentOf(downloadOf(a, downloads))}
                  selected={a.agent === selected}
                  tabbable={a.agent === tabStop}
                  onSelect={() => setSelected(a.agent)}
                />
              ))}
            </section>
          ))}
        </div>
        {!remote && (
          <div className="border-border shrink-0 border-t p-2">
            <button
              ref={addButton}
              type="button"
              aria-pressed={selected === ADD}
              className={cn(
                "ease-std rounded-control text-ui flex h-8 w-full items-center gap-2 px-2 text-left transition-colors duration-120",
                selected === ADD ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
              onClick={() => setSelected(ADD)}
            >
              <Plus className="size-3.5" aria-hidden />
              Add another agent…
            </button>
          </div>
        )}
      </nav>
      <section
        className="flex min-w-0 flex-1 flex-col"
        aria-label={selected === ADD ? "Add another agent" : (current?.name ?? "Agent")}
      >
        {selected === ADD ? (
          <AddAgent onAdded={landOn} onClose={onClose} />
        ) : (
          current && (
            <AgentPage
              key={current.agent}
              agent={current}
              auth={auth}
              controller={controller}
              remote={remote}
              onClose={onClose}
              onRemoved={() => {
                setSelected(null);
                addButton.current?.focus();
              }}
            />
          )
        )}
      </section>
    </Dialog>
  );
}

function Row({
  agent: a,
  group,
  percent,
  selected,
  tabbable,
  onSelect,
}: {
  agent: AgentSummary;
  group: Group;
  percent: number | null;
  selected: boolean;
  /** The list's one Tab stop. */
  tabbable: boolean;
  onSelect(): void;
}) {
  const downloading = a.adapter?.setup.state === "installing";
  const el = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) el.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  return (
    <button
      ref={el}
      type="button"
      data-agent-row
      data-testid={`agent-row-${a.agent}`}
      aria-current={selected ? "true" : undefined}
      tabIndex={tabbable ? 0 : -1}
      className={cn(
        "ease-std rounded-control text-ui flex h-9 w-full items-center gap-2 px-2 text-left transition-colors duration-120",
        selected ? "bg-accent" : "hover:bg-muted",
      )}
      onClick={onSelect}
    >
      <AgentIcon agent={a.agent} name={a.name} size={18} />
      <span className="min-w-0 flex-1 truncate">{a.name}</span>
      {downloading ? (
        <span className="text-faint shrink-0 text-xs tabular-nums">{percent !== null ? `${percent}%` : "…"}</span>
      ) : group === "signin" ? (
        <span className="bg-warn size-1.5 shrink-0 rounded-full" aria-label="Needs sign-in" role="img" />
      ) : null}
    </button>
  );
}
