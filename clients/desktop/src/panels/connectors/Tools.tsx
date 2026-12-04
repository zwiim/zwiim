import { useState } from "react";
import { ChevronRight, Loader2, Search } from "lucide-react";
import { isClientError, type Connector, type ConnectorGrant, type ConnectorTool } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import {
  byWeight,
  changed,
  count,
  customLimit,
  heavy,
  HEAVY,
  limitSteps,
  limitThatFits,
  MAX_LIMIT,
  MIN_LIMIT,
  toolChoice,
  toolGroup,
  type ToolChoice,
  type ToolGroup,
} from "@/lib/connectors";
import { useController, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import type { Runner } from "./ConnectorDetail";

const GROUPS: { group: ToolGroup; title: string }[] = [
  { group: "read", title: "Read" },
  { group: "write", title: "Write" },
  { group: "destructive", title: "Destructive" },
];

/** A tool that didn't fit: turning it on waits for a higher limit. */
interface Over {
  tool: string;
  choice: ToolChoice;
}

/** A connector's tools, Off / Ask / Allow each, by group, under the limit on what they take. */
export function Tools({
  connector,
  grants,
  grant,
  tools,
  added,
  failed,
  runner,
  onConnector,
  onGrants,
  onTools,
}: {
  connector: Connector;
  grants: ConnectorGrant[];
  grant: ConnectorGrant | null;
  tools: ConnectorTool[] | null;
  /** Tools a Check again found new. */
  added: string[];
  /** Loading them failed (the error shows above). */
  failed: boolean;
  runner: Runner;
  onConnector(c: Connector): void;
  onGrants(grants: ConnectorGrant[]): void;
  onTools(tools: ConnectorTool[]): void;
}) {
  const controller = useController();
  const online = useOnline();
  const id = connector.connector_id;
  const { run, busy } = runner;
  const [over, setOver] = useState<Over | null>(null);
  // The tool groups opened. They start closed, so the Read / Write split shows at a glance.
  const [openGroups, setOpenGroups] = useState<ToolGroup[]>([]);
  // The custom limit being typed, while the field is open.
  const [typing, setTyping] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const putGrant = (g: ConnectorGrant) => onGrants([...grants.filter((x) => x.grant_id !== g.grant_id), g]);

  async function setEnabled(tool: string, enabled: boolean) {
    const r = await controller.setConnectorToolEnabled(id, tool, enabled);
    onConnector(r.connector);
    onTools(r.tools);
  }

  /** Off is the tool's switch; Ask and Allow turn it on and set its row here. */
  async function apply(tool: ConnectorTool, choice: ToolChoice) {
    if (choice === "off") {
      if (tool.enabled) await setEnabled(tool.name, false);
      return;
    }
    if (!tool.enabled) {
      try {
        await setEnabled(tool.name, true);
      } catch (e) {
        if (!isClientError(e, "over_budget")) throw e;
        setOver({ tool: tool.name, choice });
        return;
      }
    }
    const row = grant?.tools.find((r) => r.name === tool.name);
    if (grant && (row?.policy !== choice || row.changed)) {
      putGrant((await controller.setConnectorToolPolicy(grant.grant_id, tool.name, choice)).grant);
    }
  }

  const choose = (tool: ConnectorTool, choice: ToolChoice) =>
    run(tool.name, async () => {
      setOver(null);
      await apply(tool, choice);
    });

  const raise = (tool: ConnectorTool, choice: ToolChoice, limit: number) =>
    run(tool.name, async () => {
      onConnector((await controller.setConnectorToolBudget(id, limit)).connector);
      setOver(null);
      await apply(tool, choice);
    });

  const setLimit = (limit: number) =>
    run("limit", async () => {
      onConnector((await controller.setConnectorToolBudget(id, limit)).connector);
    });

  const allowRead = () =>
    run("read", async () => {
      if (!grant) return;
      let latest = grant;
      for (const t of tools ?? []) {
        if (toolGroup(t) !== "read" || toolChoice(t, latest) !== "ask") continue;
        latest = (await controller.setConnectorToolPolicy(grant.grant_id, t.name, "allow")).grant;
      }
      putGrant(latest);
    });

  const q = query.trim().toLowerCase();
  const shown = (tools ?? []).filter(
    (t) => !q || [t.name, t.title ?? "", t.description ?? ""].some((s) => s.toLowerCase().includes(q)),
  );
  // Not while a change runs: disabling the control just clicked would drop
  // focus out of the dialog. `run` ignores clicks until the Host answers.
  const disabled = !online;
  const steps = limitSteps();
  if (!steps.includes(connector.tool_budget)) steps.push(connector.tool_budget);
  steps.sort((a, b) => a - b);
  const heavyTools = (tools ?? []).filter(heavy);
  const typed = typing === null ? null : customLimit(typing);
  const saveTyped = () => {
    if (typed === null || typed < connector.tools_used) return;
    setTyping(null);
    if (typed !== connector.tool_budget) void setLimit(typed);
  };
  const plural = connector.tool_count === 1 ? "" : "s";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
      <div className="bg-popover sticky top-0 z-10 flex flex-wrap items-center gap-2 py-3">
        <label className="bg-background ring-border text-faint rounded-control flex h-8 w-48 items-center gap-2 px-2 ring-1 ring-inset">
          <Search className="size-3.5 shrink-0" />
          <input
            className="text-foreground placeholder:text-faint text-ui min-w-0 flex-1 bg-transparent"
            placeholder={`Search ${connector.tool_count} tool${plural}`}
            aria-label="Search tools"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {heavyTools.length > 0 && (
          <span
            className="text-brand text-xs"
            title={`Each takes more than ${count(HEAVY)} of an agent's context. Turn off any agents don't need.`}
          >
            {heavyTools.length} heavy, about {count(heavyTools.reduce((sum, t) => sum + t.estimate, 0))}
          </span>
        )}
        <span className="text-muted-foreground ml-auto flex items-center gap-2 font-mono text-xs">
          <span
            className="bg-accent h-1.5 w-24 overflow-hidden rounded-full"
            role="meter"
            aria-label="Tool limit used"
            aria-valuemin={0}
            aria-valuemax={connector.tool_budget}
            aria-valuenow={connector.tools_used}
            title="How much of an agent's context these tools take"
          >
            <span
              className="bg-brand block h-full transition-[width] duration-200"
              style={{ width: `${Math.min(100, (connector.tools_used / connector.tool_budget) * 100)}%` }}
            />
          </span>
          {count(connector.tools_used)} / {count(connector.tool_budget)}
          {typing === null ? (
            <select
              aria-label="Tool limit"
              className="bg-background ring-border text-foreground rounded-control h-8 px-2 font-sans text-xs ring-1 ring-inset"
              value={connector.tool_budget}
              disabled={disabled}
              onChange={(e) =>
                e.target.value === "custom" ? setTyping(String(connector.tool_budget)) : void setLimit(Number(e.target.value))
              }
            >
              {steps.map((n) => (
                <option key={n} value={n} disabled={n < connector.tools_used}>
                  Limit {count(n)}
                </option>
              ))}
              <option value="custom">Custom…</option>
            </select>
          ) : (
            <>
              <input
                aria-label="Custom limit"
                inputMode="numeric"
                autoFocus
                className="bg-background ring-input focus:ring-brand text-foreground rounded-control h-8 w-20 px-2 font-mono text-xs ring-1 outline-none ring-inset"
                value={typing}
                onChange={(e) => setTyping(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveTyped();
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setTyping(null);
                  }
                }}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || typed === null || typed < connector.tools_used}
                title={
                  typed !== null && typed < connector.tools_used
                    ? `Its tools that are on take about ${count(connector.tools_used)}`
                    : `${count(MIN_LIMIT)} to ${count(MAX_LIMIT)}`
                }
                onClick={saveTyped}
              >
                Set
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setTyping(null)}>
                Cancel
              </Button>
            </>
          )}
        </span>
      </div>
      {!tools && !failed && <p className="text-muted-foreground py-2 text-xs">Loading tools…</p>}
      {GROUPS.map(({ group, title }) => {
        const inGroup = shown.filter((t) => toolGroup(t) === group).sort(byWeight);
        if (inGroup.length === 0) return null;
        // A search shows every match.
        const open = q !== "" || openGroups.includes(group);
        const on = inGroup.filter((t) => t.enabled);
        return (
          <div key={group} className="mt-1">
            <div className="flex h-8 items-center gap-2">
              <button
                type="button"
                aria-expanded={open}
                aria-label={`${title}, ${inGroup.length} tool${inGroup.length === 1 ? "" : "s"}, ${on.length} on`}
                className="text-foreground hover:text-foreground rounded-chip flex min-w-0 flex-1 items-center gap-1.5 text-ui font-semibold transition-colors duration-120"
                onClick={() => setOpenGroups(open ? openGroups.filter((g) => g !== group) : [...openGroups, group])}
              >
                <ChevronRight className={cn("text-muted-foreground size-3.5 transition-transform duration-200", open && "rotate-90")} />
                {title}
                <span className="text-muted-foreground text-xs font-normal tabular-nums">{inGroup.length}</span>
                <span className="text-muted-foreground ml-auto text-xs font-normal tabular-nums">
                  {on.length} on, about {count(on.reduce((sum, t) => sum + t.estimate, 0))}
                </span>
              </button>
              {/* Tools that don't say they only read count as writes: then there is nothing to allow. */}
              {group === "read" && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-brand"
                  disabled={disabled || !grant}
                  title={grant ? "Allow every read tool that is on" : "Allow it somewhere first"}
                  onClick={allowRead}
                >
                  Allow all read
                </Button>
              )}
            </div>
            {open &&
              inGroup.map((t) => (
                <ToolRow
                  key={t.name}
                  tool={t}
                  choice={toolChoice(t, grant)}
                  changed={changed(t, grant)}
                  isNew={added.includes(t.name) && !t.enabled}
                  canAllow={grant !== null}
                  disabled={disabled}
                  busy={busy === t.name}
                  opened={opened === t.name}
                  onOpen={() => setOpened(opened === t.name ? null : t.name)}
                  onChoose={(c) => void choose(t, c)}
                  over={
                    over?.tool === t.name
                      ? {
                          left: Math.max(0, connector.tool_budget - connector.tools_used),
                          budget: connector.tool_budget,
                          limit: limitThatFits(t.estimate, connector.tools_used),
                          onRaise: (limit) => void raise(t, over.choice, limit),
                          onCancel: () => setOver(null),
                        }
                      : null
                  }
                />
              ))}
          </div>
        );
      })}
    </div>
  );
}

