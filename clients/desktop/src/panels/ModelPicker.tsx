import { useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { ChevronDown, Search, Zap } from "lucide-react";
import type { AgentSummary, ChoiceOption, OptionsRequest, SessionMode, SessionOptions } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { rememberModelEffort, rememberModelFast, toggleFavoriteModel } from "@/lib/prefs";
import { usePresence } from "@/lib/presence";
import { hint as shortcutHint } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useOpenSettings } from "@/settings/open";
import { AgentChips } from "./ModelPickerAgents";
import { buildSections, ModelList, type Entry } from "./ModelPickerList";
import { PickerSettings } from "./ModelPickerSettings";
import { thinkingFor } from "./model-picker-state";
import { MODE_ICON, MODE_LABEL } from "./OptionsBar";

/** The label of the current value, or the raw value the agent holds when it no longer lists it. */
function currentLabel(option: ChoiceOption): string {
  return option.values.find((v) => v.value === option.current)?.label ?? (option.current || "Default");
}

const kbd = "text-muted-foreground rounded border px-1 font-mono text-2xs leading-4";
const ring = "focus-visible:ring-ring/50 outline-none focus-visible:ring-2";

const PANEL_WIDTH = 500;

/** Whether the panel hangs from the chip's right edge: the left-aligned one would run past the window. */
export function alignsEnd(chip: { left: number; right: number }, viewport: number): boolean {
  return chip.left + PANEL_WIDTH > viewport && chip.right > viewport - chip.left;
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
 * a row of agent chips, the browsed agent's models, and under a divider
 * Thinking, Fast and Mode. Another agent's model starts that agent in a new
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
  contextSize = null,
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
  /** The context window of the model in use, in tokens, as the agent reported it. */
  contextSize?: number | null;
  /** Lets the composer open and close the panel from its keys. */
  handle?: Ref<{ toggle(): void }>;
}) {
  const hint = disabled && disabledReason ? disabledReason : undefined;
  const { mode, model, effort } = options;
  const fast = options.fast ?? null;
  const [open, setOpen] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);
  const [query, setQuery] = useState("");
  const [view, setView] = useState(agent);
  const [act, setAct] = useState<string | null>(null);
  const [, setFavorites] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const searchEl = useRef<HTMLInputElement>(null);
  const chipEls = useRef<Record<string, HTMLButtonElement | null>>({});
  const openSettings = useOpenSettings();
  const panel = usePresence(open);
  const id = useId();
  const listId = `${id}-list`;

  // The agent in use shows the session's own options.
  const own = agents.find((a) => a.agent === agent);
  const browsable: AgentSummary[] = own
    ? agents.map((a) => (a.agent === agent ? { ...a, options } : a))
    : [
        { agent, name: name ?? agent, available: true, reason: null, support: "supported", adapter: null, options, effort_by_model: {}, commands: null },
        ...agents,
      ];
  const browsed = browsable.find((a) => a.agent === view) ?? browsable.find((a) => a.agent === agent)!;
  const agentName = own?.name ?? name ?? agent;
  const canSwitch = !started && !!onAgent;
  const sections = buildSections(browsable, browsed, query, agent, canSwitch, id, options);
  const entries = sections.groups ? sections.groups.flatMap((g) => g.entries) : sections.models;
  const nav = entries.filter((e) => !e.blocked);
  const isSelected = (e: Entry) =>
    e.setting
      ? e.setting.kind === "mode"
        ? mode?.current === e.setting.value
        : e.setting.kind === "effort"
          ? effort?.current === e.setting.value
          : !!fast
      : e.agent === agent && e.model != null && e.model === model?.current;
  // The highlight stays on its row (a star moves the row, not the highlight); it starts on the model in use.
  const activeId =
    (act && nav.some((e) => e.id === act) ? act : null) ??
    (query.trim() ? null : nav.find((e) => e.kind === "model" && isSelected(e))?.id) ??
    nav[0]?.id ??
    null;
  const active = nav.find((e) => e.id === activeId);

  function close(refocus = false) {
    setOpen(false);
    setQuery("");
    if (refocus) chip.current?.focus();
  }

  function openPanel() {
    if (disabled) return;
    setView(agent);
    setAct(null);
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
      return kind === "effort" ? pickEffort(value) : pickMode(value as SessionMode);
    }
    if (e.agent !== agent) {
      close(true);
      const request: OptionsRequest = e.model ? { model: e.model, ...(e.effort ? { effort: e.effort } : {}) } : {};
      if (e.model && e.fast != null) request.fast = e.fast;
      return onAgent?.(e.agent, request);
    }
    if (!e.model) return close(true);
    close(true);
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

  function pickEffort(value: string) {
    if (model) rememberModelEffort({ agent, model: model.current }, value);
    if (value !== effort?.current) onChange({ effort: value });
  }

  function pickMode(value: SessionMode) {
    if (value !== mode?.current) onChange({ mode: value });
  }

  function onPanelKey(e: KeyboardEvent<HTMLDivElement>) {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Tab") {
      // Tab goes round the panel's controls and stays in it.
      e.preventDefault();
      const order = tabbable(dialog.current);
      const at = order.findIndex((el) => el === document.activeElement);
      order[(at + (e.shiftKey ? -1 : 1) + order.length) % order.length]?.focus();
      return;
    }
    if (mod && (e.key === "[" || e.key === "]")) {
      e.preventDefault();
      return step(e.key === "]" ? 1 : -1);
    }
    if (mod && e.key.toLowerCase() === "d") {
      e.preventDefault();
      if (active) star(active);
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
        if (query) {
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
          className={cn("absolute bottom-full z-20 mb-2", alignEnd ? "right-0" : "left-0")}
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
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-2.5 pb-2">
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
                query={query}
                activeId={activeId}
                contextSize={contextSize}
                inUse={{ agent, model: model?.current ?? null }}
                isSelected={isSelected}
                onHover={(e) => setAct(e.id)}
                onPick={pick}
                onStar={star}
              />
            </div>
            <PickerSettings
              agentName={agentName}
              thinking={thinkingFor(browsable.find((a) => a.agent === agent)!, agentName, model && { value: model.current, label: currentLabel(model) }, effort)}
              effort={effort?.current ?? null}
              fast={fast}
              mode={mode}
              onEffort={pickEffort}
              onFast={toggleFast}
              onMode={pickMode}
            />
            <div className="text-muted-foreground flex items-center gap-3 border-t bg-black/10 px-3 py-2 text-xs">
              {[
                ["↑↓", "move"],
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
        </div>
      )}
    </div>
  );
}
