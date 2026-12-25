import { memo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Check, Star } from "lucide-react";
import { effortFor, type AgentSummary, type SessionOptions } from "@zwiim/sdk";
import { AgentIcon, agentBrand } from "@/components/AgentIcon";
import { Tooltip } from "@/components/ui/tooltip";
import { favoriteModels, modelEffort } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { reasonText } from "./ModelPickerAgents";
import { contextText, matchRange, modelRows, searchGroups, settingRows, type ModelRow, type SettingRow } from "./model-picker-state";

/** One row of the picker's list: a model, the agent itself (models not learned yet), or a setting. */
export interface Entry {
  id: string;
  kind: "model" | "agent" | "setting";
  agent: string;
  agentName: string;
  model: string | null;
  label: string;
  description: string | null;
  /** The effort a pick of the model runs at: the one in effect, else remembered, else the model's own. */
  effort: string | null;
  /** That effort's name, shown after the model's. */
  effortLabel: string | null;
  /** The effort a same-agent pick sends: one remembered for the model and still offered. */
  send: string | null;
  /** Whether a pick turns fast mode on; null where the model offers none. */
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
  browsed: AgentSummary;
  /** The browsed agent's models, favorites first. */
  models: Entry[];
  /** Search results; null while not searching. */
  groups: ResultGroup[] | null;
  note: string | null;
}

export function buildSections(
  agents: AgentSummary[],
  browsed: AgentSummary,
  query: string,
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
  // The model in effect runs at the effort it has now, not a remembered or default one.
  const using = agents.find((a) => a.agent === inUse)?.options;
  const inEffect = (agent: string, model: string) => agent === inUse && !!using?.effort && model === using.model?.current;
  const effortOf = (agent: string, model: string, shown: string | null) =>
    inEffect(agent, model) ? using!.effort!.current : shown;
  const fastOf = (agent: string, model: string, shown: boolean | null) =>
    agent === inUse && model === using?.model?.current && using?.fast != null ? using.fast : shown;
  const favorites = favoriteModels();
  const isFavorite = (agent: string, model: string) => favorites.some((f) => f.agent === agent && f.model === model);

  const effortName = (owner: AgentSummary, model: string, value: string | null) =>
    value ? (effortFor(owner, model)?.values.find((v) => v.value === value)?.label ?? value) : null;

  const base = {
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
      effortLabel: effortName(owner, r.value, effort),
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
    id: `${idPrefix}-a:${owner.agent}`,
    kind: "agent",
    agent: owner.agent,
    agentName: owner.name,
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
      entries: g.agent.options ? favoritesFirst(g.rows.map((r) => modelEntry(g.agent, r))) : [learningEntry(g.agent)],
    }));
    const settings = settingRows(options, query).map(
      (r): Entry => ({
        ...base,
        id: `${idPrefix}-s:${r.kind}/${r.value}`,
        kind: "setting",
        agent: inUse,
        agentName: "",
        model: null,
        label: r.label,
        description: r.description,
        setting: r,
      }),
    );
    if (settings.length) groups.push({ id: `${idPrefix}-g:settings`, label: "Settings", newChat: false, settings: true, entries: settings });
    return { browsed, models: [], groups, note: null };
  }

  if (!browsed.available) return { browsed, models: [], groups: null, note: `${browsed.name} — ${reasonText(browsed.reason)}` };
  if (!browsed.options) return { browsed, models: [learningEntry(browsed)], groups: null, note: null };
  const models = favoritesFirst(modelRows(browsed, "").map((r) => modelEntry(browsed, r)));
  return { browsed, models, groups: null, note: null };
}

/** Favorites first; otherwise the agent's own order. */
function favoritesFirst(entries: Entry[]): Entry[] {
  return [...entries.filter((e) => e.favorite), ...entries.filter((e) => !e.favorite)];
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
    <div role="group" aria-labelledby={id} className="flex flex-col">
      <div id={id} role="presentation" className="text-muted-foreground flex items-baseline gap-1.5 px-2 pt-2.5 pb-0.5 text-2xs font-medium">
        {label}
        {aside}
      </div>
      {children}
    </div>
  );
}

