import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import type { AgentAuthStatus, AgentSummary } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { AgentIcon } from "@/components/AgentIcon";
import { ProgressBar } from "@/panels/GithubCloneDialog";
import { FieldError } from "@/settings/rows";

/** While a sign-in page is open, how often to look for the result. */
const POLL_MS = 2000;

type Agent = "claude_code" | "codex" | "open_code";

const AGENTS: { id: Agent; label: string; name: string; account: string; keyName: string; keyHint: string }[] = [
  {
    id: "claude_code",
    label: "Claude",
    name: "Claude Code",
    account: "Claude subscription",
    keyName: "Anthropic API key",
    keyHint: "sk-ant-…",
  },
  { id: "codex", label: "Codex", name: "Codex", account: "ChatGPT account", keyName: "OpenAI API key", keyHint: "sk-…" },
  // No account sign-in: free models, or a key per provider.
  { id: "open_code", label: "OpenCode", name: "OpenCode", account: "opencode auth login", keyName: "API key", keyHint: "" },
];

/** The providers Desktop offers an OpenCode key for; the host checks the id. */
const OPENCODE_PROVIDERS = [
  { id: "opencode", name: "OpenCode Zen" },
  { id: "anthropic", name: "Anthropic" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "groq", name: "Groq" },
  { id: "deepseek", name: "DeepSeek" },
];

const providerName = (id: string) => OPENCODE_PROVIDERS.find((p) => p.id === id)?.name ?? id;

/**
 * How the host's agents sign in to their providers. The host keeps every
 * credential: a key typed here goes to the host's Keychain once and never
 * comes back. Signing in and keys are this computer's host only; a remote
 * host shows its status.
 */
