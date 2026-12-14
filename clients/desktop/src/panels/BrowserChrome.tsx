// The Browser tab's chrome (spec 7.4.1, mockups v24 and v38): one 40px row of
// tabs (the chat's agent tabs, a divider, then the person's own, each marked
// with whose it is) and one 40px address row with only Back, Forward, Reload,
// the address (the shield for sign-ins and site access at its start) and
// Pick. Everything else sits in the ⋯ menu.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Crosshair,
  Globe,
  Maximize2,
  Minimize2,
  Minus,
  MoreHorizontal,
  Plus,
  RotateCw,
  User,
  X,
} from "lucide-react";
import { BROWSER_PREVIEWS, type BrowserClearScope, type BrowserPreviewId, type BrowserTab, type SearchEngine } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuSwitch } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { openLink, isOpenableLink } from "@/lib/bridge";
import { addressUrl, searchEngineOf } from "@/lib/browser-input";
import { useController } from "@/lib/host-context";
import { formatShortcut } from "@/lib/platform";
import { cn } from "@/lib/utils";

export function tabLabel(t: BrowserTab): string {
  if (t.title) return t.title;
  if (t.url === "about:blank") return "New tab";
  try {
    return new URL(t.url).host || t.url;
  } catch {
    return t.url;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Zoom steps, as a browser's. The Host's viewport scale caps the top one on a dense screen. */
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
/** The highest step the Host's scale (at most 4) allows on this screen. */
const maxZoom = () => Math.max(1, ...ZOOMS.filter((z) => z * (window.devicePixelRatio || 1) <= 4));
export function zoomStep(zoom: number, by: 1 | -1): number {
  const at = ZOOMS.findIndex((z) => z >= zoom - 0.001);
  const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (at < 0 ? ZOOMS.length - 1 : at) + by))]!;
  return Math.min(next, maxZoom());
}

/** A tab's mark: its site's letter, a small badge for whose it is, and a spinner while it loads. */
function TabMark({ tab }: { tab: BrowserTab }) {
  const host = hostOf(tab.url).replace(/^www\./, "");
  const letter = /[a-z0-9]/i.exec(host)?.[0]?.toUpperCase();
  const Own = tab.owner.kind === "personal" ? User : Bot;
  return (
    <span aria-hidden className="bg-foreground/80 text-background rounded-chip relative flex size-4 shrink-0 items-center justify-center text-2xs font-bold">
      {letter ?? <Globe className="size-3" />}
      <span className="bg-sidebar absolute -right-1.5 -bottom-1.5 flex size-3 items-center justify-center rounded-full">
        <Own className="text-muted-foreground size-2.5" strokeWidth={2.4} />
      </span>
      {tab.loading && (
        <span
          className="border-t-brand border-r-brand rounded-control absolute -inset-1 border-[1.5px] border-transparent motion-safe:animate-spin"
          data-testid="tab-loading"
        />
      )}
    </span>
  );
}

/** ← → Home End move focus between a tab list's tabs (manual activation: Enter or Space shows the tab). */
function roveTabs(e: React.KeyboardEvent<HTMLElement>) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const i = tabs.indexOf(document.activeElement as HTMLElement);
  if (i < 0 || tabs.length === 0) return;
  e.preventDefault();
  const next =
    e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  tabs[next]!.focus();
}