const SETTING_KIND = { mode: "Mode", plan: "Mode", effort: "Thinking", fast: "Speed" } as const;

type Handlers = { onHover(e: Entry): void; onPick(e: Entry): void; onStar(e: Entry): void };

const keyRing = "ring-brand ring-[1.5px] ring-inset";

/**
 * One row of the panel's row system (`picker-row`, as its settings): a model is its agent's icon, its name, the
 * effort a pick runs at in muted text, and in the trailing slot ★ and ✓; what it is for goes in its tooltip.
 * Re-renders only when its own row changes, so hovering never rebuilds the rows under the pointer.
 * `active` is the highlighted row (`aria-selected`); `selected` the model in use (✓) or a setting
 * that is on. Hover only moves the highlight.
 */
const Row = memo(
  function Row({
    e,
    active,
    selected,
    picked,
    ring,
    query,
    context,
    h,
  }: {
    e: Entry;
    active: boolean;
    /** Ring the highlight: it was moved with the arrows. */
    ring: boolean;
    selected: boolean;
    /** The ✓ marks the model picked for a new chat, not the one in use. */
    picked: boolean;
    query: string;
    /** The model in use's context window, as the agent reported it. */
    context: string | null;
    h: MutableRefObject<Handlers>;
  }) {
    const nameEl = useRef<HTMLSpanElement>(null);
    /** Whether the row cuts its name off, measured as the pointer comes in: then the tooltip has it. */
    const [cut, setCut] = useState(false);
    const measure = () => {
      const n = nameEl.current;
      setCut(!!n && n.scrollWidth > n.clientWidth);
    };
    const check = <Check aria-hidden className={cn("text-brand size-3.5 shrink-0", !selected && "invisible")} />;
    if (e.setting) {
      const kind = SETTING_KIND[e.setting.kind];
      return (
        <div
          id={e.id}
          role="option"
          aria-selected={active}
          aria-label={`${kind}: ${e.label}${e.description ? `, ${e.description}` : ""}${selected ? ", on" : ""}`}
          onPointerMove={() => !active && h.current.onHover(e)}
          onClick={() => h.current.onPick(e)}
          className={cn("picker-row hover:bg-muted", active && "bg-muted", active && ring && keyRing)}
        >
          <span className="text-muted-foreground w-14 shrink-0 text-2xs">{kind}</span>
          <span className="text-foreground shrink-0 font-medium">
            <Marked text={e.label} query={query} />
          </span>
          <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
            {e.description && <Marked text={e.description} query={query} />}
          </span>
          <span className="picker-trail shrink-0">{check}</span>
        </div>
      );
    }
    const label =
      e.kind === "agent"
        ? `${e.label}, ${e.description}`
        : `${e.label}${e.effortLabel ? `, ${e.effortLabel} effort` : ""}${e.description ? `, ${e.description}` : ""}${selected ? (picked ? ", picked" : ", in use") : ""}${e.favorite ? ", favorite" : ""}`;
    const description =
      e.blocked ??
      (e.kind === "model" ? `Press Command D to ${e.favorite ? "remove from" : "add to"} favorites` : undefined);
    // Muted after the name: why it can't be picked, that its models are still coming, or the effort it runs at.
    const aside = e.blocked ?? (e.kind === "agent" ? e.description : e.effortLabel);
    const option = (
      <div
        id={e.id}
        role="option"
        aria-selected={active}
        aria-disabled={e.blocked ? true : undefined}
        aria-label={label}
        aria-description={description}
        onPointerEnter={measure}
        onPointerMove={() => !active && h.current.onHover(e)}
        onClick={() => !e.blocked && h.current.onPick(e)}
        className={cn(
          "picker-row group/row",
          e.blocked ? "opacity-50" : "hover:bg-muted",
          active && !e.blocked && "bg-muted",
          active && ring && keyRing,
        )}
      >
        <AgentIcon agent={e.agent} name={e.agentName} size={16} />
        <span ref={nameEl} className="text-foreground min-w-0 truncate font-medium">
          <Marked text={e.label} query={query} />
        </span>
        {aside && <span className={cn("text-muted-foreground min-w-0 text-xs", e.blocked || e.kind === "agent" ? "truncate" : "shrink-0")}>{aside}</span>}
        <span className="picker-trail shrink-0">
          {e.kind === "model" && (
            <span
              aria-hidden
              data-star
              onClick={(ev) => {
                ev.stopPropagation();
                h.current.onStar(e);
              }}
              className={cn(
                "grid size-3.5 shrink-0 place-items-center",
                e.favorite ? "text-muted-foreground" : "group-hover/row:text-faint text-transparent",
                active && !e.favorite && "text-faint",
              )}
            >
              <Star className={cn("size-[13px]", e.favorite && "fill-current")} />
            </span>
          )}
          {check}
        </span>
      </div>
    );
    if (e.kind !== "model") return option;
    // What the row does not show: what the model is for, a name it cuts off, and the context window.
    const tip = [[cut && e.label, e.description].filter(Boolean).join(" — "), context && `${context} context`]
      .filter(Boolean)
      .join(" · ");
    return (
      <Tooltip content={tip} side="right" className="flex w-full">
        {option}
      </Tooltip>
    );
  },
  (a, b) =>
    a.active === b.active &&
    a.selected === b.selected &&
    a.picked === b.picked &&
    a.ring === b.ring &&
    a.query === b.query &&
    a.context === b.context &&
    a.e.id === b.e.id &&
    a.e.label === b.e.label &&
    a.e.description === b.e.description &&
    a.e.effort === b.e.effort &&
    a.e.effortLabel === b.e.effortLabel &&
    a.e.send === b.e.send &&
    a.e.fast === b.e.fast &&
    a.e.favorite === b.e.favorite &&
    a.e.blocked === b.e.blocked,
);

