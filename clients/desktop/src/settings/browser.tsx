// The Browser page: how the host's browser treats agents and sessions. Where it
// saves downloads, how many tabs a session may hold (its pages' own windows
// included), whether agents may type passwords anywhere or must ask before a
// new site, whether dev servers open in the session's tab, and where the
// address bar searches.

import { DEFAULT_SESSION_TABS, DEFAULT_TIMELINE_DAYS, DEFAULT_TIMELINE_MB } from "@zwiim/sdk";
import type { NativeBridge } from "@/lib/bridge";
import { useOnline } from "@/lib/host-context";
import { browserAutoOpen, rememberBrowserAutoOpen, type BrowserAutoOpen } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { BrowserDownloadsSetting } from "@/settings/browser-downloads";
import { LoadError, useHostSettings } from "@/settings/host-settings";
import { THIS_COMPUTER, type SettingMeta } from "@/settings/registry";
import { SegmentedRow, SelectRow, SettingGroup, SwitchRow } from "@/settings/rows";

/** The select's value for the host's default; the host keeps it as unset. */
const DEFAULT = "";

/** The address bar's search engines, Google being the default. */
const ENGINES = [
  { value: "duckduckgo", label: "DuckDuckGo" },
  { value: "brave", label: "Brave Search" },
];

/** The tab counts offered, beside the default. */
const TAB_COUNTS = [5, 10, 30];
/** The recording sizes (MB) and ages (days) offered, beside the defaults. */
const TIMELINE_MBS = [10, 200, 1000];
const TIMELINE_DAYS = [1, 30, 90];

/** `offered` with `kept` among them when it was set elsewhere, in order. */
function withKept(offered: number[], kept: unknown): number[] {
  return typeof kept === "number" && !offered.includes(kept) ? [...offered, kept].sort((a, b) => a - b) : offered;
}

export function BrowserSettings({ bridge, remote }: { bridge: NativeBridge; remote: boolean }) {
  const online = useOnline();
  const { values, error, update } = useHostSettings();
  if (!values) return <LoadError error={error} />;

  // A value set elsewhere stays shown as chosen.
  const tabs = values["browser.session_tabs"];
  const counts = withKept(TAB_COUNTS, tabs);
  const mb = values["browser.timeline_mb"];
  const days = values["browser.timeline_days"];
  const number = (key: "browser.session_tabs" | "browser.timeline_mb" | "browser.timeline_days") => (v: string) =>
    update({ [key]: v === DEFAULT ? null : Number(v) });

  return (
    <>
      <p className="text-muted-foreground text-xs">
        The browser runs on the host, for every device. Agents use it through their browser tools.
      </p>
      <SettingGroup title="Agents" />
      <SwitchRow
        setting={{
          id: "browser-agent-passwords",
          title: "Let agents type passwords on any site",
          description:
            "Off, agents type passwords only on this computer's dev servers (localhost), for test logins. On, they can type them into any site's password field.",
        }}
        testId="browser-agent-passwords"
        checked={values["browser.agent_passwords"] === true}
        disabled={!online}
        onChange={(on) => update({ "browser.agent_passwords": on ? true : null })}
      />
      <SwitchRow
        setting={{
          id: "browser-agent-ask-sites",
          title: "Ask before agents open new sites",
          description:
            "Off, agents open any site, except those a session's site list leaves out. On, the first time an agent opens a site in a session, the page waits until you allow it.",
        }}
        testId="browser-agent-ask-sites"
        checked={values["browser.agent_ask_sites"] === true}
        disabled={!online}
        onChange={(on) => update({ "browser.agent_ask_sites": on ? true : null })}
      />
      <SwitchRow
        setting={{
          id: "browser-open-dev-servers",
          title: "Open dev servers in the session's tab",
          description:
            "When a session starts a dev server in its worktree, its browser tab shows it. A tab on another site or another running server is left alone.",
        }}
        testId="browser-open-dev-servers"
        checked={values["browser.open_dev_servers"] !== false}
        disabled={!online}
        onChange={(on) => update({ "browser.open_dev_servers": on ? null : false })}
      />
      <SelectRow
        setting={{
          id: "browser-session-tabs",
          title: "Tabs per session",
          description:
            "The most tabs one session holds, those its pages open by themselves included. A page that tries to open more gets no new tab.",
        }}
        value={typeof tabs === "number" ? String(tabs) : DEFAULT}
        disabled={!online}
        onChange={number("browser.session_tabs")}
        options={[
          { value: DEFAULT, label: `${DEFAULT_SESSION_TABS} (default)` },
          ...counts.map((n) => ({ value: String(n), label: String(n) })),
        ]}
      />
      <BrowserAutoOpenSetting
        setting={{
          id: "browser-auto-open",
          title: "When an agent opens a page",
          scope: THIS_COMPUTER,
          description:
            "Show it brings the Browser forward on the page, or shows it small in the corner while you're working in the panel. Show it small always uses the corner.",
        }}
      />
      <SettingGroup title="Agent activity" />
      <SelectRow
        setting={{
          id: "browser-timeline-mb",
          title: "Recording per session",
          description:
            "Each step an agent takes in its browser is kept with a small picture of the page. The oldest steps go first past this size.",
        }}
        value={typeof mb === "number" ? String(mb) : DEFAULT}
        disabled={!online}
        onChange={number("browser.timeline_mb")}
        options={[
          { value: DEFAULT, label: `${DEFAULT_TIMELINE_MB} MB (default)` },
          ...withKept(TIMELINE_MBS, mb).map((n) => ({ value: String(n), label: `${n} MB` })),
        ]}
      />
      <SelectRow
        setting={{
          id: "browser-timeline-days",
          title: "Keep recordings for",
          description: "Steps older than this are deleted.",
        }}
        value={typeof days === "number" ? String(days) : DEFAULT}
        disabled={!online}
        onChange={number("browser.timeline_days")}
        options={[
          { value: DEFAULT, label: `${DEFAULT_TIMELINE_DAYS} days (default)` },
          ...withKept(TIMELINE_DAYS, days).map((n) => ({ value: String(n), label: n === 1 ? "1 day" : `${n} days` })),
        ]}
      />
      {/* An older host does not know the search engine and leaves it out. */}
      {("browser.search_engine" in values || !remote) && <SettingGroup title="Search and downloads" />}
      {"browser.search_engine" in values && (
        <SelectRow
          setting={{
            id: "browser-search-engine",
            title: "Search engine",
            description: "Where the address bar searches when what you type is not an address.",
          }}
          value={typeof values["browser.search_engine"] === "string" ? values["browser.search_engine"] : DEFAULT}
          disabled={!online}
          onChange={(v) => update({ "browser.search_engine": v === DEFAULT ? null : v })}
          options={[{ value: DEFAULT, label: "Google (default)" }, ...ENGINES]}
        />
      )}
      {!remote && <BrowserDownloadsSetting bridge={bridge} />}
    </>
  );
}

const AUTO_OPEN: { value: BrowserAutoOpen; label: string }[] = [
  { value: "show", label: "Show it" },
  { value: "small", label: "Show it small" },
  { value: "off", label: "Don’t" },
];

/** What a page an agent opens does on this computer (spec 7.4.4). */
export function BrowserAutoOpenSetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(browserAutoOpen);
  return <SegmentedRow setting={setting} value={current} options={AUTO_OPEN} onChange={rememberBrowserAutoOpen} />;
}
