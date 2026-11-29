import { useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Check, ChevronDown, ChevronRight, Search, Zap } from "lucide-react";
import type { AgentSummary, ChoiceOption, OptionsRequest, SessionMode, SessionOptions } from "@zwiim/sdk";
import { AgentIcon, agentBrand } from "@/components/AgentIcon";
import { rememberModelEffort, rememberModelFast, rememberRecentModel, toggleFavoriteModel } from "@/lib/prefs";
import { usePresence } from "@/lib/presence";
import { hint as shortcutHint } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useOpenSettings } from "@/settings/open";
import { AgentChips } from "./ModelPickerAgents";
import { buildSections, ModelList, type Entry } from "./ModelPickerList";
import { MODE_HINT, MODE_ICON, MODE_LABEL } from "./OptionsBar";

type Side = "effort" | "mode";

/** The label of the current value, or the raw value the agent holds when it no longer lists it. */
function currentLabel(option: ChoiceOption): string {
  return option.values.find((v) => v.value === option.current)?.label ?? (option.current || "Default");
}

/** Moves focus to the next or previous of `items`, wrapping. */
function rove(items: HTMLElement[], down: boolean) {
  const at = items.findIndex((el) => el === document.activeElement);
  const n = items.length;
  if (n) items[(at + (down ? 1 : n - 1) + (at < 0 && !down ? 1 : 0)) % n]?.focus();
}

const kbd = "text-muted-foreground rounded border px-1 font-mono text-2xs leading-4";
const ring = "focus-visible:ring-ring/50 outline-none focus-visible:ring-2";

const PANEL_WIDTH = 500;
/** The panel and its side list (220px) with the gap between them. */
const PANEL_WITH_SIDE = PANEL_WIDTH + 6 + 220;

/** Whether the panel hangs from the chip's right edge: the left-aligned one would run past the window. */
export function alignsEnd(chip: { left: number; right: number }, viewport: number): boolean {
  return chip.left + PANEL_WITH_SIDE > viewport && chip.right > viewport - chip.left;
}

/** The controls in `root` that Tab reaches, in order. */
function tabbable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>("input, button, [tabindex]")].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
  );
}

/**
 * The composer's agent, model, effort, fast mode and mode, as one chip that
 * opens a panel: a search over every agent's models and the chat's settings,
 * a row of agent chips, the browsed agent's models, Effort and Mode side
 * lists and a Fast switch. Another agent's model starts that agent in a new
 * session, or moves a fork that has not run yet.
 */
