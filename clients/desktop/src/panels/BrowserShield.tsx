// The shield at the start of the address (spec 7.4.1, mockup v24): one
// popover for the chat's sign-ins and site access, as a browser's site info.
//
// Saved sign-ins (browser design 6.3): sites this chat is signed in to can be
// kept, and the Host keeps their cookies and storage, sealed, for every new
// chat in the workspace. Only site names reach this window. Shown only where
// the workspace has its own browser profile: the shared one keeps every
// sign-in by itself.
//
// Site access (design 13.2): with a list of sites, the chat's agent opens only
// those and its own dev servers. The person's own navigations are never limited.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Settings, Shield, ShieldCheck, X } from "lucide-react";
import type { BrowserLoginSites } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { clipBox, Popover } from "@/components/ui/popover";
import { SegmentedControl } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import { errorMessage, useController } from "@/lib/host-context";
import { useOpenSettings } from "@/settings/open";

const CAPTION = "text-faint text-2xs mt-2 font-semibold tracking-wide uppercase";

export function BrowserShield({
  sessionId,
  disabled,
  signIns = true,
}: {
  sessionId: string;
  disabled: boolean;
  /** Offer the workspace's saved sign-ins: false in the shared profile. */
  signIns?: boolean;
}) {
  const controller = useController();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // The site list shows on the shield itself (a check when the agent is kept to it).
  const [sites, setSites] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    setSites(null);
    controller
      .browserSites(sessionId)
      .then((s) => live && setSites(s))
      .catch(() => live && setSites([]));
    return () => {
      live = false;
    };
  }, [controller, sessionId]);
  // Its width, as far as the panel's edge: past it, the panel would cut off its switches and buttons.
  const [room, setRoom] = useState<number>();
  useLayoutEffect(() => {
    const node = trigger.current;
    if (open && node) setRoom(clipBox(node).right - node.getBoundingClientRect().left - 8);
  }, [open]);
  const listed = (sites?.length ?? 0) > 0;
  const label = "Sign-ins and site access";

  return (
    <span className="relative flex shrink-0">
      <Tooltip content={listed ? `${label}: the agent opens only listed sites` : label}>
        <button
          ref={trigger}
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled || sites === null}
          onClick={() => setOpen((o) => !o)}
          className="text-muted-foreground hover:bg-background hover:text-foreground rounded-chip flex size-5.5 items-center justify-center transition-colors duration-120 disabled:opacity-50 [&_svg]:size-3.5"
        >
          {listed ? <ShieldCheck className="text-brand" /> : <Shield />}
        </button>
      </Tooltip>
      <Popover open={open} anchor={trigger} label={label} className="flex w-72 flex-col p-3"
        style={{ maxWidth: room }}
        onClose={() => setOpen(false)}
      >
        {open && sites && (
          <ShieldBody sessionId={sessionId} sites={sites} signIns={signIns} onSites={setSites} onDone={() => setOpen(false)} />
        )}
      </Popover>
    </span>
  );
}

function ShieldBody({
  sessionId,
  sites,
  signIns,
  onSites,
  onDone,
}: {
  sessionId: string;
  sites: string[];
  signIns: boolean;
  onSites(sites: string[]): void;
  onDone(): void;
}) {
  const openSettings = useOpenSettings();
  return (
    <>
      <p className="text-ui font-semibold">Sign-ins and site access</p>
      <p className="text-muted-foreground text-xs">For the agent's tabs in this chat. Your own tabs are never limited.</p>
      {signIns && <SignIns sessionId={sessionId} />}
      <SiteAccess sessionId={sessionId} sites={sites} onSites={onSites} />
      {openSettings && (
        <>
          <div className="bg-border my-2 h-px" role="separator" />
          <button
            type="button"
            className="text-ui hover:bg-muted focus-visible:bg-muted rounded-control -mx-1 flex h-8 items-center gap-2 px-1 text-left transition-colors duration-120 outline-none [&_svg]:size-4"
            onClick={() => {
              onDone();
              openSettings({ tab: "browser" });
            }}
          >
            <Settings className="text-muted-foreground" />
            <span className="flex-1">Browser settings</span>
            <span className="text-faint text-xs">Passwords, sites, search</span>
          </button>
        </>
      )}
    </>
  );
}

/**
 * Each site this chat is signed in to, or one kept for the workspace, with a
 * switch: on keeps it signed in for new chats here, off forgets it.
 */
