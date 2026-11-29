import { memo, useRef, type MutableRefObject, type ReactNode } from "react";
import { Check, Star, Zap } from "lucide-react";
import { effortFor, type AgentSummary, type SessionOptions } from "@zwiim/sdk";
import { AgentDot, agentBrand } from "@/components/AgentIcon";
import { favoriteModels, recentModels, modelEffort } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { reasonText } from "./ModelPickerAgents";
import { matchRange, modelRows, quickRows, searchGroups, settingRows, type ModelRow, type SettingRow } from "./model-picker-state";

/** One row of the picker's list: a model, the agent itself (models not learned yet), "Show all", or a setting. */
export interface Entry {
  id: string;
  kind: "quick" | "model" | "agent" | "more" | "setting";
  agent: string;
  agentName: string;
  model: string | null;
  label: string;
  description: string | null;
  /** The effort the row shows, and its label. */
  effort: string | null;
  effortLabel: string | null;
  /** The effort a same-agent pick sends: one remembered for the model and still offered. */
  send: string | null;
  /** Whether the row runs, or a pick turns, fast mode on; null where the model offers none. */
  fast: boolean | null;
  favorite: boolean;
  /** Why it cannot be picked. */
  blocked: string | null;
  /** A setting of the chat in use that a search found. */
  setting?: SettingRow;
}

/** One agent's search results, or the settings ones ("Settings", last). */
export interface ResultGroup {
  id: string;
  label: string;
  /** Picking from it starts a new chat. */
  newChat: boolean;
  settings?: boolean;
  entries: Entry[];
}

export interface Sections {
  /** Null while searching. */
  quick: Entry[] | null;
  browsed: AgentSummary;
  models: Entry[];
  /** Search results; null while not searching. */
  groups: ResultGroup[] | null;
  note: string | null;
}

function effortText(agent: AgentSummary | undefined, model: string, value: string | null): string | null {
  if (!value) return null;
  return (agent && effortFor(agent, model)?.values.find((v) => v.value === value)?.label) ?? value;
}

export function buildSections(
  agents: AgentSummary[],
  browsed: AgentSummary,
  query: string,
  expanded: boolean,
  inUse: string,
  canSwitch: boolean,
  idPrefix: string,
  options: SessionOptions,
): Sections {
  const short = (a: AgentSummary) => agentBrand(a.agent, a.name).short;
  const blocked = (a: AgentSummary | undefined): string | null =>
    !a || a.agent === inUse
      ? null
      : !a.available
        ? `${a.name} is ${reasonText(a.reason)}`
        : canSwitch
          ? null
          : `Start a new session to use ${short(a)}`;
  // The model in effect shows the effort it runs at, not a remembered or default one.
  const using = agents.find((a) => a.agent === inUse)?.options;
  const inEffect = (agent: string, model: string) => agent === inUse && !!using?.effort && model === using.model?.current;
  const effortOf = (agent: string, model: string, shown: string | null) =>
    inEffect(agent, model) ? using!.effort!.current : shown;
  const fastOf = (agent: string, model: string, shown: boolean | null) =>
    agent === inUse && model === using?.model?.current && using?.fast != null ? using.fast : shown;
  const favorites = favoriteModels();
  const isFavorite = (agent: string, model: string) => favorites.some((f) => f.agent === agent && f.model === model);

  const quick = query.trim()
    ? null
    : quickRows(agents, favorites, recentModels()).map((r, i): Entry => {
        const owner = agents.find((a) => a.agent === r.ref.agent);
        const effort = effortOf(r.ref.agent, r.ref.model, r.effort);
        return {
          id: `${idPrefix}-q:${r.ref.agent}/${r.ref.model}`,
          kind: "quick",
          agent: r.ref.agent,
          agentName: owner?.name ?? r.ref.agent,
          model: r.ref.model,
          label: r.label,
          description: null,
          effort,
          effortLabel: effortText(owner, r.ref.model, effort),
          send: inEffect(r.ref.agent, r.ref.model) ? null : r.effort,
          fast: fastOf(r.ref.agent, r.ref.model, r.fast),
          favorite: r.favorite,
          blocked: blocked(owner),
        };
      });

  const base = {
    agent: browsed.agent,
    agentName: browsed.name,
    description: null,
    effort: null,
    effortLabel: null,
    send: null,
    fast: null,
    favorite: false,
    blocked: null,
  };
  const modelEntry = (owner: AgentSummary, r: ModelRow): Entry => {
    const effort = effortOf(owner.agent, r.value, r.effort);
    return {
      id: `${idPrefix}-m:${owner.agent}/${r.value}`,
      kind: "model",
      agent: owner.agent,
      agentName: owner.name,
      model: r.value,
      label: r.label,
      description: r.description,
      effort,
      effortLabel: effortText(owner, r.value, effort),
      send:
        !inEffect(owner.agent, r.value) && r.effort && modelEffort({ agent: owner.agent, model: r.value }) === r.effort
          ? r.effort
          : null,
      fast: fastOf(owner.agent, r.value, r.fast),
      favorite: isFavorite(owner.agent, r.value),
      blocked: blocked(owner),
    };
  };
  const learningEntry = (owner: AgentSummary): Entry => ({
    ...base,
    agent: owner.agent,
    agentName: owner.name,
    id: `${idPrefix}-a:${owner.agent}`,
    kind: "agent",
    model: null,
    label: owner.name,
    description: "Learning its models…",
    blocked: blocked(owner),
  });

  if (query.trim()) {
    const groups: ResultGroup[] = searchGroups(agents, inUse, query).map((g) => ({
      id: `${idPrefix}-g:${g.agent.agent}`,
      label: g.agent.name,
      newChat: g.agent.agent !== inUse,
      entries: g.agent.options ? g.rows.map((r) => modelEntry(g.agent, r)) : [learningEntry(g.agent)],
    }));
    const settings = settingRows(options, query).map(
      (r): Entry => ({ ...base, agent: inUse, id: `${idPrefix}-s:${r.kind}/${r.value}`, kind: "setting", model: null, label: r.label, description: r.description, setting: r }),
    );
    if (settings.length) groups.push({ id: `${idPrefix}-g:settings`, label: "Settings", newChat: false, settings: true, entries: settings });
    return { quick, browsed, models: [], groups, note: null };
  }

  if (!browsed.available) return { quick, browsed, models: [], groups: null, note: `${browsed.name} — ${reasonText(browsed.reason)}` };
  if (!browsed.options) return { quick, browsed, models: [learningEntry(browsed)], groups: null, note: null };
  const { rows, more } = modelRows(browsed, query, expanded);
  const models = rows.map((r) => modelEntry(browsed, r));
  if (more > 0) models.push({ ...base, id: `${idPrefix}-more`, kind: "more", model: null, label: `Show all ${rows.length + more} models` });
  return { quick, browsed, models, groups: null, note: null };
}

