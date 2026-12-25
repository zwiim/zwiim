import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CircleX, CornerDownLeft, FolderGit2, ListChecks, Loader2, Paperclip, X } from "lucide-react";
import {
  askFirstMode,
  currentMode,
  hasCapability,
  isClientError,
  MODE_KIND,
  modeOfKind,
  type BaseFetch,
  type PromptBlock,
  type WorkspaceInfo,
  type WorktreeBases,
} from "@zwiim/sdk";
import { PendingAttachments } from "@/attachments/AttachmentChip";
import { pastedFiles } from "@/attachments/long-paste";
import { UPLOAD_FAILED_MESSAGE, usePendingAttachments } from "@/attachments/usePendingAttachments";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { hint, matches, shortcut } from "@/lib/shortcuts";
import { autoConvertLongText, sendKey } from "@/lib/prefs";
import { isSendKey } from "@/lib/send-key";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { BasePicker, baseText, type WorktreeBase } from "./BasePicker";
import { ControlSelect } from "./OptionsBar";
import { NewSessionControls, startParams, useNewSessionAgent } from "./SessionPanel";
import { useSlashMenu } from "./SlashCommands";

/** How long the finished steps stay before the dialog closes, so "Created …" is seen. */
const DONE_MS = 700;

/** The start step when there is a task but no agent to give it to; Try again starts it once one is ready. */
const NO_AGENT = "No agent is ready yet. Set one up, then try again.";

type StepState = "pending" | "wait" | "ok" | "warn" | "bad";
type Steps = {
  fetch: StepState;
  create: StepState;
  /** Null when no session starts (no task). */
  start: StepState | null;
  fetched?: BaseFetch;
  created?: WorkspaceInfo;
  createError?: string;
  startError?: string;
};

/** The fetch step's words: what was fetched, or plainly why not and what was used instead. */
export function fetchLine(fetch: BaseFetch | undefined, base: string): string {
  if (!fetch || fetch.status === "skipped") return `Starting from ${base}`;
  if (fetch.status === "fetched") return `Fetched ${fetch.branch}`;
  return `${fetch.message}. Using the copy of ${fetch.branch} on this Mac.`;
}

/**
 * A new worktree of a repository, task first (spec §8, v15). The Host fetches the base, creates the worktree
 * (it picks the name) and, with a task, a session starts there; each shows as a step. A failed fetch is said
 * plainly; a session that fails to start keeps the worktree, and Try again only starts the session.
 */
