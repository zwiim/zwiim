// How the user wants agents to open pull requests and name branches, in their
// own words, on the Instructions page. The host keeps them and adds them for
// agents however a chat was started, so a chat begun from a phone follows them
// too. Claude Code and Codex read these when a chat starts. Each saves itself.

import { MAX_PROMPT_BYTES, type HostSettingKey } from "@zwiim/sdk";
import { Textarea } from "@/components/ui/textarea";
import { useOnline } from "@/lib/host-context";
import { LoadError, useHostSettings, type HostValues } from "@/settings/host-settings";
import { FieldError, useDraft } from "@/settings/rows";

interface PromptDef {
  key: HostSettingKey;
  id: string;
  title: string;
  description: string;
  placeholder: string;
}

const PROMPTS: readonly PromptDef[] = [
  {
    key: "prompts.pull_request",
    id: "prompt-pull-request",
    title: "When opening a pull request",
    description: "Read when an agent opens a pull request.",
    placeholder: "Open pull requests as drafts. Start the title with the area changed.",
  },
  {
    key: "prompts.branch_name",
    id: "prompt-branch-name",
    title: "When naming a branch",
    description: "Agents rename the placeholder branch of a new worktree.",
    placeholder: "Start with the ticket number, like 123-fix-login.",
  },
];

const encoder = new TextEncoder();
const TOO_LONG = "Too long for the host to keep. Shorten it to save.";

export function PromptsSettings() {
  const { values, error, update } = useHostSettings();
  if (!values) return <LoadError error={error} />;
  return (
    <>
      {PROMPTS.map((p) => (
        <PromptField key={p.key} prompt={p} saved={text(values[p.key])} update={update} />
      ))}
    </>
  );
}

function PromptField({
  prompt: p,
  saved,
  update,
}: {
  prompt: PromptDef;
  saved: string;
  update(patch: HostValues): Promise<unknown>;
}) {
  const online = useOnline();
  const over = (draft: string) => encoder.encode(draft.trim()).length > MAX_PROMPT_BYTES;
  const draft = useDraft(saved, (value) => {
    const next = value.trim();
    if (over(value) || next === saved) return undefined;
    return update({ [p.key]: next === "" ? null : next });
  }, sameTrimmed, { disabled: !online });
  const tooLong = over(draft.value);
  return (
    <section className="flex flex-col gap-1.5 border-b py-3 last:border-b-0" data-setting-id={p.id} tabIndex={-1}>
      <label htmlFor={p.id} className="text-ui">
        {p.title}
      </label>
      <span className="text-muted-foreground text-xs">{p.description}</span>
      <Textarea
        id={p.id}
        rows={3}
        placeholder={p.placeholder}
        value={draft.value}
        disabled={!online}
        invalid={tooLong || !!draft.error}
        onChange={(e) => draft.onChange(e.target.value)}
        onFocus={draft.onFocus}
        onBlur={draft.onBlur}
      />
      <FieldError error={tooLong ? TOO_LONG : draft.error} />
    </section>
  );
}

const sameTrimmed = (a: string, b: string) => a.trim() === b.trim();

function text(v: HostValues[string] | undefined): string {
  return typeof v === "string" ? v : "";
}
