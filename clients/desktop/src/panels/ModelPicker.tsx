import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from "react";
import { ChevronDown, Search, Zap } from "lucide-react";
import { currentMode, isFullAccess, MODE_KIND, type AgentSummary, type ChoiceOption, type OptionsRequest, type SessionOptions } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { rememberModelEffort, rememberModelFast, toggleFavoriteModel } from "@/lib/prefs";
import { usePresence } from "@/lib/presence";
import { hint as shortcutHint } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useOpenAgents } from "@/panels/agents/open";
import { AgentChips } from "./ModelPickerAgents";
import { buildSections, ModelList, type Entry } from "./ModelPickerList";
import { PickerSettings, type Leave } from "./ModelPickerSettings";
import { newChatFor, thinkingFor, type Draft } from "./model-picker-state";
import { modeIcon } from "./OptionsBar";

/** The label of the current value, or the raw value the agent holds when it no longer lists it. */
function currentLabel(option: ChoiceOption): string {
  return option.values.find((v) => v.value === option.current)?.label ?? (option.current || "Default");
}

const ring = "focus-visible:ring-ring/50 outline-none focus-visible:ring-2";

const PANEL_WIDTH = 500;
/** The close (DESIGN.md "Motion"): a 150ms fade and scale to .99 toward the chip. It opens at once. */
const EXIT_MS = 150;
/** How long typing pauses before the result count is announced. */
const COUNT_DELAY_MS = 300;

/** The fade on whichever scroll edge of the model list has more (24px), so a cut-off row reads as more to scroll. */
const LIST_FADE = {
  top: "linear-gradient(to bottom, transparent, #000 24px)",
  bottom: "linear-gradient(to top, transparent, #000 24px)",
  both: "linear-gradient(to bottom, transparent, #000 24px, #000 calc(100% - 24px), transparent)",
};

/** Space kept between the chip and the panel, and between the panel and the window's edge. */
const GAP = 8;
const EDGE = 8;
/** Room above the chip that is enough to open upward, as the composer does, even with more below. */
const ROOM = 320;

/** Inside a dialog, the tallest the panel grows: about eight models with search and settings. */
const DIALOG_MAX = 420;
/** The least room in a dialog that still shows search, settings and about three models. */
const DIALOG_MIN = 300;

/**
 * Where the panel opens against the chip (viewport coordinates): above it, as from the composer, unless
 * the room there is short and there is more below (a chip high on screen); never taller than the
 * room on that side, so search and settings stay on screen and the list scrolls inside. Given a
 * `bound` (a dialog's body, under its header), the room is the dialog's, not the window's, so the
 * panel never leaves the dialog or covers its header; a dialog too short to show any models (an
 * empty New worktree) lends the window's room instead.
 */
export function panelPlace(
  chip: { top: number; bottom: number },
  viewport: number,
  bound?: { top: number; bottom?: number },
): { up: boolean; maxHeight: number } {
  const room = (b?: { top: number; bottom?: number }) => ({
    above: b ? chip.top - b.top - GAP : chip.top - GAP - EDGE,
    below: b ? (b.bottom ?? viewport) - chip.bottom - GAP : viewport - chip.bottom - GAP - EDGE,
  });
  let { above, below } = room(bound);
  if (bound && Math.max(above, below) < DIALOG_MIN) ({ above, below } = room());
  const up = above >= ROOM || above >= below;
  const most = bound ? DIALOG_MAX : Math.min(640, viewport - 160);
  return { up, maxHeight: Math.max(0, Math.min(most, up ? above : below)) };
}

/** The room a chip inside a dialog may use: the dialog's box under its header (`data-dialog-header`). */
export function dialogBound(chip: HTMLElement): { top: number; bottom: number } | undefined {
  const dialog = chip.closest<HTMLElement>('[aria-modal="true"]');
  if (!dialog) return undefined;
  const box = dialog.getBoundingClientRect();
  const header = dialog.querySelector<HTMLElement>("[data-dialog-header]")?.getBoundingClientRect();
  return { top: header ? header.bottom : box.top, bottom: box.bottom };
}

/** Whether the panel hangs from the chip's right edge: the left-aligned one would run past `right` (the column's
 *  or the window's edge), and there is more room to the left of the chip's right edge, back to `left`. */
export function alignsEnd(chip: { left: number; right: number }, right: number, left = 0): boolean {
  return chip.left + PANEL_WIDTH > right && chip.right - left > right - chip.left;
}