export function ModelList({
  sections,
  listId,
  query,
  activeId,
  keyed,
  contextSize,
  inUse,
  isSelected,
  onHover,
  onPick,
  onStar,
}: {
  sections: Sections;
  listId: string;
  query: string;
  activeId: string | null;
  /** The highlight was moved with the arrows: it shows a ring. */
  keyed: boolean;
  /** The context window of the model in use, in tokens; null where not reported. */
  contextSize: number | null;
  /** The agent and model in use. */
  inUse: { agent: string; model: string | null };
  isSelected(e: Entry): boolean;
  onHover(e: Entry): void;
  onPick(e: Entry): void;
  onStar(e: Entry): void;
}) {
  const { browsed, models, groups, note } = sections;
  const h = useRef<Handlers>({ onHover, onPick, onStar });
  h.current = { onHover, onPick, onStar };
  const render = (e: Entry) => (
    <Row
      key={e.id}
      e={e}
      active={e.id === activeId}
      selected={isSelected(e)}
      picked={e.agent !== inUse.agent}
      ring={keyed}
      query={query}
      context={contextSize != null && e.agent === inUse.agent && e.model === inUse.model ? contextText(contextSize) : null}
      h={h}
    />
  );
  if (groups) {
    if (!groups.length) {
      // Still a listbox, empty, so the combobox's aria-controls points at something.
      return (
        <div id={listId} role="listbox" aria-label="Results">
          <p className="text-muted-foreground px-2 pt-4 pb-3.5 text-center text-ui">Nothing matches “{query.trim()}”.</p>
        </div>
      );
    }
    return (
      <div id={listId} role="listbox" aria-label="Results" className="flex flex-col">
        {groups.map((g) => (
          <Group
            key={g.id}
            id={g.id}
            label={g.settings ? g.label : <Marked text={g.label} query={query} />}
            aside={g.newChat && <span className="font-normal">new chat</span>}
          >
            {g.entries.map(render)}
          </Group>
        ))}
      </div>
    );
  }
  return (
    <div id={listId} role="listbox" aria-label={`${browsed.name} models`} className="flex flex-col">
      {models.map(render)}
      {note && <p className="text-muted-foreground px-2 py-4 text-center text-xs">{note}</p>}
    </div>
  );
}
