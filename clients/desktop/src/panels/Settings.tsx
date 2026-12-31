import { Fragment, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Check, Search, TriangleAlert, X } from "lucide-react";
import { hasCapability } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { AccountState } from "@/lib/account";
import type { NativeBridge } from "@/lib/bridge";
import { useHasExtensions } from "@/lib/extensions";
import { useHost, useOnline } from "@/lib/host-context";
import { prefersReducedMotion } from "@/lib/motion";
import { formatShortcut, isModKey } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { RemoteLink } from "@/panels/ConnectionStatus";
import { useKeepFolder } from "@/panels/ArchiveWorktree";
import { useGithubSignInOffered } from "@/panels/Github";
import { useInstructionsOffered } from "@/panels/Instructions";
import type { SettingsTarget } from "@/settings/open";
import { DraftGuardContext, SavedContext, SettingGroup } from "@/settings/rows";
import {
  GROUP_HINTS,
  GROUPS,
  landingTab,
  visibleSettings,
  visibleTabs,
  type SettingDef,
  type SettingsContext,
} from "@/settings/registry";
import { SearchResults, searchSettings } from "@/settings/search";

export type { SettingsTab } from "@/settings/registry";

/** How long the header says "Saved" after a change. */
const SAVED_MS = 1600;
/** How long a setting opened by a link or a search stays marked. */
const FLASH_MS = 1500;
/** What in a row takes focus when a link or a search opens it: its first enabled control. */
const ROW_CONTROL =
  'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [role="radio"][tabindex="0"]';
/** How long to wait for that setting to appear (some read their state first). */
const FIND_MS = 3000;

/** What decides which settings pages and rows this window offers: the window's own facts and the Host's capabilities. */
export function useSettingsContext(
  base: Pick<SettingsContext, "bridge" | "remote" | "account" | "link" | "updateHint" | "workspaceId" | "settingId">,
): SettingsContext {
  const githubOffered = useGithubSignInOffered();
  const instructions = useInstructionsOffered();
  const hostSettings = useHost((s) => hasCapability(s.connection.compat, "settings"));
  const gitSettings = useHost((s) => hasCapability(s.connection.compat, "settings.git"));
  const keepFolder = useKeepFolder();
  const promptSettings = useHost((s) => hasCapability(s.connection.compat, "settings.prompts"));
  const repositorySettings = useHost((s) => hasCapability(s.connection.compat, "repository.settings"));
  const advancedSettings = useHost((s) => hasCapability(s.connection.compat, "settings.advanced"));
  const browser = useHost((s) => hasCapability(s.connection.compat, "browser"));
  const extensions = useHasExtensions();
  const steer = useHost((s) => hasCapability(s.connection.compat, "session.steer"));
  const attachments = useHost((s) => hasCapability(s.connection.compat, "attachments"));
  const autoMerge = useHost((s) => hasCapability(s.connection.compat, "git.pr_auto_merge"));
  const delegationSettings = useHost((s) => hasCapability(s.connection.compat, "settings.delegation"));
  const explainChanges = useHost((s) => hasCapability(s.connection.compat, "workspace.review_reasons"));
  return {
    ...base,
    githubOffered,
    hostSettings,
    instructions,
    gitSettings,
    keepFolder,
    promptSettings,
    repositorySettings,
    advancedSettings,
    browser,
    extensions,
    steer,
    attachments,
    autoMerge,
    delegationSettings,
    explainChanges,
  };
}

/**
 * Everything about this app and the host it shows, one pane per tab. What
 * belongs to this computer's host only (its devices, starting at login) is
 * not offered for a remote host; how a remote host is reached is offered for
 * it alone. Which tabs and settings exist is the registry's to say.
 * Typing in the search field (focused by Mod+F) lists matching tabs and
 * settings across every tab; picking one opens it like a link would.
 */