export function AgentsSettings({ remote }: { remote: boolean }) {
  const controller = useController();
  const online = useOnline();
  const [agent, setAgent] = useState<Agent>("claude_code");
  const [statuses, setStatuses] = useState<AgentAuthStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState(OPENCODE_PROVIDERS[0]!.id);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const refresh = useCallback(async () => {
    setStatuses(await controller.client.request("agent.auth_status", {}));
  }, [controller]);

  useEffect(() => {
    refresh().catch((e) => setError(errorMessage(e)));
  }, [refresh]);

  const status = statuses?.find((s) => s.agent === agent) ?? null;
  const info = AGENTS.find((a) => a.id === agent)!;
  const signingIn = statuses?.some((s) => s.sign_in === "running") ?? false;

  // A sign-in page is open: watch for it to finish.
  useEffect(() => {
    if (!signingIn) return;
    const t = setInterval(() => void refresh().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [signingIn, refresh]);

  function choose(next: Agent) {
    setAgent(next);
    setKey("");
    setError(null);
    setConfirmSignOut(false);
  }

  async function run(label: string, f: () => Promise<AgentAuthStatus | void>) {
    setBusy(label);
    setError(null);
    try {
      const next = await f();
      if (next) setStatuses((all) => all?.map((s) => (s.agent === next.agent ? next : s)) ?? [next]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const signIn = () => run("sign-in", () => controller.client.request("agent.sign_in", { agent }));
  const saveKey = () =>
    run("save-key", async () => {
      const next = await controller.client.request(
        "agent.save_key",
        agent === "open_code" ? { agent, provider, key } : { agent, key },
      );
      setKey("");
      return next;
    });
  const removeKey = () => run("remove-key", () => controller.client.request("agent.remove_key", { agent }));
  const removeProviderKey = (p: string) =>
    run(`remove-key-${p}`, () => controller.client.request("agent.remove_key", { agent, provider: p }));
  const signOut = () =>
    run("sign-out", async () => {
      setConfirmSignOut(false);
      return controller.client.request("agent.sign_out", { agent });
    });

  const disabled = !online || busy !== null;
  // Signed in with the account already: nothing to sign in to.
  const accountSignedIn = status?.connected === true && status.method === "account" && status.sign_in !== "running";
  return (
    <>
      <div className="flex items-center gap-2">
        <div className="bg-muted flex gap-0.5 rounded-lg p-0.5" role="tablist" aria-label="Agent">
          {AGENTS.map((a) => (
            <button
              key={a.id}
              role="tab"
              aria-selected={a.id === agent}
              className={cn(
                "text-ui rounded-md px-3 py-1 transition-colors",
                a.id === agent ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => choose(a.id)}
            >
              {a.label}
            </button>
          ))}
        </div>
        <Button
          className="ml-auto"
          size="xs"
          variant="ghost"
          disabled={disabled}
          onClick={() => void run("refresh", refresh)}
        >
          <RefreshCw className={cn(busy === "refresh" && "animate-spin")} /> Refresh
        </Button>
      </div>

      {statuses === null ? (
        error ? null : <Loader2 className="text-muted-foreground size-4 animate-spin" />
      ) : status ? (
        <>
          <StatusRow status={status} account={info.account} />

          {remote ? (
            <p className="text-muted-foreground" data-testid="agent-remote">
              Sign in on the Mac running Zwiim.
            </p>
          ) : agent === "open_code" ? (
            <>
              <div className="flex flex-col gap-1.5 rounded-md border p-3" data-testid="agent-key">
                <span className="font-medium">API keys</span>
                {(status.saved_providers ?? []).map((p) => (
                  <div key={p} className="flex items-center gap-2" data-testid={`agent-provider-${p}`}>
                    <span>{providerName(p)}</span>
                    <span className="text-muted-foreground">Saved on this Mac</span>
                    <Button
                      className="ml-auto"
                      size="xs"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => void removeProviderKey(p)}
                    >
                      {busy === `remove-key-${p}` && <Loader2 className="animate-spin" />}
                      Remove
                    </Button>
                  </div>
                ))}
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (key.trim()) void saveKey();
                  }}
                >
                  <div className="w-36 shrink-0">
                    <Select
                      label="Provider"
                      value={provider}
                      onChange={setProvider}
                      options={OPENCODE_PROVIDERS.map((p) => ({ value: p.id, label: p.name }))}
                    />
                  </div>
                  <Input
                    className="flex-1 font-mono text-xs"
                    type="password"
                    aria-label={`${providerName(provider)} API key`}
                    autoComplete="off"
                    spellCheck={false}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                  <Button size="xs" variant="outline" type="submit" disabled={disabled || !key.trim()}>
                    {busy === "save-key" && <Loader2 className="animate-spin" />}
                    {busy === "save-key"
                      ? "Saving…"
                      : status.saved_providers?.includes(provider)
                        ? "Replace key"
                        : "Save key"}
                  </Button>
                </form>
                <p className="text-muted-foreground">
                  OpenCode's free models need no key. Keys are kept in this Mac's Keychain; a provider signed in
                  with opencode auth login uses its own.
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-1.5 rounded-md border p-3" data-testid="agent-account">
                <div className="flex items-center gap-2">
                  <span className="font-medium">Account</span>
                  {!accountSignedIn && (
                    <Button
                      className="ml-auto"
                      size="xs"
                      variant="outline"
                      disabled={disabled}
                      onClick={() => void signIn()}
                    >
                      {busy === "sign-in" && <Loader2 className="animate-spin" />}
                      {status.sign_in === "running" ? "Start over" : "Sign in"}
                    </Button>
                  )}
                </div>
                <p className="text-muted-foreground">
                  {accountSignedIn
                    ? `Signed in with your ${info.account}.`
                    : status.sign_in === "running"
                      ? `Finish signing in to your ${info.account} in the browser.`
                      : status.sign_in === "failed"
                        ? "The last sign-in did not finish. Try again."
                        : `Sign in with your ${info.account}. The browser on this Mac opens.`}
                </p>
              </div>

              <div className="flex flex-col gap-1.5 rounded-md border p-3" data-testid="agent-key">
                <div className="flex items-center gap-2">
                  <span className="font-medium">API key</span>
                  {status.saved_key && <span className="text-muted-foreground">Saved on this Mac</span>}
                  {status.saved_key && (
                    <Button
                      className="ml-auto"
                      size="xs"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => void removeKey()}
                    >
                      {busy === "remove-key" && <Loader2 className="animate-spin" />}
                      {busy === "remove-key" ? "Removing…" : "Remove key"}
                    </Button>
                  )}
                </div>
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (key.trim()) void saveKey();
                  }}
                >
                  <Input
                    className="flex-1 font-mono text-xs"
                    type="password"
                    aria-label={info.keyName}
                    placeholder={info.keyHint}
                    autoComplete="off"
                    spellCheck={false}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                  <Button size="xs" variant="outline" type="submit" disabled={disabled || !key.trim()}>
                    {busy === "save-key" && <Loader2 className="animate-spin" />}
                    {busy === "save-key" ? "Saving…" : status.saved_key ? "Replace key" : "Save key"}
                  </Button>
                </form>
                <p className="text-muted-foreground">
                  Kept in this Mac's Keychain. Used only while no {info.account} is signed in.
                </p>
              </div>

              {(status.connected || status.saved_key) && (
                <div className="flex items-center gap-2">
                  {confirmSignOut ? (
                    <>
                      <span className="text-muted-foreground flex-1">
                        Sign out of {info.name} on this Mac? Its saved key is deleted and its running sessions stop.
                      </span>
                      <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setConfirmSignOut(false)}>
                        Cancel
                      </Button>
                      <Button size="xs" variant="destructive" disabled={disabled} onClick={() => void signOut()}>
                        Sign out of {info.name}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="xs"
                      variant="destructive"
                      disabled={disabled}
                      onClick={() => setConfirmSignOut(true)}
                    >
                      {busy === "sign-out" && <Loader2 className="animate-spin" />}
                      {busy === "sign-out" ? "Signing out…" : `Sign out of ${info.name}`}
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </>
      ) : null}

      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * The label the Host gives each agent's adapter download (`ManagedAdapter::label`
 * in runtime/host/src/adapters.rs), which is not always its `agent.list` name.
 */
const DOWNLOAD_LABELS: Record<Agent, string> = { claude_code: "Claude Code", codex: "Codex", open_code: "OpenCode" };

/**
 * An agent the Host has not downloaded yet: its setup (`agent.setup`), and how
 * to start or retry it. Its progress is the Host's, so it is the same after
 * leaving the page and coming back.
 */
export function AgentSetupRow({ summary, remote }: { summary: AgentSummary; remote: boolean }) {
  const controller = useController();
  const online = useOnline();
  const [error, setError] = useState<string | null>(null);
  // Set up was pressed: the request is out, or answered while the list has not moved yet.
  const [asked, setAsked] = useState<"requesting" | "answered" | null>(null);
  const download = useHost((s) => s.downloads.find((d) => d.label === DOWNLOAD_LABELS[summary.agent as Agent]) ?? null);
  const setup = summary.adapter!.setup;
  const percent =
    download && !download.waiting && download.total
      ? Math.min(100, Math.round((download.received / download.total) * 100))
      : null;

  // Once answered, the list leads again as soon as it moves off "Not downloaded".
  useEffect(() => {
    if (asked === "answered" && setup.state !== "idle") setAsked(null);
  }, [asked, setup.state]);
  const settingUp = asked === "requesting" || (asked === "answered" && setup.state === "idle");

  async function start() {
    setError(null);
    setAsked("requesting");
    try {
      await controller.setupAgent(summary.agent);
      setAsked("answered");
    } catch (e) {
      setAsked(null);
      setError(errorMessage(e));
    }
  }

  return (
    <div className="flex flex-col gap-1.5 border-b py-3 last:border-b-0" data-testid="agent-setup">
      <div className="flex items-center gap-3">
        <AgentIcon agent={summary.agent} name={summary.name} size={18} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-ui">{summary.name}</span>
          <span className="text-muted-foreground text-xs" role="status">
            {settingUp || setup.state === "installing"
              ? `Setting up…${percent !== null ? ` ${percent}%` : ""}`
              : setup.state === "idle"
                ? "Not downloaded"
                : `Couldn't set up: ${setup.message}`}
          </span>
        </div>
        {!remote && setup.state !== "installing" && (
          <Button
            size="xs"
            variant="outline"
            disabled={!online || asked !== null}
            onClick={() => void start()}
          >
            {asked !== null && <Loader2 className="animate-spin" />}
            {setup.state === "idle" ? "Set up" : "Try again"}
          </Button>
        )}
      </div>
      {setup.state === "installing" && (
        <ProgressBar percent={percent} fill="bg-brand" label={`Setting up ${summary.name}`} />
      )}
      <FieldError error={error} />
    </div>
  );
}

const METHODS = { api_key: "API key", cloud: "Cloud provider", free: "Free models" } as const;

function StatusRow({ status, account }: { status: AgentAuthStatus; account: string }) {
  const method = status.method === "account" ? account : status.method ? METHODS[status.method] : null;
  return (
    <div className="flex items-start gap-2 border-b pb-3" data-testid="agent-status">
      <span
        className={cn("mt-1 size-2 shrink-0 rounded-full", status.connected ? "bg-done" : "bg-faint")}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui font-medium">{status.connected ? "Connected" : "Not signed in"}</span>
        {method && <span className="text-muted-foreground">{method}</span>}
        {(status.email || status.plan) && (
          <span className="text-muted-foreground truncate font-mono">
            {[status.email, status.plan].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>
    </div>
  );
}