/** `text` with the part that matches `query` in bold. */
export function Marked({ text, query }: { text: string; query: string }) {
  const at = matchRange(text, query);
  if (!at) return <>{text}</>;
  return (
    <>
      {text.slice(0, at[0])}
      <mark className="text-foreground bg-transparent font-semibold">{text.slice(at[0], at[1])}</mark>
      {text.slice(at[1])}
    </>
  );
}

function Group({ id, label, aside, children }: { id: string; label: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-labelledby={id}>
      <div
        id={id}
        role="presentation"
        className="text-muted-foreground flex items-baseline gap-1.5 px-2.5 pt-2.5 pb-0.5 text-2xs font-medium"
      >
        {label}
        {aside}
      </div>
      {children}
    </div>
  );
}

const SETTING_KIND = { mode: "Mode", effort: "Thinking", fast: "Speed" } as const;

/** The list: Recent & favorites, then the browsed agent's models. Hover only moves the highlight. */
type Handlers = { onHover(e: Entry): void; onPick(e: Entry): void; onStar(e: Entry): void };

/** Re-renders only when its own row changes, so hovering never rebuilds the rows under the pointer. */
const Row = memo(
  function Row({ e, i, active, selected, view, query, h }: { e: Entry; i: number; active: boolean; selected: boolean; view: string; query: string; h: MutableRefObject<Handlers> }) {
    const quickRow = e.kind === "quick";
    if (e.setting) {
      const kind = SETTING_KIND[e.setting.kind];
      return (
        <div
          id={e.id}
          role="option"
          aria-selected={selected}
          aria-label={`${kind}: ${e.label}${e.description ? `, ${e.description}` : ""}${selected ? ", on" : ""}`}
          onPointerMove={() => !active && h.current.onHover(e)}
          onClick={() => h.current.onPick(e)}
          className={cn("flex min-h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2", active && "bg-muted")}
        >
          <span className="text-muted-foreground w-14 shrink-0 text-2xs">{kind}</span>
          <span className="text-foreground shrink-0 text-xs font-medium">
            <Marked text={e.label} query={query} />
          </span>
          {e.description && (
            <span className="text-muted-foreground min-w-0 truncate text-xs">
              <Marked text={e.description} query={query} />
            </span>
          )}
          {selected && <Check aria-hidden className="text-brand ml-auto size-3.5 shrink-0" />}
        </div>
      );
    }
    const effort = e.effortLabel;
    const agentShort = agentBrand(e.agent, e.agentName).short;
    const label =
      e.kind === "more" || e.kind === "agent"
        ? e.label
        : `${e.label}${quickRow ? `, ${agentShort}` : ""}${effort ? `, ${effort} effort` : ""}${e.fast ? ", fast" : ""}`;
    const description =
      e.blocked ??
      (e.kind === "model" || quickRow
        ? `${e.favorite ? "Favorite. " : ""}Press Command D to ${e.favorite ? "remove from" : "add to"} favorites`
        : undefined);
    return (
      <div
        id={e.id}
        role="option"
        aria-selected={selected}
        aria-disabled={e.blocked ? true : undefined}
        aria-label={label}
        aria-description={description}
        onPointerMove={() => !active && h.current.onHover(e)}
        onClick={() => !e.blocked && h.current.onPick(e)}
        className={cn(
          "group/row relative flex min-h-8 items-center gap-2.5 rounded-lg px-2 py-2",
          active && !e.blocked && "bg-muted",
          e.blocked ? "cursor-default opacity-50" : "cursor-pointer",
          e.kind === "more" && "text-muted-foreground text-xs",
          selected && "before:bg-brand before:absolute before:top-2 before:bottom-2 before:left-0 before:w-0.5 before:rounded-sm",
        )}
      >
        {e.kind === "more" ? (
          e.label
        ) : (
          <>
            {quickRow && <AgentDot agent={e.agent} name={e.agentName} />}
            <span className="text-foreground max-w-[62%] shrink-0 truncate font-mono text-xs">
              <Marked text={e.label} query={query} />
            </span>
            {quickRow && e.favorite && <Star aria-hidden className="text-muted-foreground -ml-1 size-[11px] fill-current" />}
            {quickRow && e.agent !== view && <span className="text-muted-foreground text-xs">{agentShort}</span>}
            {!quickRow && (e.blocked ?? e.description) && (
              <span className="text-muted-foreground min-w-0 truncate text-xs">
                {e.blocked ?? <Marked text={e.description!} query={query} />}
              </span>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              {e.fast && <Zap aria-hidden className="text-brand size-3 fill-current" />}
              {effort && <span className="text-muted-foreground font-mono text-2xs">{effort}</span>}
              {selected && <Check aria-hidden className="text-brand size-3.5" />}
              {quickRow && i < 9 && (
                <kbd className={cn("text-muted-foreground rounded border px-1 font-mono text-2xs leading-4", !active && "invisible")}>
                  ⌃{i + 1}
                </kbd>
              )}
              {e.kind === "model" && (
                <span
                  aria-hidden
                  title={e.favorite ? "Remove from favorites (⌘D)" : "Add to favorites (⌘D)"}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    h.current.onStar(e);
                  }}
                  className={cn(
                    "hover:bg-secondary hover:text-foreground grid size-6 place-items-center rounded-md",
                    e.favorite ? "text-foreground" : "text-faint opacity-0 group-hover/row:opacity-100",
                    active && "opacity-100",
                  )}
                >
                  <Star className={cn("size-[13px]", e.favorite && "fill-current")} />
                </span>
              )}
            </span>
          </>
        )}
      </div>
    );
  },
  (a, b) =>
    a.active === b.active &&
    a.selected === b.selected &&
    a.view === b.view &&
    a.query === b.query &&
    a.i === b.i &&
    a.e.id === b.e.id &&
    a.e.label === b.e.label &&
    a.e.description === b.e.description &&
    a.e.effortLabel === b.e.effortLabel &&
    a.e.fast === b.e.fast &&
    a.e.favorite === b.e.favorite &&
    a.e.blocked === b.e.blocked,
);