export function NewWorktree({
  rootId,
  inline = false,
  onClose,
  onCreated,
  onStarted,
}: {
  /** The repository preselected. */
  rootId: string;
  /**
   * In the window's middle when nothing is open ("What should we work on?", spec §9.2.4) rather
   * than a dialog: no close button, no focus taken, and nothing to close when it is done.
   */
  inline?: boolean;
  onClose(): void;
  onCreated(workspaceId: string): void;
  onStarted(workspaceId: string, sessionId: string): void;
}) {
  const controller = useController();
  const online = useOnline();
  const workspaces = useHost((s) => s.workspaces);
  const options = useHost((s) => hasCapability(s.connection.compat, "workspace.worktree_options"));
  // Only a Git repository has worktrees.
  const roots = (workspaces ?? []).filter((w) => w.kind === "root" && !w.removed && w.is_git_repo);
  const [repo, setRepo] = useState(rootId);
  const [bases, setBases] = useState<WorktreeBases | null>(null);
  const [base, setBase] = useState<WorktreeBase | null>(null);
  const [setupScript, setSetupScript] = useState<string | null>(null);
  const [runSetup, setRunSetup] = useState(true);
  const [text, setText] = useState("");
  const sendMode = usePref(sendKey);
  const [steps, setSteps] = useState<Steps | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useNewSessionAgent();
  const { agents, agent, advertised, start } = picker;
  const agentName = agents?.find((a) => a.agent === agent)?.name ?? "the agent";
  const noAgent = agents !== null && agent === null;
  const attachments = usePendingAttachments();
  const fileInput = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const slash = useSlashMenu({ text, setText, area, commands: picker.commands, below: true });
  const prompt = text.trim();
  const task = prompt !== "" || attachments.files.length > 0;
  // A session starts only with a task and an agent to take it.
  const starts = task && agent !== null;
  // With no agent, nothing new can be given as a task (a task typed before that was known is kept).
  const taskBlocked = noAgent && !steps?.created;
  // A task waits for the agents to be read before it can be sent.
  const agentsLoading = task && agents === null;
  // Plan is the agent's own plan mode, or Codex's plan switch.
  const planMode = modeOfKind(advertised?.modes ?? null, MODE_KIND.plan);
  const canPlan = !!planMode || advertised?.plan != null;
  const planning = currentMode(start?.shown.modes ?? null)?.kind === MODE_KIND.plan || start?.shown.plan === true;
  const created = steps?.created ?? null;
  const done = useRef<number | null>(null);

  useEffect(() => () => window.clearTimeout(done.current ?? undefined), []);

  useEffect(() => {
    let live = true;
    setBases(null);
    setBase(null);
    controller.client
      .request("git.branches", { workspace_id: repo })
      .then((b) => {
        if (!live) return;
        setBases(b);
        setBase(b.default ? { kind: "branch", name: b.default } : null);
      })
      .catch(() => {
        // Without the list the worktree starts from the root's HEAD.
        if (live) setBases({ local: [], remote: [], default: null });
      });
    return () => {
      live = false;
    };
  }, [controller, repo]);

  // The switch shows only where the repository has a setup script to skip.
  useEffect(() => {
    setSetupScript(null);
    if (!options) return;
    let live = true;
    controller.client.request("repository.settings.get", { workspace_id: repo }).then(
      (s) => {
        const script = s.values["scripts.setup"];
        if (live) setSetupScript(typeof script === "string" && script.trim() ? script.trim() : null);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [controller, repo, options]);

  function attach(files: Iterable<File>) {
    if (!attachments.enabled) return;
    setError(null);
    attachments.add(files);
  }

  function togglePlan() {
    if (!canPlan || !advertised) return;
    const modes = advertised.modes ?? null;
    if (planMode && modes) {
      // Out of plan goes to the mode that asks first: the start mode may be plan itself.
      const off = askFirstMode(modes)?.value ?? modes.values.find((v) => v.kind !== MODE_KIND.plan)?.value;
      if (planning && off) picker.pick({ mode_id: off });
      else if (!planning) picker.pick({ mode_id: planMode.value });
    } else picker.pick({ plan: !planning });
  }

  function finish() {
    if (!inline) done.current = window.setTimeout(onClose, DONE_MS);
  }

  async function create() {
    if (pending || !online || bases === null || agentsLoading) return;
    setPending(true);
    setError(null);
    let worktree = created;
    try {
      if (!worktree) {
        setSteps({ fetch: "wait", create: "pending", start: task ? "pending" : null });
        let reply;
        try {
          reply = await controller.createWorktree(repo, {
            ...(base?.kind === "branch" ? { base: base.name } : {}),
            ...(base?.kind === "pr" && options ? { from_pr: base.number } : {}),
            ...(options && setupScript !== null && !runSetup ? { run_setup: false } : {}),
          });
        } catch (e) {
          setSteps({ fetch: "pending", create: "bad", start: null, createError: errorMessage(e) });
          return;
        }
        const { fetch, ...info } = reply;
        worktree = info;
        setSteps({
          fetch: fetch?.status === "failed" ? "warn" : "ok",
          create: "ok",
          start: task ? "wait" : null,
          fetched: fetch,
          created: info,
        });
        // Inline, the new worktree opens with its chat, once that started (or right away without a task).
        if (!inline || !task) onCreated(info.workspace_id);
      }
      if (!task) {
        finish();
        return;
      }
      if (!starts) {
        // The worktree stays and the task with it, for when an agent is ready.
        setSteps((s) => s && { ...s, start: "bad", startError: NO_AGENT });
        return;
      }
      const target = worktree.workspace_id;
      setSteps((s) => s && { ...s, start: "wait", startError: undefined });
      // The files go into the new worktree, so they upload once it exists.
      const files = attachments.files.length > 0 ? await attachments.upload(target) : [];
      if (files === null) {
        setSteps((s) => s && { ...s, start: "bad", startError: UPLOAD_FAILED_MESSAGE });
        return;
      }
      const blocks: PromptBlock[] = [...(prompt ? [{ type: "text" as const, text: prompt }] : []), ...files];
      const params = startParams(picker, target, blocks, crypto.randomUUID());
      if (!params) {
        setSteps((s) => s && { ...s, start: "bad", startError: NO_AGENT });
        return;
      }
      onStarted(target, await controller.startSession(params));
      setSteps((s) => s && { ...s, start: "ok" });
      finish();
    } catch (e) {
      if (isClientError(e, "attachment_not_found")) attachments.forgetUploads();
      setSteps((s) => s && { ...s, start: "bad", startError: errorMessage(e) });
    } finally {
      setPending(false);
    }
  }

  const locked = pending || created !== null;
  const failedStart = steps?.start === "bad";
  const label = created ? "Try again" : task && !noAgent ? "Create and start" : "Create worktree";

  const drop = {
    onDragOver: (e: React.DragEvent) => {
      if (attachments.enabled && !locked && !taskBlocked && e.dataTransfer.types.includes("Files")) e.preventDefault();
    },
    onDrop: (e: React.DragEvent) => {
      if (!attachments.enabled || locked || taskBlocked || e.dataTransfer.files.length === 0) return;
      e.preventDefault();
      attach(e.dataTransfer.files);
    },
  };
  const body = (
    <>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2.5" data-dialog-header>
        <FolderGit2 className="text-muted-foreground ml-1 size-4 shrink-0" />
        <ControlSelect
          className="text-foreground text-sm font-medium"
          label="Repository"
          value={repo}
          disabled={locked}
          onChange={setRepo}
          options={roots.map((w) => ({ value: w.workspace_id, label: w.alias ?? w.name }))}
        />
        <span className="text-muted-foreground text-sm">from</span>
        <BasePicker repo={repo} bases={bases} value={base} prs={options} disabled={locked} onChange={setBase} />
        {!inline && (
          <Button className="ml-auto" size="icon-sm" variant="ghost" title="Close" disabled={pending} onClick={onClose}>
            <X />
          </Button>
        )}
      </div>
      <div className="relative">
        <textarea
          ref={area}
          className={cn(
            "placeholder:text-muted-foreground block w-full resize-none bg-transparent px-4 pt-3 pb-1 leading-relaxed outline-none disabled:opacity-60",
            inline ? "min-h-24" : "min-h-36",
          )}
          placeholder={
            taskBlocked
              ? "Set up an agent to give it a task"
              : inline
                ? "Describe a task. It gets its own worktree and chat."
                : "What should the agent do here? Leave it empty to just create the worktree."
          }
          aria-label="What should the agent do here?"
          autoFocus={!inline}
          value={text}
          disabled={locked || taskBlocked}
          onChange={(e) => {
            setText(e.target.value);
            slash.track(e);
          }}
          onSelect={slash.track}
          onPaste={(e) => {
            if (!attachments.enabled || taskBlocked) return;
            const files = pastedFiles(e.clipboardData, autoConvertLongText());
            if (!files) return;
            e.preventDefault();
            attach(files);
          }}
          onKeyDown={(e) => {
            if (slash.onKeyDown(e)) return;
            if (isSendKey(e, sendMode)) {
              e.preventDefault();
              void create();
            } else if (matches(e, shortcut("cycle-mode").combo) && canPlan) {
              e.preventDefault();
              togglePlan();
            } else if (attachments.enabled && matches(e, shortcut("attach").combo)) {
              e.preventDefault();
              fileInput.current?.click();
            }
          }}
        />
        {slash.menu}
      </div>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        data-testid="attachment-input"
        onChange={(e) => {
          if (e.target.files) attach(e.target.files);
          e.target.value = "";
        }}
      />
      {planning && (
        <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2" data-testid="plan-mode">
          <span className="flex h-7 items-center gap-1.5 bg-brand-soft text-brand rounded-md px-2 text-xs">
            <ListChecks className="size-3.5" /> Plan mode
            <button className="hover:text-foreground rounded-sm transition-colors" aria-label="Leave plan mode" onClick={togglePlan}>
              <X className="size-3" />
            </button>
          </span>
        </div>
      )}
      <PendingAttachments
        className="px-4 pb-2"
        files={attachments.files}
        errors={attachments.errors}
        disabled={locked}
        onRemove={attachments.remove}
      />
      <div className="text-muted-foreground flex items-center gap-3 px-4 pb-3 text-xs">
        <span className="min-w-0 flex-1 truncate">
          Gets its own folder and branch · named when it’s created
        </span>
        {options && setupScript !== null && (
          <span className="flex min-w-0 items-center gap-2" title="From the repository's settings">
            <Switch checked={runSetup} onChange={setRunSetup} label="Run setup" disabled={locked} />
            <span className="shrink-0">Run setup</span>
            <code className="bg-muted max-w-48 truncate rounded px-1 font-mono text-2xs" title={setupScript}>
              {setupScript}
            </code>
          </span>
        )}
      </div>
      {steps && <StepList steps={steps} base={baseText(base)} agent={agentName} setup={options && setupScript !== null && runSetup} />}
      {noAgent && (!created || task) && (
        <div className="bg-muted/60 text-muted-foreground mx-4 mb-2 flex items-center gap-2 rounded-md px-3 py-2 text-xs" role="note">
          <AlertTriangle className="text-warn size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {created
              ? "No agent is set up yet. Set one up, check again, then Try again to start the task."
              : "No agent is set up yet. You can still create the worktree and start a session later."}
          </span>
          <button
            className="hover:text-foreground shrink-0 underline underline-offset-2 transition-colors"
            onClick={() => void controller.refreshAgents().catch(() => {})}
          >
            Check again
          </button>
        </div>
      )}
      {error && (
        <p className="text-destructive px-4 pb-2 text-xs" role="alert">
          {error}
        </p>
      )}
      {failedStart ? (
        <div className="flex items-center justify-end gap-2 px-3 pb-3">
          {!inline && (
            <Button size="sm" variant="ghost" onClick={onClose}>
              Close; I’ll start it later
            </Button>
          )}
          <Button size="sm" variant="brand" disabled={pending || !online} onClick={() => void create()}>
            {pending && <Loader2 className="animate-spin" />}
            Try again
          </Button>
        </div>
      ) : (
        <div className={cn("flex shrink-0 items-center gap-1", inline ? "px-2 pb-2" : "h-13 border-t px-2.5")}>
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            {!noAgent && <NewSessionControls picker={picker} disabled={!online || locked} />}
          </div>
          {!noAgent && (
            <Button
              className="shrink-0"
              size="icon-sm"
              variant="ghost"
              title={attachments.enabled ? `Attach files (${hint("attach")})` : "This host cannot take attachments yet. Update the host."}
              aria-label="Attach files"
              disabled={locked || !attachments.enabled}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip />
            </Button>
          )}
          <Button
            className="shrink-0"
            size="sm"
            variant="brand"
            disabled={pending || !online || bases === null || created !== null || agentsLoading}
            onClick={() => void create()}
          >
            {pending && <Loader2 className="animate-spin" />}
            {label}
            {!pending && <CornerDownLeft className="opacity-60" />}
          </Button>
        </div>
      )}
    </>
  );
  // A component made here would mount afresh on every render (and lose the typing): one tree, two frames.
  return inline ? (
    <section
      className="bg-popover rounded-composer shadow-pop flex flex-col border"
      aria-label="New task"
      data-testid="home-composer"
      {...drop}
    >
      {body}
    </section>
  ) : (
    <Dialog className="max-w-2xl" aria-label="New worktree" dismissible={!pending} onClose={onClose} {...drop}>
      {body}
    </Dialog>
  );
}

/** Fetch, create, start: each with how it went. */
function StepList({ steps, base, agent, setup }: { steps: Steps; base: string; agent: string; setup: boolean }) {
  const w = steps.created;
  return (
    <div className="mx-4 mb-2 flex flex-col gap-1.5 border-t pt-2 text-xs" aria-live="polite" data-testid="worktree-steps">
      <Step state={steps.fetch}>
        {steps.fetch === "wait"
          ? "Fetching the base…"
          : steps.fetch === "pending"
            ? "Fetch the base"
            : fetchLine(steps.fetched, w?.base_branch ?? base)}
      </Step>
      <Step state={steps.create}>
        {steps.create === "bad" ? (
          <>The worktree wasn’t created: {steps.createError}</>
        ) : w ? (
          <>
            Created <b className="font-medium">{w.name}</b> · branch <code className="font-mono">{w.branch}</code>
          </>
        ) : (
          "Create the worktree"
        )}
      </Step>
      {steps.start !== null && (
        <Step state={steps.start}>
          {steps.start === "bad"
            ? `The session didn’t start: ${steps.startError}`
            : steps.start === "wait"
              ? `Starting ${agent}…`
              : steps.start === "ok"
                ? "Started the session"
                : "Start the session"}
        </Step>
      )}
      {w && setup && steps.start !== "bad" && (
        <p className="text-muted-foreground">Setup runs in the new worktree’s terminal; you can watch it there.</p>
      )}
    </div>
  );
}

function Step({ state, children }: { state: StepState; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "flex items-start gap-2",
        state === "pending" && "text-muted-foreground",
        state === "warn" && "text-warn-text",
        state === "bad" && "text-destructive",
      )}
      data-state={state}
      {...(state === "bad" || state === "warn" ? { role: "alert" } : {})}
    >
      <span className="mt-px flex size-3.5 shrink-0 items-center justify-center">
        {state === "ok" && <Check className="text-done size-3.5" aria-label="Done" />}
        {state === "warn" && <AlertTriangle className="size-3.5" aria-label="Warning" />}
        {state === "bad" && <CircleX className="size-3.5" aria-label="Failed" />}
        {state === "wait" && <Loader2 className="size-3.5 animate-spin" aria-label="Working" />}
        {state === "pending" && <span className="bg-faint size-1.5 rounded-full" />}
      </span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}
