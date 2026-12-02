import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  hasCapability,
  instructionCounter,
  instructionsErrorText,
  instructionTooLong,
  type InstructionTexts,
  type InstructionsChange,
  type UserInstructions,
} from "@zwiim/sdk";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { FieldError, SettingGroup, useDraft } from "@/settings/rows";

export function useInstructionsOffered(): boolean {
  return useHost((s) => hasCapability(s.connection.compat, "host.instructions"));
}

/**
 * The Instructions page: what the user tells their agents, for every
 * repository (the Host-wide texts, then how agents open pull requests and
 * name branches, which `prompts` draws) and for the selected workspace's
 * repository, which its worktrees share. Every field saves itself.
 */
export function InstructionsPage({
  workspaceId,
  instructions,
  prompts,
}: {
  workspaceId: string | null;
  /** The Host keeps the user's instructions (`host.instructions`). */
  instructions: boolean;
  /** The pull request and branch prompts, when the Host keeps them. */
  prompts?: ReactNode;
}) {
  return (
    <>
      <p className="text-muted-foreground text-xs">
        Zwiim adds these to what it tells your agents. New chats use changes right away; open ones after a few idle
        minutes.
      </p>
      {instructions ? (
        <InstructionsSettings workspaceId={workspaceId} prompts={prompts} />
      ) : (
        <>
          <SettingGroup title="Every repository" />
          {prompts}
        </>
      )}
    </>
  );
}

function InstructionsSettings({ workspaceId, prompts }: { workspaceId: string | null; prompts?: ReactNode }) {
  const controller = useController();
  const workspaces = useHost((s) => s.workspaces);
  const [value, setValue] = useState<UserInstructions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    controller.client
      .request("host.instructions", {})
      .then((v) => live && setValue(v))
      .catch((e) => live && setLoadError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [controller]);

  const selected = workspaces?.find((w) => w.workspace_id === workspaceId) ?? null;
  const rootId = selected ? (selected.parent_workspace_id ?? selected.workspace_id) : null;
  const root = workspaces?.find((w) => w.workspace_id === rootId && !w.removed) ?? null;

  const save = async (change: InstructionsChange) => {
    try {
      setValue(await controller.client.request("host.instructions.set", change));
    } catch (e) {
      throw new Error(instructionsErrorText(e) ?? errorMessage(e));
    }
  };
  const none: InstructionTexts = { general: null, resolve_conflicts: null };
  return (
    <>
      <SettingGroup title="Every repository" />
      {value ? (
        <ScopeFields idPrefix="instructions" saved={value.host} onSave={(texts) => save({ scope: "host", ...texts })} />
      ) : loadError ? (
        <FieldError error={loadError} />
      ) : (
        <p className="text-muted-foreground text-xs">Loading…</p>
      )}
      {prompts}
      {value && root && (
        <>
          <SettingGroup title={`${root.alias ?? root.name} only`} />
          <p className="text-muted-foreground text-xs">Added after the ones above. Its worktrees use these too.</p>
          {/* Keyed so another repository starts from its own texts. */}
          <ScopeFields
            key={root.workspace_id}
            idPrefix="instructions-repo"
            saved={value.workspaces[root.workspace_id] ?? none}
            onSave={(texts) => save({ scope: "workspace", workspace_id: root.workspace_id, ...texts })}
          />
        </>
      )}
    </>
  );
}

type Drafts = { [K in keyof InstructionTexts]: string };

const FIELDS: { key: keyof InstructionTexts; id: string; label: string; placeholder: string }[] = [
  { key: "general", id: "general", label: "For every chat", placeholder: "Run the tests before you finish." },
  {
    key: "resolve_conflicts",
    id: "conflicts",
    label: "When resolving conflicts",
    placeholder: "Keep our lockfile; regenerate it after.",
  },
];

/**
 * One scope's texts. The Host takes both at once, so a field that saves
 * sends what the other holds too (its own text, unless that is too long).
 */
function ScopeFields({
  idPrefix,
  saved,
  onSave,
}: {
  idPrefix: string;
  saved: InstructionTexts;
  onSave(texts: Drafts): Promise<void>;
}) {
  // What each field holds now, once typed in; an untouched field sends what the Host keeps.
  const latest = useRef<Partial<Drafts>>({});
  const kept: Drafts = { general: saved.general ?? "", resolve_conflicts: saved.resolve_conflicts ?? "" };
  const keptRef = useRef(kept);
  keptRef.current = kept;
  const send = (key: keyof InstructionTexts, draft: string) => {
    latest.current[key] = draft;
    if (instructionTooLong(draft) || draft === keptRef.current[key]) return undefined;
    const texts = { ...keptRef.current };
    for (const f of FIELDS) {
      const other = latest.current[f.key] ?? keptRef.current[f.key];
      texts[f.key] = instructionTooLong(other) ? keptRef.current[f.key] : other;
    }
    return onSave(texts);
  };
  return (
    <>
      {FIELDS.map((f) => (
        <InstructionField
          key={f.key}
          id={`${idPrefix}-${f.id}`}
          label={f.label}
          placeholder={f.placeholder}
          saved={kept[f.key]}
          onType={(draft) => (latest.current[f.key] = draft)}
          commit={(draft) => send(f.key, draft)}
        />
      ))}
    </>
  );
}

function InstructionField({
  id,
  label,
  placeholder,
  saved,
  onType,
  commit,
}: {
  id: string;
  label: string;
  placeholder: string;
  saved: string;
  onType(draft: string): void;
  commit(draft: string): Promise<void> | undefined;
}) {
  const online = useOnline();
  const draft = useDraft(saved, commit, undefined, { disabled: !online });
  const tooLong = instructionTooLong(draft.value);
  return (
    <section className="flex flex-col gap-1.5 border-b py-3 last:border-b-0" data-setting-id={id} tabIndex={-1}>
      <div className="flex items-baseline gap-2">
        <label htmlFor={id} className="text-ui flex-1">
          {label}
        </label>
        <span className={`${tooLong ? "text-destructive" : "text-muted-foreground"} text-2xs tabular-nums`}>
          {instructionCounter(draft.value)}
        </span>
      </div>
      <Textarea
        id={id}
        rows={3}
        placeholder={placeholder}
        value={draft.value}
        disabled={!online}
        invalid={!!tooLong || !!draft.error}
        onChange={(e) => {
          onType(e.target.value);
          draft.onChange(e.target.value);
        }}
        onFocus={draft.onFocus}
        onBlur={draft.onBlur}
      />
      <FieldError error={tooLong || draft.error} />
    </section>
  );
}
