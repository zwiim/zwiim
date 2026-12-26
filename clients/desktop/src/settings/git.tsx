// The Git & GitHub page: the host's GitHub sign-in, how the host names the
// branches it makes, whether removing a worktree takes its branch with it,
// whether archiving one deletes its folder, whether a plain `git push` sets its
// upstream, and whether a pull request offers Auto-merge. The host keeps all
// but the last, so a worktree made from a phone is named the same way as one
// made here; Auto-merge is this computer's own.

import { ARCHIVE_DELETES_FOLDER } from "@/constants";
import { GithubSettings } from "@/panels/Github";
import { useOnline } from "@/lib/host-context";
import { autoMergeButton, rememberAutoMergeButton } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { Input } from "@/components/ui/input";
import { LoadError, useHostSettings, type HostValues } from "@/settings/host-settings";
import { THIS_COMPUTER, type SettingMeta, type SettingsContext } from "@/settings/registry";
import { SegmentedRow, SettingGroup, SettingRow, SwitchRow, useDraft } from "@/settings/rows";

/** The prefix choice for no prefix; the host keeps it as unset. */
const NONE = "none";

/** A city stands in for the name the host picks, to show where the prefix goes. */
const EXAMPLE_CITY = "pune";

const SOURCES = [
  { value: NONE, label: "None" },
  { value: "github", label: "GitHub username" },
  { value: "custom", label: "Custom" },
];

export function GitPage({ ctx }: { ctx: SettingsContext }) {
  return (
    <>
      {ctx.githubOffered && (
        <>
          <SettingGroup title="GitHub" />
          <section className="flex flex-col gap-2 border-b py-3" data-setting-id="github-account" tabIndex={-1}>
            <GithubSettings remote={ctx.remote} />
          </section>
        </>
      )}
      {(ctx.gitSettings || ctx.advancedSettings || ctx.autoMerge) && (
        <GitRows
          gitSettings={ctx.gitSettings}
          keepFolder={ctx.keepFolder}
          pushSettings={ctx.advancedSettings}
          autoMerge={ctx.autoMerge}
        />
      )}
    </>
  );
}

function GitRows({
  gitSettings,
  keepFolder,
  pushSettings,
  autoMerge,
}: {
  gitSettings: boolean;
  /** The host can archive a worktree and keep its folder. */
  keepFolder: boolean;
  /** The host keeps whether a plain push sets its upstream (capability `settings.advanced`). */
  pushSettings: boolean;
  autoMerge: boolean;
}) {
  const online = useOnline();
  const { values, error, update } = useHostSettings();
  const hostRows = gitSettings || pushSettings;
  if (hostRows && !values) return <LoadError error={error} />;
  return (
    <>
      {gitSettings && values && (
        <>
          <SettingGroup title="Branches" />
          <BranchPrefix values={values} online={online} update={update} />
          <SwitchRow
            setting={{
              id: "delete-branch-on-remove",
              title: "Delete the branch when removing a worktree",
              description: "Only when its pull request merged or every commit is pushed. Otherwise the branch stays.",
            }}
            testId="delete-branch-on-remove"
            checked={values["git.delete_branch_on_remove"] === true}
            disabled={!online}
            onChange={(on) => update({ "git.delete_branch_on_remove": on })}
          />
          {keepFolder && (
            <SwitchRow
              setting={{
                id: "archive-deletes-checkout",
                title: ARCHIVE_DELETES_FOLDER,
                description: "Off hides it instead, with every file kept on this Mac, so you can restore it.",
              }}
              testId="archive-deletes-checkout"
              checked={values["git.archive_deletes_checkout"] !== false}
              disabled={!online}
              onChange={(on) => update({ "git.archive_deletes_checkout": on ? null : false })}
            />
          )}
        </>
      )}
      {((pushSettings && values) || autoMerge) && <SettingGroup title="Pushing and merging" />}
      {pushSettings && values && (
        <SwitchRow
          setting={{
            id: "push-sets-upstream",
            title: "Set upstream on plain git push",
            description:
              "A worktree's first git push, from a terminal, script or agent, creates its branch on the remote and tracks it.",
          }}
          testId="push-sets-upstream"
          checked={values["git.push_sets_upstream"] !== false}
          disabled={!online}
          onChange={(on) => update({ "git.push_sets_upstream": on ? null : false })}
        />
      )}
      {autoMerge && (
        <AutoMergeToggle
          setting={{
            id: "auto-merge",
            title: "Auto-merge",
            scope: THIS_COMPUTER,
            description:
              "Offer Auto-merge on a pull request still waiting on checks or review, so GitHub merges it once they pass. " +
              "The repository must allow auto-merge on GitHub. Off leaves only Merge.",
          }}
        />
      )}
    </>
  );
}