/** The row of tabs: the chat's agent tabs, a divider, the person's own; + and ⤢ at the ends. */
export function BrowserTabStrip({
  tabs,
  selected,
  asking,
  disabled,
  canOpen,
  wide,
  onSelect,
  onClose,
  onNew,
  onWide,
}: {
  tabs: BrowserTab[];
  selected: string | null;
  /** Whether a tab's page is asking the person something. */
  asking(tabId: string): boolean;
  disabled: boolean;
  canOpen: boolean;
  wide: boolean;
  onSelect(tabId: string): void;
  onClose(tabId: string): void;
  onNew(): void;
  onWide?(): void;
}) {
  const agents = tabs.filter((t) => t.owner.kind !== "personal");
  const mine = tabs.filter((t) => t.owner.kind === "personal");
  // Its scrollbar is hidden: the shown tab scrolls into view, and a mouse wheel's up and down scroll the row.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) strip.current?.querySelector(`[data-tab="${CSS.escape(selected)}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected]);
  useEffect(() => {
    const node = strip.current;
    if (!node) return;
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || node.scrollWidth <= node.clientWidth) return;
      e.preventDefault();
      node.scrollLeft += e.deltaY;
    };
    // Not passive: it keeps the wheel from scrolling anything else.
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);
  const item = (t: BrowserTab) => {
    const on = t.tab_id === selected;
    const label = tabLabel(t);
    const whose = t.owner.kind === "personal" ? "your tab" : "agent's tab";
    return (
      <div
        key={t.tab_id}
        role="presentation"
        className={cn(
          "group/tab rounded-control flex h-7 max-w-37.5 min-w-0 shrink-0 items-center gap-1.5 pr-1 pl-2 text-xs transition-colors duration-100",
          on ? "bg-accent text-foreground font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <Tooltip className="min-w-0" content={`${t.owner.kind === "personal" ? "Your tab" : "Agent's tab"} · ${hostOf(t.url) || label}`}>
          <button
            role="tab"
            className="flex min-w-0 items-center gap-2 outline-none focus-visible:underline"
            aria-selected={on}
            aria-label={`${label}, ${whose}`}
            aria-keyshortcuts="Delete"
            data-tab={t.tab_id}
            // Roving: only the tab shown is a Tab stop; ← → move between tabs.
            tabIndex={on || (!selected && t === tabs[0]) ? 0 : -1}
            onClick={() => onSelect(t.tab_id)}
            onKeyDown={(e) => {
              if ((e.key === "Delete" || e.key === "Backspace") && !disabled) {
                e.preventDefault();
                onClose(t.tab_id);
              }
            }}
          >
            <TabMark tab={t} />
            <span className="truncate">{label}</span>
          </button>
        </Tooltip>
        {!on && asking(t.tab_id) && <span className="bg-warn size-1.5 shrink-0 rounded-full" title="This page is asking something" />}
        <button
          className={cn(
            "rounded-chip hover:bg-muted-foreground/15 flex size-4 shrink-0 items-center justify-center transition-opacity duration-100 focus-visible:opacity-100 disabled:opacity-50",
            on ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100",
          )}
          aria-label={`Close ${label}`}
          // Out of the Tab order: Delete on the tab closes it from the keyboard.
          tabIndex={-1}
          disabled={disabled}
          onClick={() => onClose(t.tab_id)}
        >
          <X className="size-3" />
        </button>
      </div>
    );
  };
  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 border-b pr-1.5 pl-2">
      <div
        ref={strip}
        className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex h-full min-w-0 shrink-0 items-center gap-0.5" role="tablist" aria-label="Browser tabs" onKeyDown={roveTabs}>
          {agents.map(item)}
          {agents.length > 0 && mine.length > 0 && <span className="bg-border mx-1 h-4 w-px shrink-0" role="separator" aria-hidden />}
          {mine.map(item)}
        </div>
        <Tooltip content={`New tab ${formatShortcut("Mod+T")}`}>
          <Button size="icon-sm" variant="ghost" aria-label="New tab" disabled={!canOpen} onClick={onNew}>
            <Plus className="size-3.5" />
          </Button>
        </Tooltip>
      </div>
      {onWide && (
        <Tooltip content={wide ? "Narrower browser" : "Wider browser"}>
          <Button
            size="icon-sm"
            variant={wide ? "secondary" : "ghost"}
            aria-label={wide ? "Shrink the browser" : "Expand the browser beside the chat"}
            aria-pressed={wide}
            onClick={onWide}
          >
            {wide ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </Button>
        </Tooltip>
      )}
    </div>
  );
}

function IconButton({
  label,
  shortcut,
  disabled,
  onClick,
  className,
  pressed,
  children,
}: {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick(): void;
  className?: string;
  pressed?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={shortcut ? `${label} ${formatShortcut(shortcut)}` : label}>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        className={className}
      >
        {children}
      </Button>
    </Tooltip>
  );
}

/** The address as a browser shows it at rest: the site in weight, the rest faint. */
function AddressText({ url }: { url: string }) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    const rest = `${u.pathname === "/" ? "" : u.pathname}${u.search}${u.hash}`;
    return (
      <>
        {u.protocol === "http:" && <span className="text-faint">http://</span>}
        <b className="font-medium">{u.host}</b>
        <span className="text-faint">{rest}</span>
      </>
    );
  } catch {
    return <span>{url}</span>;
  }
}

