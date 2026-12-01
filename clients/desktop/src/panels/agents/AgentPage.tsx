// One agent's page in the Agents library (spec §9.3): its name and maker with
// the one action top-right, then its status, what it is, a table (Signs in
// with / Models / Source / Used), and Repair / Remove download for the agents
// Zwiim downloads.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import { hasCapability, type AgentSummary, type HostController } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import { openLink } from "@/lib/bridge";
import { errorMessage, useHost, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { ProgressBar } from "@/panels/GithubCloneDialog";
import { reasonText } from "@/panels/ModelPickerAgents";
import { CommandForm } from "./AddAgent";
import {
  about,
  customId,
  downloadOf,
  groupOf,
  INSTALL_GUIDE_URL,
  maker,
  percentOf,
  signsInWith,
  usedLine,
} from "./library";
import { keyFieldId, SIGN_IN, signedInWith, signIn, signOut, SignInSection, type AgentAuth } from "./SignIn";

/** Setting up an agent Zwiim downloads (`agent.setup`): the request, then the Host's progress. */
function useSetup(a: AgentSummary, controller: HostController) {
  const [error, setError] = useState<string | null>(null);
  // Pressed: the request is out, or answered while the list has not moved yet.
  const [asked, setAsked] = useState<"requesting" | "answered" | null>(null);
  const state = a.adapter?.setup.state ?? "idle";
  // Once answered, the list leads again as soon as it moves off idle.
  useEffect(() => {
    if (asked === "answered" && state !== "idle") setAsked(null);
  }, [asked, state]);
  const installed = a.adapter?.installed ?? false;
  const settingUp =
    state === "installing" || asked === "requesting" || (asked === "answered" && state === "idle" && !installed);

  async function start() {
    setError(null);
    setAsked("requesting");
    try {
      await controller.setupAgent(a.agent);
      setAsked("answered");
    } catch (e) {
      setAsked(null);
      setError(errorMessage(e));
    }
  }

  /** Stop the download (`agent.cancel_setup`); what it fetched is dropped. */
  async function cancel() {
    setError(null);
    setAsked(null);
    try {
      await controller.cancelAgentSetup(a.agent);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return { settingUp, asked, error, start, cancel };
}

export function AgentPage({
  agent: a,
  auth,
  controller,
  remote,
  onClose,
  onRemoved,
}: {
  agent: AgentSummary;
  auth: AgentAuth;
  controller: HostController;
  remote: boolean;
  onClose(): void;
  /** An added agent was removed: the library picks another. */
  onRemoved(): void;
}) {
  const online = useOnline();
  const downloads = useHost((s) => s.downloads);
  const sessions = useHost((s) => s.sessionsByWorkspace);
  const setup = useSetup(a, controller);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const stopEditing = () => {
    setEditing(false);
    // Back on the Edit button once it is enabled again.
    setTimeout(() => editButton.current?.focus(), 0);
  };
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRemoveDownload, setConfirmRemoveDownload] = useState(false);
  const [busy, setBusy] = useState<"tools" | "remove" | "download" | null>(null);
  // Cancel and Remove download need a Host that has them.
  const manageable = useHost((s) => hasCapability(s.connection.compat, "agent.manage_download"));
  const [changeError, setChangeError] = useState<string | null>(null);
  const status = auth.statuses?.find((s) => s.agent === a.agent);
  const group = groupOf(a, status);
  const percent = percentOf(downloadOf(a, downloads));
  const hasSignIn = !!a.adapter?.installed && Object.hasOwn(SIGN_IN, a.agent) && !!status;
  const off = !online || auth.busy !== null;

  // Another agent: its own confirm.
  useEffect(() => {
    setConfirmSignOut(false);
    setConfirmRemoveDownload(false);
  }, [a.agent]);

  async function change(what: "tools" | "remove" | "download", f: () => Promise<unknown>) {
    setBusy(what);
    setChangeError(null);
    try {
      await f();
      if (what === "remove") onRemoved();
    } catch (e) {
      setChangeError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  const setTools = (on: boolean) =>
    change("tools", () => controller.saveCustomAgent({ id: customId(a.agent), name: a.name, supports_mcp: on }));
  const remove = () => change("remove", () => controller.removeCustomAgent(customId(a.agent)));
  const removeDownload = async () => {
    await change("download", () => controller.removeAgentDownload(a.agent));
    setConfirmRemoveDownload(false);
  };

  let action: ReactNode = null;
  if (remote) action = null;
  else if (a.custom) {
    action = (
      <Button ref={editButton} size="sm" variant="outline" disabled={editing} onClick={() => setEditing(true)}>
        Edit
      </Button>
    );
  } else if (setup.settingUp && !a.adapter?.installed) {
    action = (
      <div className="flex w-40 flex-col gap-1">
        <span className="text-muted-foreground text-xs tabular-nums" role="status">
          {percent !== null ? `Downloading… ${percent}%` : "Downloading…"}
        </span>
        <ProgressBar percent={percent} fill="bg-brand" label={`Downloading ${a.name}`} />
      </div>
    );
    if (manageable) {
      action = (
        <>
          {action}
          <Button size="sm" variant="ghost" disabled={!online} onClick={() => void setup.cancel()}>
            Cancel
          </Button>
        </>
      );
    }
  } else if (a.adapter && !a.adapter.installed) {
    action = (
      <Button size="sm" variant="brand" disabled={!online || setup.asked !== null} onClick={() => void setup.start()}>
        {a.adapter.setup.state === "idle" ? "Download" : "Try again"}
      </Button>
    );
  } else if (group === "signin" && hasSignIn) {
    action = (
      <>
        <Button size="sm" variant="outline" onClick={() => document.getElementById(keyFieldId(a.agent))?.focus()}>
          Use an API key
        </Button>
        {a.agent !== "open_code" && (
          <Button size="sm" variant="brand" disabled={off} onClick={() => void signIn(controller, auth, a.agent)}>
            {auth.busy === "sign-in" && <Loader2 className="animate-spin" />}
            {status?.sign_in === "running" ? "Start over" : "Sign in"}
          </Button>
        )}
      </>
    );
  } else if (hasSignIn && a.agent !== "open_code" && (status?.connected || status?.saved_key)) {
    action = (
      <Button size="sm" variant="outline" disabled={off} onClick={() => setConfirmSignOut(true)}>
        {auth.busy === "sign-out" && <Loader2 className="animate-spin" />}
        {auth.busy === "sign-out" ? "Signing out…" : `Sign out of ${a.name}`}
      </Button>
    );
  } else if (group === "self") {
    action = (
      <>
        <Button size="sm" variant="outline" disabled={!online} onClick={() => void controller.refreshAgents().catch(() => {})}>
          Check again
        </Button>
        <Button size="sm" variant="brand" onClick={() => void openLink(INSTALL_GUIDE_URL)}>
          Install guide
          <ExternalLink aria-hidden />
        </Button>
      </>
    );
  }

  const models = a.options?.model?.values ?? [];
  const tools = a.definition?.supports_mcp ?? true;
  const rows: [string, ReactNode][] = [
    ["Signs in with", signsInWith(a)],
    [
      "Models",
      models.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {models.map((m) => (
            <span key={m.value} className="bg-muted rounded-chip px-2 py-0.5 text-xs">
              {m.label}
            </span>
          ))}
        </div>
      ) : (
        <span className="text-muted-foreground">Shown after its first chat</span>
      ),
    ],
    ...(a.definition ? ([["Runs", <Runs command={a.definition.command} args={a.definition.args} />]] as [string, ReactNode][]) : []),
    ...(a.definition?.env.length
      ? ([["Environment", <EnvNames names={a.definition.env} />]] as [string, ReactNode][])
      : []),
    [
      "Works with Zwiim",
      <span className="flex flex-col gap-0.5" data-testid="agent-works-with">
        <span>
          <Check /> Works with Zwiim
        </span>
        <span>
          <Check /> Follows Zwiim's instructions and approvals
          {tools ? " · uses its Git and browser tools" : " · tools off"}
        </span>
      </span>,
    ],
    ...(a.custom
      ? ([
          [
            "Zwiim tools",
            <span className="flex items-center gap-2.5">
              <Switch
                checked={tools}
                onChange={(on) => void setTools(on)}
                label="Give it Zwiim's tools"
                disabled={remote || !online || busy !== null}
              />
              <span className="text-muted-foreground">Git, browser and questions</span>
            </span>,
          ],
        ] as [string, ReactNode][])
      : []),
    ["Source", sourceLine(a)],
    ...(a.available ? ([["Used", usedLine(a.agent, Object.values(sessions).flat())]] as [string, ReactNode][]) : []),
  ];

  return (
    <>
      <header className="border-border flex h-16 shrink-0 items-center gap-3 border-b pr-3 pl-6">
        <AgentIcon agent={a.agent} name={a.name} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-semibold">{a.name}</h3>
          {maker(a) && <div className="text-muted-foreground truncate text-xs">{maker(a)}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-2" data-testid="agent-action">
          {action}
        </div>
        <Tooltip content="Close">
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </Tooltip>
      </header>
      {confirmSignOut && (
        <div
          className="bg-destructive/5 border-border flex shrink-0 items-center gap-2 border-b px-6 py-2"
          role="alertdialog"
          aria-label={`Sign out of ${a.name}?`}
        >
          <span className="text-ui flex-1">
            Sign out of {a.name} on this Mac? Its saved key is deleted and its running sessions stop.
          </span>
          <Button
            size="xs"
            variant="destructive"
            disabled={off}
            onClick={() => {
              setConfirmSignOut(false);
              void signOut(controller, auth, a.agent);
            }}
          >
            Sign out of {a.name}
          </Button>
          <Button size="xs" variant="ghost" autoFocus onClick={() => setConfirmSignOut(false)}>
            Cancel
          </Button>
        </div>
      )}
      {confirmRemove && (
        <div
          className="bg-destructive/5 border-border flex shrink-0 items-center gap-2 border-b px-6 py-2"
          role="alertdialog"
          aria-label={`Remove ${a.name}?`}
        >
          <span className="text-ui flex-1">
            Remove {a.name}? Its chats stay; its running sessions end and its environment values leave the keychain.
          </span>
          <Button size="xs" variant="destructive" disabled={!online || busy !== null} onClick={() => void remove()}>
            {busy === "remove" && <Loader2 className="animate-spin" />}
            Remove agent
          </Button>
          <Button size="xs" variant="ghost" autoFocus onClick={() => setConfirmRemove(false)}>
            Cancel
          </Button>
        </div>
      )}
      {confirmRemoveDownload && (
        <div
          className="bg-destructive/5 border-border flex shrink-0 items-center gap-2 border-b px-6 py-2"
          role="alertdialog"
          aria-label={`Remove the download of ${a.name}?`}
        >
          <span className="text-ui flex-1">
            Remove Zwiim's copy of {a.name}? Its chats and sign-in stay; its running sessions end.{" "}
            {/* Claude Code is set up at every start. */}
            {a.agent === "claude_code"
              ? "It downloads again the next time Zwiim starts."
              : "You can download it again any time."}
          </span>
          <Button
            size="xs"
            variant="destructive"
            disabled={!online || busy !== null}
            onClick={() => void removeDownload()}
          >
            {busy === "download" && <Loader2 className="animate-spin" />}
            Remove download
          </Button>
          <Button size="xs" variant="ghost" autoFocus onClick={() => setConfirmRemoveDownload(false)}>
            Cancel
          </Button>
        </div>
      )}
      {editing ? (
        <div className="presence-fade min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
          <CommandForm agent={a} onSaved={stopEditing} onCancel={stopEditing} />
        </div>
      ) : (
        <div className="presence-fade min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6" key={a.agent}>
          <div className="text-muted-foreground text-ui flex items-center gap-2" data-testid="agent-state">
            <span className={cn("size-2 shrink-0 rounded-full", DOT[stateTone(a, group, setup.settingUp)])} aria-hidden />
            {stateLine(a, group, status && signedInWith(a.agent, status), setup.settingUp, percent)}
          </div>
          {about(a) && <p className="text-ui mt-2 mb-4">{about(a)}</p>}
          <div className="rounded-card border" data-testid="agent-table">
            {rows.map(([k, v]) => (
              <div key={k} className="text-ui grid min-h-11 grid-cols-[120px_1fr] items-center gap-4 border-t px-3.5 py-2 first:border-t-0">
                <span className="text-muted-foreground">{k}</span>
                <div className="min-w-0">{v}</div>
              </div>
            ))}
          </div>
          {(setup.error || auth.error || changeError) && (
            <p className="text-destructive text-ui mt-3" role="alert">
              {setup.error ?? auth.error ?? changeError}
            </p>
          )}
          {!remote && a.custom && (
            <div className="mt-3 flex gap-2">
              <Button size="xs" variant="ghost" className="text-destructive" onClick={() => setConfirmRemove(true)}>
                Remove agent
              </Button>
            </div>
          )}
          {hasSignIn && (
            <section className="mt-6" aria-label="Sign-in and keys">
              <h4 className="text-muted-foreground mb-2 text-2xs font-semibold tracking-wider uppercase">Sign-in and keys</h4>
              <SignInSection agent={a.agent} auth={auth} controller={controller} remote={remote} disabled={!online} />
            </section>
          )}
          {!remote && a.adapter?.installed && (
            <div className="mt-3 flex gap-2">
              <Button
                size="xs"
                variant="ghost"
                disabled={!online || setup.settingUp || setup.asked !== null}
                onClick={() => void setup.start()}
              >
                {setup.asked === "requesting" && <Loader2 className="animate-spin" />}
                {setup.settingUp || setup.asked === "requesting" ? "Repairing…" : "Repair"}
              </Button>
              {manageable && a.adapter.source === "managed" && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-destructive"
                  disabled={!online || setup.settingUp || busy !== null}
                  onClick={() => setConfirmRemoveDownload(true)}
                >
                  Remove download
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Runs({ command, args }: { command: string; args: string[] }) {
  return <code className="font-mono text-xs break-all">{[command, ...args].join(" ")}</code>;
}

/** An added agent's environment: the names only; the values stay in the keychain. */
function EnvNames({ names }: { names: string[] }) {
  return (
    <span>
      <code className="font-mono text-xs">{names.join(", ")}</code>
      <span className="text-muted-foreground"> · values in the keychain</span>
    </span>
  );
}

function Check() {
  return (
    <span className="text-done" aria-hidden>
      ✓
    </span>
  );
}

type Tone = "ok" | "warn" | "work" | "off" | "bad";
const DOT: Record<Tone, string> = {
  ok: "bg-done",
  warn: "bg-warn",
  work: "bg-brand animate-pulse motion-reduce:animate-none",
  off: "bg-faint",
  bad: "bg-destructive",
};

function stateTone(a: AgentSummary, group: string, settingUp: boolean): Tone {
  if (settingUp && !a.adapter?.installed) return "work";
  if (a.adapter && (a.adapter.setup.state === "failed" || a.adapter.setup.state === "needs_network")) return "bad";
  if (group === "ready" || (group === "custom" && a.available)) return "ok";
  if (group === "signin") return "warn";
  return "off";
}

function stateLine(
  a: AgentSummary,
  group: string,
  account: string | null | undefined,
  settingUp: boolean,
  percent: number | null,
): string {
  const setup = a.adapter?.setup;
  if (settingUp && !a.adapter?.installed) return `Downloading Zwiim's copy…${percent !== null ? ` ${percent}%` : ""}`;
  if (setup && (setup.state === "failed" || setup.state === "needs_network")) return `Couldn't download: ${setup.message}`;
  if (a.custom) return a.available ? "Ready · added by you" : `Added by you · ${reasonText(a.reason)}`;
  if (group === "ready") return account ? `Ready · signed in with ${account}` : "Ready";
  if (group === "signin") return "Downloaded · sign in to use it";
  if (group === "bundled") return "Not downloaded";
  return "Not found on this Mac";
}

function sourceLine(a: AgentSummary): string {
  if (a.custom) return `${a.source === "registry" ? "From the ACP registry" : "Your own command"} · not checked by Zwiim`;
  if (a.adapter) {
    if (!a.adapter.installed) return "Comes with Zwiim. Zwiim downloads a checked copy and updates it with the app.";
    if (a.adapter.source === "dev_path") return "A development copy on this Mac";
    const version = a.adapter.version ?? a.adapter.locked_version;
    return `Zwiim's copy${version ? ` · ${version}` : ""} · checked, updates with the app`;
  }
  return a.available
    ? "Your install. Zwiim found it on this Mac."
    : "Install it yourself. Zwiim finds it on this Mac by itself.";
}