/** Where new branches' prefix comes from; a custom one is typed below and saves itself. */
function BranchPrefix({
  values,
  online,
  update,
}: {
  values: HostValues;
  online: boolean;
  update(patch: HostValues): Promise<unknown>;
}) {
  const source = text(values["git.branch_prefix"]) || NONE;
  const saved = text(values["git.branch_prefix_custom"]);
  const custom = useDraft(
    saved,
    (draft) => {
      const next = draft.trim();
      // A prefix git would not take is kept as typed and said why here, never sent mid-typing.
      if (next === saved || prefixProblem(next)) return undefined;
      return update({ "git.branch_prefix_custom": next === "" ? null : next });
    },
    (a, b) => a.trim() === b.trim(),
    { disabled: !online },
  );
  const problem = prefixProblem(custom.value.trim());
  const example =
    source === "custom" && saved
      ? `${saved.replace(/\/+$/, "")}/${EXAMPLE_CITY}`
      : source === "github"
        ? `your-username/${EXAMPLE_CITY}`
        : EXAMPLE_CITY;
  return (
    <>
      <SegmentedRow
        setting={{
          id: "branch-prefix",
          title: "Branch name prefix",
          description: `New branches look like ${example}. The folder keeps the plain name.`,
        }}
        value={source}
        options={SOURCES}
        disabled={!online}
        onChange={(v) => update({ "git.branch_prefix": v === NONE ? null : v })}
        below={
          source === "github" ? (
            <p className="text-muted-foreground text-xs">
              Uses the account GitHub is signed in as on the host. Until it is, new branches have no prefix.
            </p>
          ) : undefined
        }
      />
      {source === "custom" && (
        <SettingRow
          setting={{
            id: "branch-prefix-custom",
            title: "Custom prefix",
            description: "Letters, digits, . _ - and / between parts.",
          }}
          error={problem ?? custom.error}
        >
          <Input
            aria-label="Custom prefix"
            className="w-48 font-mono"
            placeholder="team/name"
            value={custom.value}
            disabled={!online}
            invalid={!!problem || !!custom.error}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => custom.onChange(e.target.value)}
            onFocus={custom.onFocus}
            onBlur={custom.onBlur}
            onKeyDown={(e) => {
              if (e.key === "Enter") custom.flush();
            }}
          />
        </SettingRow>
      )}
    </>
  );
}

export function AutoMergeToggle({ setting }: { setting: SettingMeta }) {
  const on = usePref(autoMergeButton);
  return <SwitchRow setting={setting} testId="auto-merge" checked={on} onChange={rememberAutoMergeButton} />;
}

/** Longest prefix the host takes (`MAX_PREFIX` in runtime/host/src/settings.rs). */
const MAX_PREFIX = 40;

/**
 * Why git would not take `prefix`, as the host checks it (`valid_prefix`):
 * slash-separated parts of letters, digits, . _ and -, none empty, none
 * starting with "." or ending in ".lock", no "..", a trailing "/" aside.
 * Empty clears it, so it is fine.
 */
export function prefixProblem(prefix: string): string | null {
  const p = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  if (prefix === "") return null;
  if (/\s/.test(p)) return `Git won't take spaces in a branch name. Try ${p.replace(/\s+/g, "-")}.`;
  if (p.length > MAX_PREFIX) return `At most ${MAX_PREFIX} characters.`;
  const parts = p.split("/");
  const ok =
    p !== "" &&
    !p.includes("..") &&
    parts.every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock") && /^[A-Za-z0-9._-]+$/.test(part));
  return ok ? null : "Use letters, digits, . _ and -, with / between parts.";
}

function text(v: HostValues[string]): string {
  return typeof v === "string" ? v : "";
}