export function SettingsDialog({
  bridge,
  remote,
  account,
  link,
  updateHint,
  workspaceId,
  target,
  onTarget,
  onClose,
}: {
  bridge: NativeBridge;
  remote: boolean;
  account: AccountState;
  link?: RemoteLink;
  updateHint: boolean;
  /** What the window shows. */
  workspaceId?: string | null;
  target: SettingsTarget;
  onTarget(target: SettingsTarget): void;
  onClose(): void;
}) {
  const ctx = useSettingsContext({
    bridge,
    remote,
    account,
    link,
    updateHint,
    workspaceId: target.workspaceId ?? workspaceId,
    settingId: target.settingId,
  });
  const tabs = visibleTabs(ctx);
  const landing = landingTab(target.tab, target.settingId);
  const current = tabs.find((t) => t.id === landing) ?? tabs[0]!;
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const searchField = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const navButtons = useRef(new Map<string, HTMLButtonElement>());
  const online = useOnline();
  // A page that needs the Mac waits while it is out of reach, and starts over once it is back.
  const needsMac = typeof current.needsMac === "function" ? current.needsMac(ctx) : current.needsMac !== false;
  const offline = !online && needsMac && current.group === "This Mac";
  const [epoch, setEpoch] = useState(0);
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) setEpoch((n) => n + 1);
    wasOnline.current = online;
  }, [online]);
  const searching = query.trim() !== "";
  const hits = searchSettings(query, ctx);

  useFlash(body, target);

  // "Saved" shows for a moment after each change that saved; never for what loads.
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const markSaved = useCallback(() => {
    setSaved(true);
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(false), SAVED_MS);
  }, []);
  useEffect(() => () => clearTimeout(savedTimer.current), []);

  // Drafts on the page, asked before it or the dialog closes whether one is still refused.
  const drafts = useRef(new Set<() => boolean>());
  const registerDraft = useCallback((flush: () => boolean) => {
    drafts.current.add(flush);
    return () => void drafts.current.delete(flush);
  }, []);
  const [held, setHeld] = useState(false);
  /** Leaves the page (or closes), except the first time a draft on it is still refused. */
  const leave = (go: () => void) => {
    if (!held) {
      // Every draft saves what it can; none is skipped.
      const refused = [...drafts.current].map((flush) => flush()).filter(Boolean).length > 0;
      if (refused) {
        setHeld(true);
        return;
      }
    }
    setHeld(false);
    go();
  };
  const close = () => leave(onClose);

  const pick = (to: SettingsTarget) => {
    const goes = landingTab(to.tab, to.settingId) !== current.id;
    const go = () => {
      setQuery("");
      // Settings opened for one repository stay on it from tab to tab.
      onTarget({ workspaceId: target.workspaceId, ...to });
    };
    if (goes) leave(go);
    else go();
  };

  return (
    <Dialog
      className="h-[min(640px,100%)] max-w-3xl flex-row overflow-hidden"
      aria-label="Settings"
      onClose={close}
      onKeyDown={(e) => {
        if (isModKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          searchField.current?.focus();
          searchField.current?.select();
        }
      }}
    >
      <nav className="bg-sidebar flex w-52 shrink-0 flex-col gap-0.5 p-2" aria-label="Settings sections">
        <label className="bg-background/60 ring-border focus-within:ring-ring mb-1 flex items-center gap-2 rounded-md px-2 py-1 ring-1 transition-shadow">
          <Search className="text-muted-foreground size-3.5 shrink-0" />
          <input
            ref={searchField}
            aria-label="Search settings"
            aria-controls={searching ? "settings-search-results" : undefined}
            aria-activedescendant={searching && hits.length > 0 ? `settings-search-${active}` : undefined}
            placeholder="Search settings"
            className="text-ui min-w-0 flex-1 bg-transparent outline-none"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (hits.length === 0) return;
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((i) => (i + step + hits.length) % hits.length);
              } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                const hit = hits[active];
                if (hit) pick(hit.target);
              } else if (e.key === "Escape" && query) {
                // Clears the search; a second Escape closes settings.
                e.stopPropagation();
                setQuery("");
              }
            }}
          />
          {!query && <kbd className="text-muted-foreground font-sans text-2xs">{formatShortcut("Mod+F")}</kbd>}
        </label>
        {GROUPS.map((group) => {
          const inGroup = tabs.filter((t) => t.group === group);
          if (inGroup.length === 0) return null;
          return (
            <div key={group} className="flex flex-col gap-0.5">
              <span
                className="text-muted-foreground px-2 pt-3 pb-1 text-2xs font-semibold tracking-wide uppercase"
                title={GROUP_HINTS[group]}
              >
                {group}
              </span>
              {inGroup.map((t) => {
                const hint = t.hint?.(ctx);
                return (
                  <button
                    key={t.id}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui transition-colors",
                      t.id === current.id
                        ? "bg-sidebar-accent text-foreground"
                        : "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/60",
                    )}
                    ref={(el) => {
                      if (el) navButtons.current.set(t.id, el);
                      else navButtons.current.delete(t.id);
                    }}
                    aria-current={t.id === current.id ? "page" : undefined}
                    tabIndex={t.id === current.id ? 0 : -1}
                    onClick={() => pick({ tab: t.id })}
                    onKeyDown={(e) => {
                      // The arrows move through the pages, opening each; Home and End go to the ends.
                      const at = tabs.findIndex((x) => x.id === t.id);
                      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
                      if (to === undefined) return;
                      e.preventDefault();
                      const next = tabs[(to + tabs.length) % tabs.length]!;
                      pick({ tab: next.id });
                      navButtons.current.get(next.id)?.focus();
                    }}
                  >
                    <t.icon className="size-4 shrink-0" />
                    <span className="flex-1">{t.label}</span>
                    {hint && (
                      <>
                        <span className="bg-brand size-2 rounded-full" aria-hidden data-testid={`settings-hint-${t.id}`} />
                        <span className="sr-only">{hint}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b pr-3 pl-7">
          <h2 className="text-lg font-semibold tracking-tight">{searching ? "Search" : current.label}</h2>
          <span
            role="status"
            className={cn(
              "text-muted-foreground flex items-center gap-1 text-xs transition-opacity duration-150 ease-std",
              saved ? "opacity-100" : "opacity-0",
            )}
            data-testid="settings-saved"
          >
            {saved && (
              <>
                <Check className="size-3.5" aria-hidden />
                Saved
              </>
            )}
          </span>
          <Button className="ml-auto" size="icon-sm" variant="ghost" title="Close" aria-label="Close" onClick={close}>
            <X />
          </Button>
        </header>
        <SavedContext.Provider value={markSaved}>
          <DraftGuardContext.Provider value={registerDraft}>
            {searching && (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-7 py-5 text-xs" data-testid="settings-search">
                <SearchResults hits={hits} active={active} onActive={setActive} onPick={pick} />
              </div>
            )}
            {/* Stays mounted under a search, so what is typed on the page waits for it. */}
            <div
              ref={body}
              hidden={searching}
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-y-auto px-7 py-4 text-xs",
                // A setting opened by a link or a search is ringed for a moment.
                "[&_[data-flash]]:ring-brand [&_[data-flash]]:rounded-control [&_[data-flash]]:ring-2",
              )}
              data-testid={`settings-${current.id}`}
            >
              {held && (
                <div
                  className="bg-muted text-foreground mb-3 flex items-center gap-2 rounded-control px-3 py-2 text-xs"
                  role="alert"
                  data-testid="settings-unsaved"
                >
                  <TriangleAlert className="text-warn size-3.5 shrink-0" aria-hidden />
                  A change on this page isn&apos;t saved: it says why under it. Fix it, or do that again to drop it.
                </div>
              )}
              {offline && (
                <div
                  className="bg-muted text-foreground mb-3 flex items-center gap-2 rounded-control px-3 py-2 text-xs"
                  role="status"
                  data-testid="settings-offline"
                >
                  <TriangleAlert className="text-warn size-3.5 shrink-0" aria-hidden />
                  This Mac isn&apos;t reachable. These settings come back when it reconnects.
                </div>
              )}
              {/* Keyed so a page that needs the Mac reads it again once it is back. */}
              <div
                key={`${current.id}:${epoch}`}
                className={cn("flex flex-col transition-opacity duration-150 ease-std", offline && "opacity-50")}
                inert={offline}
                aria-disabled={offline || undefined}
              >
                {current.panel?.(ctx)}
                <GroupedRows settings={visibleSettings(current.id, ctx)} ctx={ctx} />
              </div>
            </div>
          </DraftGuardContext.Provider>
        </SavedContext.Provider>
      </div>
    </Dialog>
  );
}

/**
 * A page's registry rows under their group headings. A tag every row of a
 * group shares sits on the heading instead of on each row.
 */
function GroupedRows({ settings, ctx }: { settings: SettingDef[]; ctx: SettingsContext }) {
  const drawn = settings.filter((s) => s.render);
  return drawn.map((s, i) => {
    const group = s.group;
    const first = group !== undefined && drawn[i - 1]?.group !== group;
    const members = drawn.filter((o) => o.group === group);
    const shared = group !== undefined && members.every((o) => o.scope && o.scope === s.scope) ? s.scope : undefined;
    const meta = { id: s.id, title: s.title, description: s.description, scope: shared ? undefined : s.scope };
    return (
      <Fragment key={s.id}>
        {first && <SettingGroup title={group} scope={shared} />}
        {s.render!(ctx, meta)}
      </Fragment>
    );
  });
}

/**
 * Scrolls to the setting `target` names, marks it for a moment and focuses its
 * control. A row that reads its state before showing is waited for, briefly.
 */
function useFlash(body: RefObject<HTMLDivElement | null>, target: SettingsTarget) {
  useEffect(() => {
    const root = body.current;
    const id = target.settingId;
    if (!root || !id) return;
    let marked: HTMLElement | null = null;
    let unmark: ReturnType<typeof setTimeout> | undefined;
    const find = () => {
      const row = root.querySelector<HTMLElement>(`[data-setting-id="${id}"]`);
      if (!row) return false;
      marked = row;
      const reduce = prefersReducedMotion(true);
      row.scrollIntoView?.({ block: "center", behavior: reduce ? "auto" : "smooth" });
      row.setAttribute("data-flash", "");
      unmark = setTimeout(() => row.removeAttribute("data-flash"), FLASH_MS);
      // Focus lands on the row's control, so the keyboard can change it at once.
      const control = row.querySelector<HTMLElement>(ROW_CONTROL) ?? row;
      control.focus({ preventScroll: true });
      return true;
    };
    const watch = new MutationObserver(() => {
      if (find()) watch.disconnect();
    });
    if (!find()) watch.observe(root, { childList: true, subtree: true });
    const giveUp = setTimeout(() => watch.disconnect(), FIND_MS);
    return () => {
      watch.disconnect();
      clearTimeout(giveUp);
      clearTimeout(unmark);
      marked?.removeAttribute("data-flash");
    };
  }, [body, target]);
}