const CHOICES: { choice: ToolChoice; label: string; on: string }[] = [
  { choice: "off", label: "Off", on: "bg-background text-muted-foreground shadow-sm" },
  { choice: "ask", label: "Ask", on: "bg-background text-foreground shadow-sm" },
  { choice: "allow", label: "Allow", on: "bg-brand text-brand-foreground" },
];

function ToolRow({
  tool,
  choice,
  changed,
  isNew,
  canAllow,
  disabled,
  busy,
  opened,
  onOpen,
  onChoose,
  over,
}: {
  tool: ConnectorTool;
  choice: ToolChoice;
  changed: boolean;
  isNew: boolean;
  canAllow: boolean;
  disabled: boolean;
  busy: boolean;
  opened: boolean;
  onOpen(): void;
  onChoose(choice: ToolChoice): void;
  over: {
    left: number;
    budget: number;
    limit: number | null;
    onRaise(limit: number): void;
    onCancel(): void;
  } | null;
}) {
  return (
    <div data-testid={`tool-${tool.name}`} className="hover:bg-muted rounded-control transition-colors duration-120">
      <div className="flex min-h-10 items-center gap-2 px-2">
        <button
          type="button"
          className={cn("flex min-w-0 flex-1 items-center gap-2 text-left", choice === "off" && "text-muted-foreground")}
          aria-expanded={opened}
          aria-label={tool.name}
          onClick={onOpen}
        >
          <ChevronRight className={cn("text-faint size-3.5 shrink-0 transition-transform duration-200", opened && "rotate-90")} />
          <span className="truncate font-mono text-xs">{tool.name}</span>
          {isNew && <Tag className="text-brand bg-brand-soft">New, off</Tag>}
          {changed && <Tag className="text-brand bg-brand-soft">Changed, asks again</Tag>}
          {heavy(tool) && <Tag className="text-warn-text bg-warn/10">Heavy</Tag>}
          {tool.description && <span className="text-faint min-w-0 truncate text-xs">{tool.description}</span>}
        </button>
        {busy && <Loader2 className="text-faint size-3 animate-spin" />}
        <span
          className={cn("w-12 shrink-0 text-right font-mono text-xs", heavy(tool) ? "text-warn-text" : "text-faint")}
          title={
            heavy(tool)
              ? `About how much of an agent's context it takes: more than ${count(HEAVY)}, so it's heavy`
              : "About how much of an agent's context it takes"
          }
        >
          ~{count(tool.estimate)}
        </span>
        <div className="bg-accent rounded-control flex shrink-0 gap-0.5 p-0.5" role="radiogroup" aria-label={`${tool.name} access`}>
          {CHOICES.map(({ choice: c, label, on }) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={choice === c}
              disabled={disabled || (c === "allow" && !canAllow)}
              title={c === "allow" && !canAllow ? "Allow it somewhere first" : undefined}
              className={cn(
                "rounded-chip h-6 w-12 text-xs transition-colors duration-120 disabled:cursor-not-allowed disabled:opacity-50",
                choice === c ? `${on} font-medium` : "text-muted-foreground enabled:hover:text-foreground",
              )}
              onClick={() => choice !== c && onChoose(c)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {opened && (
        <p className="text-muted-foreground px-8 pb-2 text-xs">
          {tool.description ?? "No description."} The agent sees this tool's name, description and inputs, about{" "}
          {count(tool.estimate)} of its context.
        </p>
      )}
      {over && (
        <div className="bg-brand-soft rounded-control mx-8 mb-2 flex items-center gap-2 px-3 py-2 text-xs" role="alert">
          <span className="flex-1">
            <span className="font-medium">
              {tool.name} needs ~{count(tool.estimate)}.
            </span>{" "}
            {count(over.left)} left of {count(over.budget)}.
            {over.limit === null && " Turn other tools off to make room."}
          </span>
          {over.limit !== null && (
            <Button size="xs" variant="brand" onClick={() => over.onRaise(over.limit!)}>
              Raise limit to {count(over.limit)}
            </Button>
          )}
          <Button size="xs" variant="ghost" onClick={over.onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

function Tag({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={cn("rounded-chip shrink-0 px-1.5 py-px font-sans text-2xs font-medium", className)}>{children}</span>;
}