/**
 * The edges the panel stays within: the chat column's, so it never runs under the panel beside it (which paints
 * over it), or the window's where the chip is in no column (a dialog).
 */
export function panelBounds(chip: HTMLElement): { left: number; right: number } {
  const column = chip.closest<HTMLElement>("[data-shell-center]");
  if (!column || chip.closest('[aria-modal="true"]')) return { left: 0, right: window.innerWidth };
  const box = column.getBoundingClientRect();
  return { left: box.left, right: box.right };
}

/** The controls in `root` that Tab reaches, in order. */
function tabbable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>("input, button, select, [tabindex]")].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
  );
}

const PLANNING = { label: "Plan", kind: MODE_KIND.plan };

/**
 * The composer's agent, model, effort, fast mode and mode, as one chip that
 * opens a panel: a search over every agent's models and the chat's settings,
 * a row of agent chips, the browsed agent's models, and under a divider the
 * settings, one row each (Thinking, Mode and Speed open side menus; Fast and
 * Plan mode are switches). While another agent is browsed, the settings are
 * the ones a chat with it would start with. Picking its model starts that
 * agent (`onAgent`) in a session that has not run, or, in one that has, asks
 * in place and then opens a new chat with it (`onNewChat`); this one stays.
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
  onNewChat,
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
  /** Before the session has run: moves it to another agent. */
  onAgent?(agent: string, request: OptionsRequest): void;
  /** Once it has run: opens a new chat with another agent, started with `request`. */
  onNewChat?(agent: string, request: OptionsRequest): void;
  /** The context window of the model in use, in tokens, as the agent reported it. */
  contextSize?: number | null;
  /** Lets the composer open and close the panel from its keys. */
  handle?: Ref<{ toggle(): void }>;
}) {
  const hint = disabled && disabledReason ? disabledReason : undefined;
  const { model, effort } = options;
  const modes = options.modes ?? null;
  const plan = options.plan ?? null;
  const fast = options.fast ?? null;
  const speed = options.speed ?? null;
  /** A speed other than the agent's default (its first) is named in the chip. */
  const shownSpeed = speed && speed.current !== speed.values[0]?.value ? currentLabel(speed) : null;
  const [open, setOpen] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);
  /** Narrower than its 500px where its column is (null: the full width). */
  const [maxWidth, setMaxWidth] = useState<number | null>(null);
  const [place, setPlace] = useState<{ up: boolean; maxHeight: number } | null>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState(agent);
  const [act, setAct] = useState<string | null>(null);
  /** What was set while viewing another agent, for a chat with it. */
  const [draft, setDraft] = useState<Draft>({});
  /** A model of another agent was picked: ask before the new chat. */
  const [asking, setAsking] = useState(false);
  /** The highlight ring shows only once the arrows have moved it. */
  const [keyed, setKeyed] = useState(false);
  /** Focus is away from the search (on a setting, a chip): the list's highlight steps back. */
  const [away, setAway] = useState(false);
  const [, setFavorites] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const searchEl = useRef<HTMLInputElement>(null);
  const listBox = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState<keyof typeof LIST_FADE | null>(null);
  const chipEls = useRef<Record<string, HTMLButtonElement | null>>({});
  const openAgents = useOpenAgents();
  const panel = usePresence(open, EXIT_MS);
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
  const current = browsable.find((a) => a.agent === agent)!;
  const agentName = own?.name ?? name ?? agent;
  const canSwitch = started ? !!onNewChat : !!onAgent;
  const searching = !!query.trim();
  const sections = buildSections(browsable, browsed, query, agent, canSwitch, id, options);
  const entries = sections.groups ? sections.groups.flatMap((g) => g.entries) : sections.models;
  const nav = entries.filter((e) => !e.blocked);
  const isSelected = (e: Entry) =>
    e.setting
      ? e.setting.kind === "mode"
        ? modes?.current === e.setting.value
        : e.setting.kind === "effort"
          ? effort?.current === e.setting.value
          : e.setting.kind === "plan"
            ? !!plan
            : !!fast
      : asking
        ? e.agent === browsed.agent && e.model === (draft.model ?? null)
        : e.agent === agent && e.model != null && e.model === model?.current;
  // The highlight stays on its row (a star moves the row, not the highlight); it starts on the model in use.
  const activeId =
    (act && nav.some((e) => e.id === act) ? act : null) ??
    (searching ? null : nav.find((e) => e.kind === "model" && isSelected(e))?.id) ??
    nav[0]?.id ??
    null;
  const active = nav.find((e) => e.id === activeId);
  const inUseId = searching ? null : (nav.find((e) => e.kind === "model" && isSelected(e))?.id ?? null);
  // Viewing another agent, the settings are a new chat's with it.
  const other = !searching && browsed.agent !== agent && browsed.available && canSwitch;
  const newChat = other ? newChatFor(browsed, draft) : null;
  const count = searching ? (entries.length ? `${entries.length} result${entries.length === 1 ? "" : "s"}` : "No match") : "";
  // The count waits for typing to pause, so a screen reader is not read every keystroke's.
  const [counted, setCounted] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setCounted(count), COUNT_DELAY_MS);
    return () => clearTimeout(t);
  }, [count]);
  const status = asking
    ? `Starts a new chat with ${browsed.name}. This one stays. Press Enter to start.`
    : counted === count
      ? count
      : "";

  function reset() {
    setQuery("");
    setAct(null);
    setDraft({});
    setAsking(false);
    setKeyed(false);
  }

  function close(refocus = false) {
    setOpen(false);
    reset();
    if (refocus) chip.current?.focus();
  }

  function openPanel() {
    if (disabled) return;
    setView(agent);
    reset();
    measure();
    setOpen(true);
  }

  function measure() {
    const el = chip.current;
    const rect = el?.getBoundingClientRect();
    const bounds = el ? panelBounds(el) : { left: 0, right: window.innerWidth };
    const end = !!rect && alignsEnd(rect, bounds.right, bounds.left);
    setAlignEnd(end);
    // 8px short of the edge it grows toward; an unmeasured chip (no size) keeps the full width.
    const room = rect && rect.width > 0 ? (end ? rect.right - bounds.left : bounds.right - rect.left) - 8 : null;
    setMaxWidth(room !== null && room < PANEL_WIDTH ? room : null);
    // A chip not laid out yet (no size) keeps the default: above, by the stylesheet's height.
    setPlace(el && rect && rect.height > 0 ? panelPlace(rect, window.innerHeight, dialogBound(el)) : null);
  }

  // A window resized while the panel is open takes the panel's room with it.
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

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

  const measureFade = () => {
    const el = listBox.current;
    if (!el) return;
    const top = el.scrollTop > 1;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setFade(top && bottom ? "both" : top ? "top" : bottom ? "bottom" : null);
  };
  useLayoutEffect(measureFade);

  // Opening, browsing an agent or clearing the search shows the model in use, centred, else the list's top.
  useLayoutEffect(() => {
    const box = listBox.current;
    if (!open || searching || !box) return;
    const row = inUseId ? document.getElementById(inUseId) : null;
    if (!row) {
      box.scrollTop = 0;
      return;
    }
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    box.scrollTop += r.top - b.top - (b.height - r.height) / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, browsed.agent, searching]);

  function browse(next: string) {
    setView(next);
    setAct(null);
    setDraft({});
    setAsking(false);
  }

  /** Takes the question back; the agent shown and what was set for it stay. */
  function cancelNewChat() {
    setAsking(false);
    searchEl.current?.focus();
  }

  function startNewChat() {
    const next = newChatFor(browsed, draft);
    close(true);
    onNewChat?.(browsed.agent, next.request);
  }

  function pick(e: Entry) {
    if (e.blocked) return;
    // A setting found by search changes in place; the panel stays.
    if (e.setting) {
      const { kind, value } = e.setting;
      if (kind === "fast") return toggleFast();
      if (kind === "plan") return togglePlan();
      return kind === "effort" ? pickEffort(value) : pickMode(value);
    }
    if (e.agent !== agent) {
      const owner = browsable.find((a) => a.agent === e.agent)!;
      // What was set while viewing that agent carries into its chat.
      const kept: Draft = { ...(owner.agent === browsed.agent && !searching ? draft : {}), model: e.model ?? undefined };
      if (started) {
        // Ask in place; nothing changes until Start.
        setView(owner.agent);
        setQuery("");
        setDraft(kept);
        setAct(e.id);
        setAsking(true);
        searchEl.current?.focus();
        return;
      }
      close(true);
      return onAgent?.(e.agent, newChatFor(owner, kept).request);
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

  function pickSpeed(value: string) {
    if (value !== speed?.current) onChange({ speed: value });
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

  function pickMode(value: string) {
    if (value !== modes?.current) onChange({ mode_id: value });
  }

  function togglePlan() {
    if (plan != null) onChange({ plan: !plan });
  }

  /** Moves the list's highlight to `next` with the keyboard, in view. */
  function highlight(next: Entry | undefined) {
    setKeyed(true);
    if (next) setAct(next.id);
    // While asking, the highlighted model is the one the new chat starts with.
    if (asking && next?.kind === "model" && next.model) setDraft((d) => ({ ...d, model: next.model! }));
    document.getElementById(next?.id ?? "")?.scrollIntoView?.({ block: "nearest" });
  }

  /** The arrows left the settings' rows: back to the list, at its first row from below them, its last from above. */
  function backToList(from: Leave) {
    searchEl.current?.focus();
    highlight(from === "down" ? nav[0] : nav[nav.length - 1]);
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
    if (mod && e.key.toLowerCase() === "d") {
      e.preventDefault();
      if (active) star(active);
      return;
    }
    if (e.target !== searchEl.current) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const down = e.key === "ArrowDown";
      const at = nav.findIndex((x) => x.id === activeId);
      // Past the list's last row (or its first) the arrows go on into the settings' rows.
      const rows = [...(dialog.current?.querySelectorAll<HTMLElement>("[data-setting-row]") ?? [])];
      if (rows.length && (down ? at === nav.length - 1 : at <= 0)) {
        (down ? rows[0] : rows[rows.length - 1])!.focus();
        return;
      }
      highlight(nav[(at + (down ? 1 : -1) + nav.length) % nav.length]);
    } else if (e.key === "Enter") {
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (asking) startNewChat();
      else if (active) pick(active);
    }
  }

  const fullAccess = isFullAccess(modes);
  // Codex plans by a switch beside its mode: while it is on, that is what the chip says, as the composer's ring does.
  const shownMode = plan === true && !fullAccess ? PLANNING : currentMode(modes);
  const ModeIcon = shownMode ? modeIcon(shownMode.kind) : null;
  const chipLabel = [
    shownMode && `${shownMode.label} mode`,
    agentName,
    model && currentLabel(model),
    effort && `${currentLabel(effort)} effort`,
    shownSpeed && `${shownSpeed} speed`,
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
        // Esc clears the search, then takes back a new-chat question, then closes.
        if (query) {
          setQuery("");
          setAct(null);
          searchEl.current?.focus();
        } else if (asking) cancelNewChat();
        else close(true);
      }}
    >
      <button
        ref={chip}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-disabled={disabled || undefined}
        aria-label={chipLabel}
        title={hint ?? `${chipLabel} (${shortcutHint("model-picker")})`}
        onClick={() => (open ? close() : openPanel())}
        className={cn(
          ring,
          // Clipped to its own box: in a narrow composer it never draws over the buttons beside it.
          "flex h-7 max-w-full min-w-0 items-center gap-2 overflow-hidden rounded-lg pr-2 pl-1 text-xs transition-colors duration-120",
          disabled ? "cursor-default opacity-55" : "hover:bg-secondary",
          open && "bg-secondary",
        )}
      >
        {/* Short of room, the mode's word and then the effort go before the model's name is cut (the mode keeps its
            icon until the narrowest); the chip's label and title still say all of it. */}
        {shownMode && ModeIcon && (
          <span
            className={cn(
              "flex h-[22px] min-w-[27px] shrink-[4] items-center gap-1 rounded-md px-2 text-2xs font-medium",
              !fullAccess && "@max-[140px]/controls:hidden",
              fullAccess
                ? "bg-brand-soft text-brand"
                : shownMode.kind === MODE_KIND.plan
                  ? "bg-plan-soft text-plan"
                  : "bg-background text-muted-foreground",
            )}
          >
            <ModeIcon aria-hidden className="size-[11px] shrink-0" />
            <span className="truncate @max-[240px]/controls:hidden">{shownMode.label}</span>
          </span>
        )}
        <AgentIcon agent={agent} name={agentName} size={18} />
        {model && <span className="min-w-0 truncate">{currentLabel(model)}</span>}
        {effort && <span className="text-muted-foreground min-w-0 shrink-[4] truncate @max-[185px]/controls:hidden">{currentLabel(effort)}</span>}
        {shownSpeed && <span className="text-muted-foreground min-w-0 shrink-[4] truncate @max-[240px]/controls:hidden">{shownSpeed}</span>}
        {fast && <Zap aria-hidden className="text-brand size-3 shrink-0 fill-current" />}
        <ChevronDown aria-hidden className="text-faint size-[13px] shrink-0 @max-[140px]/controls:hidden" />
      </button>
      {hint && <span className="sr-only">{hint}</span>}
      {panel.mounted && (
        <div
          className={cn("absolute z-20", place?.up === false ? "top-full mt-2" : "bottom-full mb-2", alignEnd ? "right-0" : "left-0")}
          aria-hidden={!open || undefined}
          inert={!open}
        >
          <div
            ref={dialog}
            role="dialog"
            aria-label="Agent, model and mode"
            data-state={panel.state}
            data-align={alignEnd ? "end" : "start"}
            onKeyDown={onPanelKey}
            onFocus={(e) => setAway(e.target !== searchEl.current)}
            onPointerMove={() => keyed && setKeyed(false)}
            style={
              {
                "--origin": `${place?.up === false ? "top" : "bottom"} ${alignEnd ? "right" : "left"}`,
                ...(place && { maxHeight: place.maxHeight }),
                ...(maxWidth !== null && { maxWidth }),
              } as CSSProperties
            }
            className={cn(
              "bg-popover text-popover-foreground shadow-pop flex max-h-[min(640px,100vh-160px)] w-[500px] flex-col overflow-hidden rounded-card border",
              !open && "animate-menu-out pointer-events-none [animation-duration:150ms]",
            )}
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
                placeholder="Search models, agents and settings"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setAct(null);
                  setAsking(false);
                }}
                className="text-foreground placeholder:text-faint text-sm min-w-0 flex-1 bg-transparent outline-none"
              />
            </div>
            {/* The agents stay put above the list, which scrolls on its own. */}
            {!searching && (
              <div className="shrink-0 px-3 pt-2.5">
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
                    openAgents
                      ? () => {
                          close();
                          openAgents();
                        }
                      : undefined
                  }
                />
              </div>
            )}
            <div
              ref={listBox}
              onScroll={measureFade}
              data-fade={fade ?? undefined}
              style={fade ? { maskImage: LIST_FADE[fade], WebkitMaskImage: LIST_FADE[fade] } : undefined}
              className={cn("min-h-0 flex-1 scroll-py-6 overflow-y-auto overscroll-contain px-3 pb-2", searching && "pt-2.5")}
            >
              <ModelList
                sections={sections}
                listId={listId}
                query={query}
                activeId={away ? null : activeId}
                keyed={keyed}
                contextSize={contextSize}
                inUse={{ agent, model: model?.current ?? null }}
                isSelected={isSelected}
                onHover={(e) => setAct(e.id)}
                onPick={pick}
                onStar={star}
              />
            </div>
            {newChat ? (
              <PickerSettings
                thinking={newChat.thinking}
                effort={newChat.effort}
                fast={newChat.fast}
                speed={newChat.speed}
                modes={newChat.modes}
                plan={newChat.plan}
                onEffort={(v) => setDraft((d) => ({ ...d, effort: v }))}
                onFast={(on) => setDraft((d) => ({ ...d, fast: on }))}
                onSpeed={(v) => setDraft((d) => ({ ...d, speed: v }))}
                onMode={(m) => setDraft((d) => ({ ...d, mode_id: m }))}
                onPlan={(on) => setDraft((d) => ({ ...d, plan: on }))}
                onLeave={backToList}
              >
                {asking && (
                  <div className="picker-row bg-card text-muted-foreground mt-1">
                    <p className="min-w-0 flex-1 truncate">
                      <span className="text-foreground font-medium">Starts a new chat with {browsed.name}.</span> This one stays.
                    </p>
                    <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={cancelNewChat}>
                      Cancel
                    </Button>
                    <Button size="xs" onClick={startNewChat}>
                      Start <span aria-hidden>↵</span>
                    </Button>
                  </div>
                )}
              </PickerSettings>
            ) : (
              <PickerSettings
                thinking={thinkingFor(current, agentName, model && { value: model.current, label: currentLabel(model) }, effort)}
                effort={effort?.current ?? null}
                fast={fast}
                speed={speed}
                modes={modes}
                plan={plan}
                onEffort={pickEffort}
                onFast={toggleFast}
                onSpeed={pickSpeed}
                onMode={pickMode}
                onPlan={togglePlan}
                onLeave={backToList}
                // The composer's keys cycle this chat's settings; the New Worktree dialog has none.
                hints={handle ? { effort: shortcutHint("cycle-effort"), mode: shortcutHint("cycle-mode") } : null}
              />
            )}
            <div role="status" aria-live="polite" className="sr-only">
              {open ? status : ""}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