export interface AddressMenu {
  find(): void;
  zoom: { value: number; set(zoom: number): void };
  /** Turn reload on save on or off; null for a tab without a worktree, or an older Host. */
  reloadOnSave: (() => void) | null;
  preview(preview: BrowserPreviewId | null): void;
  /** Record what the person does here as a playbook; null for a chat's tab or while one records. */
  record: (() => void) | null;
  print(): void;
  /** List the tab's downloads folder. */
  downloads(): void;
  /** Ask to clear the profile the tab uses; null where the Mac alone may, or an older Host. */
  clearProfile: ((scope: BrowserClearScope) => void) | null;
  /** Open a clean window to sign in to the tab's site; null where it can't (a phone, an older Host, no site, a workspace's own profile, already open). */
  signIn: (() => void) | null;
}

export function BrowserAddressRow({
  tab,
  inputRef,
  disabled,
  shield,
  onGo,
  onStep,
  onPick,
  picking,
  menu,
}: {
  tab: BrowserTab;
  inputRef: React.RefObject<HTMLInputElement | null>;
  disabled: boolean;
  /** The sign-ins and site access control, at the address's start; null without a chat. */
  shield: React.ReactNode;
  onGo(url: string): Promise<unknown>;
  onStep(action: "back" | "forward" | "reload" | "stop"): Promise<unknown>;
  /** Pick an element for the chat; null without a chat. */
  onPick: (() => void) | null;
  picking: boolean;
  menu: AddressMenu;
}) {
  const controller = useController();
  // What the person is typing; the tab's own URL whenever they are not.
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  // The Host's search engine, read again each time the bar is focused so a
  // change in Settings applies to the next search.
  const [engine, setEngine] = useState<SearchEngine>("google");
  const readEngine = useCallback(() => {
    controller.client.request("settings.get", {}).then(
      (s) => setEngine(searchEngineOf(s.values["browser.search_engine"])),
      () => {},
    );
  }, [controller]);
  useEffect(readEngine, [readEngine]);
  const url = tab.url === "about:blank" ? "" : tab.url;
  const atRest = !editing && draft === null && url !== "";
  const device = BROWSER_PREVIEWS.find((p) => p.id === tab.preview);
  return (
    <form
      className="flex h-10 shrink-0 items-center gap-0.5 border-b px-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        const next = addressUrl(draft ?? tab.url, engine);
        if (!next) return;
        setDraft(null);
        inputRef.current?.blur();
        void onGo(next);
      }}
    >
      <IconButton label="Back" shortcut="Mod+[" disabled={disabled} onClick={() => void onStep("back")}>
        <ArrowLeft />
      </IconButton>
      <IconButton label="Forward" shortcut="Mod+]" disabled={disabled} onClick={() => void onStep("forward")}>
        <ArrowRight />
      </IconButton>
      {tab.loading ? (
        <IconButton label="Stop" disabled={disabled} onClick={() => void onStep("stop")}>
          <X />
        </IconButton>
      ) : (
        <IconButton label="Reload" shortcut="Mod+R" disabled={disabled} onClick={() => void onStep("reload")}>
          <RotateCw />
        </IconButton>
      )}
      <div className="bg-accent rounded-control focus-within:ring-ring/50 mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 px-1 transition-[box-shadow] duration-120 focus-within:ring-2">
        {shield}
        <span className={cn("relative h-full min-w-0 flex-1", !shield && "ml-1")}>
          <input
            ref={inputRef}
            className={cn(
              "placeholder:text-faint absolute inset-0 w-full bg-transparent text-xs outline-none",
              atRest && "text-transparent",
            )}
            aria-label="Address"
            spellCheck={false}
            autoComplete="off"
            disabled={disabled}
            value={draft ?? url}
            placeholder="Search or enter an address"
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => {
              setEditing(true);
              e.target.select();
              readEngine();
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              setDraft(null);
              e.currentTarget.blur();
            }}
            onBlur={() => {
              setEditing(false);
              setDraft((d) => (d === null || d.trim() === "" ? null : d));
            }}
          />
          {atRest && (
            <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center overflow-hidden text-xs whitespace-nowrap">
              <span className="truncate">
                <AddressText url={url} />
              </span>
            </span>
          )}
        </span>
        {device && (
          <span className="bg-background text-muted-foreground rounded-chip flex h-5 shrink-0 items-center px-1.5 text-2xs tabular-nums">
            {device.name} · {device.width}
          </span>
        )}
      </div>
      <IconButton
        label={onPick ? (picking ? "Stop picking" : "Pick an element for the chat") : "Open a chat to pick an element for it"}
        pressed={picking}
        disabled={disabled || !onPick}
        onClick={() => onPick?.()}
        className={cn(picking && "bg-brand-soft text-brand enabled:hover:bg-brand-soft enabled:hover:text-brand")}
      >
        <Crosshair />
      </IconButton>
      <BrowserMoreMenu tab={tab} disabled={disabled} menu={menu} />
    </form>
  );
}