export function ModelList({
  sections,
  listId,
  view,
  query,
  activeId,
  isSelected,
  onHover,
  onPick,
  onStar,
}: {
  sections: Sections;
  listId: string;
  view: string;
  query: string;
  activeId: string | null;
  isSelected(e: Entry): boolean;
  onHover(e: Entry): void;
  onPick(e: Entry): void;
  onStar(e: Entry): void;
}) {
  const { quick, browsed, models, groups, note } = sections;
  const hasFavorite = quick?.some((q) => q.favorite) ?? false;

  const h = useRef<Handlers>({ onHover, onPick, onStar });
  h.current = { onHover, onPick, onStar };
  const row = (e: Entry, i: number) => (
    <Row key={e.id} e={e} i={i} active={e.id === activeId} selected={isSelected(e)} view={view} query={query} h={h} />
  );
  if (groups) {
    if (!groups.length) {
      return (
        <p className="text-muted-foreground px-2 pt-4 pb-3.5 text-center text-ui">
          Nothing matches “{query.trim()}”.
        </p>
      );
    }
    return (
      <div id={listId} role="listbox" aria-label="Results">
        {groups.map((g) => (
          <Group
            key={g.id}
            id={g.id}
            label={g.settings ? g.label : <Marked text={g.label} query={query} />}
            aside={g.newChat && <span className="font-normal">new chat</span>}
          >
            {g.entries.map(row)}
          </Group>
        ))}
      </div>
    );
  }
  return (
    <div id={listId} role="listbox" aria-label="Models">
      {quick && (
        <Group id={`${listId}-quick`} label="Recent & favorites">
          {quick.map(row)}
          {!hasFavorite && (
            <div className="text-muted-foreground flex items-center gap-1.5 px-2 pt-1 pb-1.5 text-xs">
              <Star aria-hidden className="size-[13px]" />
              Star a model to keep it here ·{" "}
              <kbd className="text-muted-foreground rounded border px-1 font-mono text-2xs leading-4">⌘D</kbd>
            </div>
          )}
        </Group>
      )}
      <Group id={`${listId}-agent`} label={browsed.name}>
        {models.map(row)}
        {note && <p className="text-muted-foreground px-2 py-4 text-center text-xs">{note}</p>}
      </Group>
    </div>
  );
}
