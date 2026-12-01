// How the agents Zwiim downloads sign in to their providers. The Host keeps
// every credential: a key typed here goes to its keychain once and never
// comes back. Signing in and keys are this computer's Host only; a remote
// Host shows its status.

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { AgentAuthStatus, HostController } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/host-context";
import { cn } from "@/lib/utils";

/** While a sign-in page is open, how often to look for the result. */
const POLL_MS = 2000;

/** The agents with a sign-in and keys here, and what each one calls them. */
export const SIGN_IN: Record<string, { account: string; keyName: string; keyHint: string }> = {
  claude_code: { account: "Claude subscription", keyName: "Anthropic API key", keyHint: "sk-ant-…" },
  codex: { account: "ChatGPT account", keyName: "OpenAI API key", keyHint: "sk-…" },
  // No account sign-in: free models, or a key per provider.
  open_code: { account: "opencode auth login", keyName: "API key", keyHint: "" },
};

/** The providers Desktop offers an OpenCode key for; the Host checks the id. */
const OPENCODE_PROVIDERS = [
  { id: "opencode", name: "OpenCode Zen" },
  { id: "anthropic", name: "Anthropic" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "groq", name: "Groq" },
  { id: "deepseek", name: "DeepSeek" },
];

const providerName = (id: string) => OPENCODE_PROVIDERS.find((p) => p.id === id)?.name ?? id;

/** The key field's id on an agent's page, so its header's "Use an API key" can reach it. */
export const keyFieldId = (agent: string) => `agent-key-${agent}`;

/** Every agent's sign-in status, one change at a time, followed while a sign-in page is open. */
export interface AgentAuth {
  statuses: AgentAuthStatus[] | null;
  busy: string | null;
  error: string | null;
  run(label: string, f: () => Promise<AgentAuthStatus | void>): Promise<void>;
  refresh(): Promise<void>;
  clearError(): void;
}