const SEP = <div className="bg-border my-1 h-px" role="separator" />;
const STEP =
  "hover:bg-accent focus-visible:bg-accent rounded-chip flex size-6 items-center justify-center outline-none transition-colors duration-120 aria-disabled:opacity-50";

/** ⋯: find, zoom, reload on save, preview as a device, record, save as PDF, downloads, open outside. */
function BrowserMoreMenu({ tab, disabled, menu }: { tab: BrowserTab; disabled: boolean; menu: AddressMenu }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { find, zoom, reloadOnSave, preview, record, print, downloads, clearProfile, signIn } = menu;
  const chosen = tab.preview ?? null;
  const devices: { id: BrowserPreviewId | null; name: string }[] = [
    { id: null, name: "Desktop" },
    ...BROWSER_PREVIEWS.map((p) => ({ id: p.id, name: p.id === "android" ? "Android" : p.name })),
  ];
  return (
    <span className="relative flex shrink-0">
      <Tooltip content="More">
        <Button
          ref={trigger}
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="More browser actions"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
        >
          <MoreHorizontal />
        </Button>
      </Tooltip>
      <Menu open={open} anchor={trigger} align="end" label="More browser actions" className="w-66" onClose={() => setOpen(false)}>
        <MenuItem shortcut="Mod+F" onSelect={find}>
          Find in page
        </MenuItem>
        {/* At a limit its step is aria-disabled, not disabled: a disabled button would drop the keyboard's focus out of the menu. */}
        <div className="text-ui flex h-8 items-center gap-2 px-2" role="group" aria-label="Zoom">
          <span className="flex-1">Zoom</span>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={STEP}
            aria-label="Zoom out"
            aria-disabled={zoom.value <= ZOOMS[0]! || undefined}
            onClick={() => zoom.value > ZOOMS[0]! && zoom.set(zoomStep(zoom.value, -1))}
          >
            <Minus className="size-3.5" />
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="text-muted-foreground hover:text-foreground w-10 text-center text-xs tabular-nums"
            aria-label={`Zoom ${Math.round(zoom.value * 100)}%, reset`}
            onClick={() => zoom.set(1)}
          >
            {Math.round(zoom.value * 100)}%
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={STEP}
            aria-label="Zoom in"
            aria-disabled={zoom.value >= maxZoom() || undefined}
            onClick={() => zoom.value < maxZoom() && zoom.set(zoomStep(zoom.value, 1))}
          >
            <Plus className="size-3.5" />
          </button>
        </div>
        {SEP}
        {reloadOnSave && (
          <MenuItem aria-label={`Reload when files change, ${tab.reload_on_save ? "on" : "off"}`} onSelect={reloadOnSave}>
            Reload when files change
            <MenuSwitch on={!!tab.reload_on_save} />
          </MenuItem>
        )}
        <div className="text-ui flex h-8 items-center px-2">Preview as</div>
        <div className="flex flex-wrap gap-1 px-2 pb-1" role="group" aria-label="Preview as">
          {devices.map((d) => (
            <button
              key={d.id ?? "desktop"}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              aria-checked={chosen === d.id}
              className={cn(
                "rounded-chip h-6 px-2 text-xs transition-colors duration-120 outline-none",
                chosen === d.id
                  ? "bg-brand-soft text-brand font-medium"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent",
              )}
              onClick={() => {
                if (chosen !== d.id) preview(d.id);
              }}
            >
              {d.name}
            </button>
          ))}
        </div>
        {SEP}
        {record && <MenuItem onSelect={record}>Record as playbook</MenuItem>}
        <MenuItem shortcut="Mod+P" onSelect={print}>
          Save as PDF
        </MenuItem>
        <MenuItem onSelect={downloads}>Downloads…</MenuItem>
        {signIn && <MenuItem onSelect={signIn}>Sign in to this site…</MenuItem>}
        {clearProfile && (
          <>
            <MenuItem onSelect={() => clearProfile("google")}>Clear Google cookies…</MenuItem>
            <MenuItem onSelect={() => clearProfile("all")}>Clear cookies…</MenuItem>
          </>
        )}
        <MenuItem disabled={!isOpenableLink(tab.url)} onSelect={() => void openLink(tab.url)}>
          Open in my browser
        </MenuItem>
      </Menu>
    </span>
  );
}