export function ModelPicker({
  agents,
  agent,
  options,
  started,
  name,
  disabled,
  disabledReason,
  onChange,
  onAgent,
  handle,
}: {
  agents: AgentSummary[];
  agent: string;
  /** The agent's name when `agents` does not list it (an experimental one). */
  name?: string;
  options: SessionOptions;
  started: boolean;
  disabled: boolean;
  disabledReason?: string | null;
  onChange(request: OptionsRequest): void;
  onAgent?(agent: string, request: OptionsRequest): void;
  /** Lets the composer open and close the panel from its keys. */
  handle?: Ref<{ toggle(): void }>;
}) {
  const hint = disabled && disabledReason ? disabledReason : undefined;
  const { mode, model, effort } = options;
  const fast = options.fast ?? null;
  const fastEl = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);
  const [side, setSide] = useState<Side | null>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState(agent);
  const [act, setAct] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [, setFavorites] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const searchEl = useRef<HTMLInputElement>(null);
  const chipEls = useRef<Record<string, HTMLButtonElement | null>>({});
  const openSettings = useOpenSettings();
  const rowEls = useRef<Partial<Record<Side, HTMLElement | null>>>({});
  const sideEl = useRef<HTMLDivElement>(null);
  const focusSide = useRef(false);
  const panel = usePresence(open);
  const id = useId();
  const listId = `${id}-list`;

  // The agent in use shows the session's own options.
  const own = agents.find((a) => a.agent === agent);
  const browsable: AgentSummary[] = own
    ? agents.map((a) => (a.agent === agent ? { ...a, options } : a))
    : [
        { agent, name: agent, available: true, reason: null, support: "supported", adapter: null, options, effort_by_model: {}, commands: null },
        ...agents,
      ];
  const browsed = browsable.find((a) => a.agent === view) ?? browsable.find((a) => a.agent === agent)!;
  const agentName = own?.name ?? name ?? agent;
  const canSwitch = !started && !!onAgent;
  const sections = buildSections(browsable, browsed, query, expanded.includes(browsed.agent), agent, canSwitch, id, options);
  const entries = sections.groups ? sections.groups.flatMap((g) => g.entries) : [...(sections.quick ?? []), ...sections.models];
  const nav = entries.filter((e) => !e.blocked);
  const isSelected = (e: Entry) =>
    e.setting
      ? e.setting.kind === "mode"
        ? mode?.current === e.setting.value
        : e.setting.kind === "effort"
          ? effort?.current === e.setting.value
          : !!fast
      : e.agent === agent && e.model != null && e.model === model?.current;
  // When the highlighted row disappears (a star moved it), stay on the same model, else the same place.
  const actAt = useRef(0);
  const gone = act && !nav.some((e) => e.id === act);
  const activeId =
    (act && !gone ? act : null) ??
    (gone ? nav.find((e) => e.id === act.replace("-q:", "-m:"))?.id : null) ??
    (gone ? nav[Math.min(actAt.current, nav.length - 1)]?.id : null) ??
    (query.trim() ? null : nav.find((e) => e.kind === "model" && isSelected(e))?.id) ??
    nav[0]?.id ??
    null;
  const active = nav.find((e) => e.id === activeId);
  actAt.current = Math.max(0, nav.findIndex((e) => e.id === activeId));

  const effortOff = !effort || effort.values.length === 0;
  const modeOff = !mode || mode.available.length === 0;

  function close(refocus = false) {
    setOpen(false);
    setSide(null);
    setQuery("");
    if (refocus) chip.current?.focus();
  }

  function openPanel() {
    if (disabled) return;
    setView(agent);
    setAct(null);
    setExpanded([]);
    const rect = chip.current?.getBoundingClientRect();
    setAlignEnd(!!rect && alignsEnd(rect, window.innerWidth));
    setOpen(true);
  }

  useImperativeHandle(handle, () => ({ toggle: () => (open ? close(true) : openPanel()) }));

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useEffect(() => {
    if (disabled && open) close(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  useEffect(() => {
    if (open) searchEl.current?.focus();
  }, [open]);

  function focusIntoSide() {
    const el = sideEl.current;
    (el?.querySelector<HTMLElement>('[aria-checked="true"]') ?? el?.querySelector<HTMLElement>('[role="menuitemradio"]'))?.focus();
  }

  useEffect(() => {
    if (side && focusSide.current) focusIntoSide();
  }, [side]);

  function openSide(key: Side, focus: boolean) {
    if (key === "effort" ? effortOff : modeOff) return;
    if (side === key) {
      if (focus) focusIntoSide();
      return;
    }
    focusSide.current = focus;
    setSide(key);
  }

  function closeSide() {
    const key = side;
    setSide(null);
    if (key) rowEls.current[key]?.focus();
  }

  function browse(next: string) {
    setView(next);
    setAct(null);
  }

  function step(by: 1 | -1) {
    const i = browsable.findIndex((a) => a.agent === browsed.agent);
    browse(browsable[(i + by + browsable.length) % browsable.length].agent);
  }

  function pick(e: Entry) {
    if (e.blocked) return;
    // A setting found by search changes in place; the panel stays.
    if (e.setting) {
      const { kind, value } = e.setting;
      if (kind === "fast") return toggleFast();
      if (kind === "effort") {
        if (model) rememberModelEffort({ agent, model: model.current }, value);
        if (value !== effort?.current) onChange({ effort: value });
      } else if (value !== mode?.current) onChange({ mode: value as SessionMode });
      return;
    }
    if (e.kind === "more") return setExpanded((x) => [...x, e.agent]);
    if (e.agent !== agent) {
      close(true);
      if (e.model) rememberRecentModel({ agent: e.agent, model: e.model }, e.effort);
      const request: OptionsRequest = e.model ? { model: e.model, ...(e.effort ? { effort: e.effort } : {}) } : {};
      if (e.model && e.fast != null) request.fast = e.fast;
      return onAgent?.(e.agent, request);
    }
    if (!e.model) return close(true);
    close(true);
    rememberRecentModel({ agent, model: e.model }, e.effort);
    const request: OptionsRequest = {};
    if (e.model !== model?.current) request.model = e.model;
    if (e.send && (request.model || e.send !== effort?.current)) request.effort = e.send;
    // A new session's earlier effort pick must not outlive the model it was for:
    // send the effort the row shows (none, clearing the pick, when it has none).
    if (!started && request.model) request.effort = e.effort ?? undefined;
    // Fast mode belongs to the model: a new model runs it as last chosen there.
    if (request.model) request.fast = e.fast ?? undefined;
    if (request.model || request.effort) onChange(request);
  }

  function star(e: Entry) {
    if (!e.model) return;
    toggleFavoriteModel({ agent: e.agent, model: e.model });
    setAct(e.id);
    setFavorites((n) => n + 1);
  }

  function toggleFast() {
    if (fast == null) return;
    if (model) rememberModelFast({ agent, model: model.current }, !fast);
    onChange({ fast: !fast });
  }

  function pickSide(key: Side, value: string) {
    if (key === "effort") {
      if (model) rememberModelEffort({ agent, model: model.current }, value);
      if (value !== effort?.current) onChange({ effort: value });
    } else if (value !== mode?.current) {
      onChange({ mode: value as SessionMode });
    }
    closeSide();
  }

  function onPanelKey(e: KeyboardEvent<HTMLDivElement>) {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Tab") {
      // Tab goes round the panel's controls and stays in it.
      e.preventDefault();
      if (side) return closeSide();
      const order = tabbable(dialog.current);
      const at = order.findIndex((el) => el === document.activeElement);
      order[(at + (e.shiftKey ? -1 : 1) + order.length) % order.length]?.focus();
      return;
    }
    if (side && sideEl.current?.contains(e.target as Node)) return;
    if (mod && (e.key === "[" || e.key === "]")) {
      e.preventDefault();
      return step(e.key === "]" ? 1 : -1);
    }
    if (mod && e.key.toLowerCase() === "d") {
      e.preventDefault();
      if (active) star(active);
      return;
    }
    if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const row = sections.quick?.[Number(e.key) - 1];
      if (row) pick(row);
      return;
    }
    if (e.target !== searchEl.current) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const at = nav.findIndex((x) => x.id === activeId);
      const next = nav[(at + (e.key === "ArrowDown" ? 1 : -1) + nav.length) % nav.length];
      if (next) setAct(next.id);
      document.getElementById(next?.id ?? "")?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Enter") {
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (active) pick(active);
    }
  }

  const unattended = mode?.current === "unattended";
  const ModeIcon = mode ? MODE_ICON[mode.current] : null;
  const chipLabel = [
    mode && `${MODE_LABEL[mode.current]} mode`,
    agentName,
    model && currentLabel(model),
    effort && `${currentLabel(effort)} effort`,
    fast && "fast",
  ]
    .filter(Boolean)
    .join(", ");

  const optionRow = (key: Side, label: string, value: string, off: boolean) => (
    <button
      ref={(el) => {
        rowEls.current[key] = el;
      }}
      type="button"
      aria-label={`${label}: ${value}`}
      aria-haspopup="menu"
      aria-expanded={side === key}
      aria-disabled={off || undefined}
      tabIndex={off ? -1 : 0}
      onClick={() => openSide(key, true)}
      onPointerEnter={() => openSide(key, false)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowRight") return;
        e.preventDefault();
        openSide(key, true);
      }}
      className={cn(
        ring,
        "flex h-[38px] w-full items-center gap-2.5 border-t px-3 text-left text-ui focus-visible:ring-inset",
        off ? "text-faint cursor-default" : "hover:bg-muted",
        side === key && "bg-muted",
      )}
    >
      {label}
      <span className={cn("ml-auto flex items-center gap-1.5 font-mono text-xs", off ? "text-faint" : "text-muted-foreground")}>
        {value}
        {!off && <ChevronRight aria-hidden className="text-faint size-[13px]" />}
      </span>
    </button>
  );

  const sideItem = "hover:bg-muted focus-visible:bg-muted flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left outline-none";

  return (
    <div
      ref={root}
      className="relative min-w-0"
      title={hint}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.preventDefault();
        e.stopPropagation();
        // Esc clears the search first, then closes.
        if (side) closeSide();
        else if (query) {
          setQuery("");
          setAct(null);
          searchEl.current?.focus();
        } else close(true);
      }}
    >
      <button
        ref={chip}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-disabled={disabled || undefined}
        aria-label={chipLabel}
        title={hint ?? `Agent, model, effort and mode (${shortcutHint("model-picker")})`}
        onClick={() => (open ? close() : openPanel())}
        className={cn(
          ring,
          "flex h-7 max-w-full min-w-0 items-center gap-2 rounded-lg pr-2 pl-1 text-xs transition-colors duration-120",
          disabled ? "cursor-default opacity-55" : "hover:bg-secondary",
          open && "bg-secondary",
        )}
      >
        {mode && ModeIcon && (
          <span
            className={cn(
              "flex h-[22px] shrink-0 items-center gap-1 rounded-md px-2 text-2xs font-medium",
              unattended ? "bg-brand-soft text-brand" : "bg-background text-muted-foreground",
            )}
          >
            <ModeIcon aria-hidden className="size-[11px]" />
            {MODE_LABEL[mode.current]}
          </span>
        )}
        <AgentIcon agent={agent} name={agentName} size={18} />
        {model && <span className="truncate font-mono">{currentLabel(model)}</span>}
        {effort && <span className="text-muted-foreground shrink-0">{currentLabel(effort)}</span>}
        {fast && <Zap aria-hidden className="text-brand size-3 shrink-0 fill-current" />}
        <ChevronDown aria-hidden className="text-faint size-[13px] shrink-0" />
      </button>
      {hint && <span className="sr-only">{hint}</span>}
      {panel.mounted && (
        <div
          className={cn("absolute bottom-full z-20 mb-2 flex items-end gap-1.5", alignEnd ? "right-0 flex-row-reverse" : "left-0")}
          aria-hidden={!open || undefined}
          inert={!open}
        >
          <div
            ref={dialog}
            role="dialog"
            aria-label="Agent, model and mode"
            data-state={panel.state}
            onKeyDown={onPanelKey}
            className={cn(
              "bg-popover text-popover-foreground presence-pop shadow-pop flex max-h-[min(640px,100vh-160px)] w-[500px] flex-col overflow-hidden rounded-xl border",
              alignEnd ? "origin-bottom-right" : "origin-bottom-left",
            )}
            data-align={alignEnd ? "end" : "start"}
          >
            <div className="text-muted-foreground flex h-[42px] shrink-0 items-center gap-2 border-b pr-3.5 pl-5">
              <Search aria-hidden className="size-4 shrink-0" />
              <input
                ref={searchEl}
                role="combobox"
                aria-label="Search models, agents and settings"
                aria-expanded
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={activeId ?? undefined}
                autoComplete="off"
                spellCheck={false}
                placeholder="Search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setAct(null);
                }}
                className="text-foreground placeholder:text-faint text-sm min-w-0 flex-1 bg-transparent outline-none"
              />
            </div>
            <div
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-2.5 pb-2"
              onPointerEnter={() => {
                if (side && !sideEl.current?.contains(document.activeElement)) setSide(null);
              }}
            >
              {!query.trim() && (
                <AgentChips
                  agents={browsable}
                  view={browsed.agent}
                  inUse={agent}
                  chipEls={chipEls}
                  onSelect={(a) => {
                    browse(a);
                    searchEl.current?.focus();
                  }}
                  onManage={
                    openSettings
                      ? () => {
                          close();
                          openSettings({ tab: "agents" });
                        }
                      : undefined
                  }
                />
              )}
              <ModelList
                sections={sections}
                listId={listId}
                view={browsed.agent}
                query={query}
                activeId={activeId}
                isSelected={isSelected}
                onHover={(e) => setAct(e.id)}
                onPick={pick}
                onStar={star}
              />
            </div>
            {optionRow("effort", "Effort", effortOff ? "not offered" : currentLabel(effort!), effortOff)}
            {optionRow("mode", "Mode", mode ? MODE_LABEL[mode.current] : "not offered", modeOff)}
            {fast != null && (
              <button
                ref={fastEl}
                type="button"
                role="switch"
                aria-checked={fast}
                aria-label="Fast"
                aria-description="2x speed, more usage"
                onClick={toggleFast}
                onPointerEnter={() => side && setSide(null)}
                className={cn(ring, "hover:bg-muted flex h-[38px] w-full items-center gap-2.5 border-t px-3 text-left text-ui focus-visible:ring-inset")}
              >
                Fast
                <span className="text-muted-foreground text-xs">2x speed · more usage</span>
                <span
                  aria-hidden
                  className={cn(
                    "ml-auto flex h-4 w-7 items-center rounded-full p-0.5 transition-colors duration-120",
                    fast ? "bg-brand justify-end" : "bg-secondary justify-start",
                  )}
                >
                  <span className="bg-background size-3 rounded-full" />
                </span>
              </button>
            )}
            <div className="text-muted-foreground flex items-center gap-3 border-t bg-black/10 px-3 py-2 text-xs">
              {[
                ["↑↓", "move"],
                ["→", "open"],
                ["↵", "pick"],
                ["⌘[ ]", "agent"],
                ["⌘D", "favorite"],
              ].map(([k, label]) => (
                <span key={k} className="flex items-center gap-1">
                  <kbd className={kbd}>{k}</kbd>
                  {label}
                </span>
              ))}
              <kbd className={cn(kbd, "ml-auto")}>esc</kbd>
            </div>
          </div>
          {open && side && (
            <div
              ref={sideEl}
              role="menu"
              aria-label={side === "effort" ? "Effort" : "Mode"}
              className="bg-popover text-popover-foreground shadow-pop w-[220px] rounded-xl border p-1.5"
              // Its foot sits by its row: the footer is 33px, a row 38px.
              style={{ marginBottom: (side === "effort" ? 65 : 27) + (fast != null ? 38 : 0) }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  e.stopPropagation();
                  rove([...(sideEl.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])], e.key === "ArrowDown");
                } else if (e.key === "Escape" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  e.stopPropagation();
                  closeSide();
                }
              }}
            >
              <div className="text-muted-foreground px-2.5 pt-1.5 pb-1 text-2xs font-semibold tracking-[.06em] uppercase">
                {side === "effort" ? `Effort · ${model ? currentLabel(model) : ""}` : `Mode · ${agentBrand(agent, agentName).short}`}
              </div>
              {side === "effort" &&
                effort?.values.map((v) => (
                  <button
                    key={v.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={effort.current === v.value}
                    aria-label={v.label}
                    title={v.description ?? undefined}
                    className={cn(sideItem, "text-ui")}
                    onClick={() => pickSide("effort", v.value)}
                  >
                    <span className="flex-1">{v.label}</span>
                    {effort.current === v.value && <Check aria-hidden className="text-brand size-4" />}
                  </button>
                ))}
              {side === "mode" &&
                mode?.available.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="menuitemradio"
                    aria-checked={mode.current === m}
                    aria-label={MODE_LABEL[m]}
                    title={m === mode.current && mode.label ? `${MODE_HINT[m]} (${mode.label})` : undefined}
                    className={sideItem}
                    onClick={() => pickSide("mode", m)}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className={cn("text-ui", m === "unattended" && "text-brand")}>{MODE_LABEL[m]}</span>
                      <span className="text-muted-foreground text-xs">{MODE_HINT[m]}</span>
                    </span>
                    {mode.current === m && <Check aria-hidden className="text-brand size-4 shrink-0" />}
                  </button>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