export function useAgentAuth(controller: HostController): AgentAuth {
  const [statuses, setStatuses] = useState<AgentAuthStatus[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setStatuses(await controller.client.request("agent.auth_status", {}));
  }, [controller]);

  useEffect(() => {
    // A Host without sign-in statuses still lists its agents; the adapters' credentials stand in.
    refresh().catch(() => setStatuses([]));
  }, [refresh]);

  const signingIn = statuses?.some((s) => s.sign_in === "running") ?? false;
  useEffect(() => {
    if (!signingIn) return;
    const t = setInterval(() => void refresh().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [signingIn, refresh]);

  const run = useCallback(async (label: string, f: () => Promise<AgentAuthStatus | void>) => {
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
  }, []);

  return { statuses, busy, error, run, refresh, clearError: () => setError(null) };
}

/** Start the account sign-in: the browser on the Host's Mac opens. */
export const signIn = (controller: HostController, auth: AgentAuth, agent: string) =>
  auth.run("sign-in", () => controller.client.request("agent.sign_in", { agent }));

export const signOut = (controller: HostController, auth: AgentAuth, agent: string) =>
  auth.run("sign-out", () => controller.client.request("agent.sign_out", { agent }));

/** An account the agent signed in with already: nothing to sign in to. */
export const accountSignedIn = (s: AgentAuthStatus | undefined) =>
  s?.connected === true && s.method === "account" && s.sign_in !== "running";

const METHODS = { api_key: "API key", cloud: "Cloud provider", free: "Free models" } as const;

/** "Claude Max", "API key"…: what the agent is signed in with, for its status line. */
export function signedInWith(agent: string, s: AgentAuthStatus | undefined): string | null {
  if (!s?.connected || !s.method) return null;
  if (s.method === "account") return s.plan ?? s.email ?? SIGN_IN[agent]?.account ?? "your account";
  return METHODS[s.method] ?? null;
}

/**
 * An agent's account and key, on its page in the library: the status line, the
 * account sign-in, and the key form (one per provider for OpenCode).
 */
export function SignInSection({
  agent,
  auth,
  controller,
  remote,
  disabled,
}: {
  agent: string;
  auth: AgentAuth;
  controller: HostController;
  remote: boolean;
  disabled: boolean;
}) {
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState(OPENCODE_PROVIDERS[0]!.id);
  const info = SIGN_IN[agent]!;
  const status = auth.statuses?.find((s) => s.agent === agent);
  if (!status) return null;

  const saveKey = () =>
    auth.run("save-key", async () => {
      const next = await controller.client.request(
        "agent.save_key",
        agent === "open_code" ? { agent, provider, key } : { agent, key },
      );
      setKey("");
      return next;
    });
  const removeKey = (p?: string) =>
    auth.run(p ? `remove-key-${p}` : "remove-key", () =>
      controller.client.request("agent.remove_key", p ? { agent, provider: p } : { agent }),
    );
  const off = disabled || auth.busy !== null;
  const signedIn = accountSignedIn(status);

  return (
    <div className="flex flex-col gap-2" data-testid="agent-sign-in-section">
      <StatusRow status={status} account={info.account} />
      {remote ? (
        <p className="text-muted-foreground text-ui" data-testid="agent-remote">
          Sign in on the Mac running Zwiim.
        </p>
      ) : agent === "open_code" ? (
        <div className="flex flex-col gap-1.5 rounded-card border p-3" data-testid="agent-key">
          <span className="text-ui font-medium">API keys</span>
          {(status.saved_providers ?? []).map((p) => (
            <div key={p} className="text-ui flex items-center gap-2" data-testid={`agent-provider-${p}`}>
              <span>{providerName(p)}</span>
              <span className="text-muted-foreground">Saved on this Mac</span>
              <Button className="ml-auto" size="xs" variant="ghost" disabled={off} onClick={() => void removeKey(p)}>
                {auth.busy === `remove-key-${p}` && <Loader2 className="animate-spin" />}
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
              id={keyFieldId(agent)}
              className="flex-1 font-mono text-xs"
              type="password"
              aria-label={`${providerName(provider)} API key`}
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button size="xs" variant="outline" type="submit" disabled={off || !key.trim()}>
              {auth.busy === "save-key" && <Loader2 className="animate-spin" />}
              {auth.busy === "save-key"
                ? "Saving…"
                : status.saved_providers?.includes(provider)
                  ? "Replace key"
                  : "Save key"}
            </Button>
          </form>
          <p className="text-muted-foreground text-xs">
            OpenCode's free models need no key. Keys are kept in this Mac's Keychain; a provider signed in with
            opencode auth login uses its own.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-1.5 rounded-card border p-3" data-testid="agent-account">
            <span className="text-ui font-medium">Account</span>
            <p className="text-muted-foreground text-xs">
              {signedIn
                ? `Signed in with your ${info.account}.`
                : status.sign_in === "running"
                  ? `Finish signing in to your ${info.account} in the browser.`
                  : status.sign_in === "failed"
                    ? "The last sign-in did not finish. Try again."
                    : `Sign in with your ${info.account}. The browser on this Mac opens.`}
            </p>
          </div>
          <div className="flex flex-col gap-1.5 rounded-card border p-3" data-testid="agent-key">
            <div className="flex items-center gap-2">
              <span className="text-ui font-medium">API key</span>
              {status.saved_key && <span className="text-muted-foreground text-ui">Saved on this Mac</span>}
              {status.saved_key && (
                <Button className="ml-auto" size="xs" variant="ghost" disabled={off} onClick={() => void removeKey()}>
                  {auth.busy === "remove-key" && <Loader2 className="animate-spin" />}
                  {auth.busy === "remove-key" ? "Removing…" : "Remove key"}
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
                id={keyFieldId(agent)}
                className="flex-1 font-mono text-xs"
                type="password"
                aria-label={info.keyName}
                placeholder={info.keyHint}
                autoComplete="off"
                spellCheck={false}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <Button size="xs" variant="outline" type="submit" disabled={off || !key.trim()}>
                {auth.busy === "save-key" && <Loader2 className="animate-spin" />}
                {auth.busy === "save-key" ? "Saving…" : status.saved_key ? "Replace key" : "Save key"}
              </Button>
            </form>
            <p className="text-muted-foreground text-xs">
              Kept in this Mac's Keychain. Used only while no {info.account} is signed in.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

function StatusRow({ status, account }: { status: AgentAuthStatus; account: string }) {
  const method = status.method === "account" ? account : status.method ? METHODS[status.method] : null;
  return (
    <div className="flex items-start gap-2" data-testid="agent-status">
      <span
        className={cn("mt-1.5 size-2 shrink-0 rounded-full", status.connected ? "bg-done" : "bg-faint")}
        aria-hidden
      />
      <div className="text-ui flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{status.connected ? "Connected" : "Not signed in"}</span>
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