function SignIns({ sessionId }: { sessionId: string }) {
  const controller = useController();
  const [login, setLogin] = useState<BrowserLoginSites | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Read on each open: the chat signs in to sites as it goes.
  useEffect(() => {
    let live = true;
    controller
      .browserLogin(sessionId)
      .then((s) => live && setLogin(s))
      .catch((e) => {
        if (!live) return;
        setLogin({ available: [], saved: [] });
        setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [controller, sessionId]);

  async function keep(site: string, on: boolean) {
    setBusy(true);
    setError(null);
    try {
      const saved = on ? await controller.saveBrowserLogin(sessionId, [site]) : await controller.forgetBrowserLogin(sessionId, [site]);
      setLogin((l) => l && { ...l, saved });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!login) return null;
  const all = [...new Set([...login.available, ...login.saved])].sort();
  return (
    <>
      <p className={CAPTION}>Saved sign-ins</p>
      {all.length === 0 ? (
        <p className="text-muted-foreground text-xs">Sign in to a site in this chat's tab to keep it here.</p>
      ) : (
        <ul className="flex max-h-40 flex-col overflow-y-auto" aria-label="Saved sign-ins">
          {all.map((site) => {
            const kept = login.saved.includes(site);
            const here = login.available.includes(site);
            return (
              <li key={site} className="flex min-h-9 items-center gap-2.5">
                <span className="min-w-0 flex-1">
                  <span className="text-ui block truncate">{site}</span>
                  <span className="text-faint text-2xs block">
                    {kept ? (here ? "Signed in · kept for new chats" : "Kept for new chats") : "Signed in in this chat"}
                  </span>
                </span>
                <Switch checked={kept} disabled={busy} label={`Keep ${site} signed in`} onChange={(on) => void keep(site, on)} />
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-muted-foreground mt-1 text-xs">
        Zwiim keeps a kept site's sign-in encrypted on this computer, for new chats in this workspace. Passwords are never
        stored.
      </p>
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Any site, or only the listed ones (and the chat's own dev servers). */
function SiteAccess({ sessionId, sites, onSites }: { sessionId: string; sites: string[]; onSites(sites: string[]): void }) {
  const controller = useController();
  // "Only listed" with nothing listed yet is a choice the Host cannot keep (an empty list is any site).
  const [listing, setListing] = useState(sites.length > 0);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const only = listing || sites.length > 0;

  async function save(next: string[]) {
    setBusy(true);
    setError(null);
    try {
      onSites(await controller.setBrowserSites(sessionId, next));
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className={CAPTION}>Site access</p>
      <div className="flex min-h-9 items-center gap-2">
        <span className="text-ui flex-1">Agent may open</span>
        <SegmentedControl
          label="Sites the agent may open"
          value={only ? "listed" : "any"}
          disabled={busy}
          onChange={(v) => {
            setListing(v === "listed");
            if (v === "any" && sites.length > 0) void save([]);
          }}
          options={[
            { value: "any", label: "Any site" },
            { value: "listed", label: "Only listed" },
          ]}
        />
      </div>
      {only && (
        <>
          {sites.length > 0 ? (
            <ul className="flex max-h-40 flex-col overflow-y-auto" aria-label="Listed sites">
              {sites.map((site) => (
                <li key={site} className="hover:bg-muted rounded-control flex h-7 items-center gap-2 px-2">
                  <span className="text-ui min-w-0 flex-1 truncate">{site}</span>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                    aria-label={`Remove ${site}`}
                    disabled={busy}
                    onClick={() => void save(sites.filter((s) => s !== site))}
                  >
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            // An empty list is any site to the Host: say so plainly, as removing the last site widens access.
            <p className="text-warn-text text-xs" role="status">
              No site listed: the agent may open any site until you add one.
            </p>
          )}
          <form
            className="mt-1 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const entry = draft.trim();
              if (!entry) return;
              void save([...sites, entry]).then((ok) => ok && setDraft(""));
            }}
          >
            <input
              aria-label="Add a site"
              placeholder="example.com or *.example.com"
              className="border-border bg-input/30 text-ui h-8 min-w-0 flex-1 rounded-control border px-2 outline-none focus-visible:ring-2"
              value={draft}
              spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
              Add
            </Button>
          </form>
          <p className="text-muted-foreground text-xs">The agent's own dev servers stay allowed.</p>
        </>
      )}
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
