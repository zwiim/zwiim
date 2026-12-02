import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { DiffFile, GitLogEntry } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { errorMessage, useController } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { ListSkeleton } from "@/panels/DiffPanel";
import { LETTER, splitPath } from "@/panels/diff/scope";
import { RefPill } from "./lanes";
import { relativeTime } from "./status";

/**
 * A commit in the sheet a graph row opens: its message, author, time, parents
 * (each opens its own details when it is listed), refs and the files it
 * changed. A file opens as that commit changed it in the panel's review.
 */
export function DetailSheetBody({
  workspaceId,
  entry,
  lane,
  listed,
  onShow,
  onOpenDiff,
}: {
  workspaceId: string;
  entry: GitLogEntry;
  /** The row's lane, for its pills. */
  lane: number;
  /** Whether a commit is in the list, so its link can show it. */
  listed(sha: string): boolean;
  onShow(sha: string): void;
  onOpenDiff?(path: string, commit: string): void;
}) {
  const controller = useController();
  const [files, setFiles] = useState<{ sha: string; files: DiffFile[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const sha = entry.full_hash;

  useEffect(() => {
    let live = true;
    setError(null);
    setCopied(false);
    controller
      .loadDiff(workspaceId, undefined, { scope: "commit", commit: sha, renames: true })
      .then((d) => live && setFiles({ sha, files: d.files, truncated: d.truncated }))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [controller, workspaceId, sha]);

  const [subject = "", ...rest] = entry.message.trim().split("\n");
  const body = rest.join("\n").trim();
  const shown = files?.sha === sha ? files : null;

  return (
    <div className="flex flex-col gap-2" data-testid="git-detail">
      <div className="pr-8">
        <h3 className="text-sm font-semibold break-words">{subject}</h3>
        <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs">
          <span className="font-mono">{entry.hash}</span>
          <span aria-hidden>·</span>
          <span>{entry.author}</span>
          <span aria-hidden>·</span>
          <time dateTime={entry.date} title={new Date(entry.date).toLocaleString()}>
            {relativeTime(entry.date)}
          </time>
          {entry.pushed === false && (
            <>
              <span aria-hidden>·</span>
              <span className="text-brand">not pushed</span>
            </>
          )}
        </p>
      </div>
      {body && <p className="text-ui text-prose whitespace-pre-wrap">{body}</p>}
      {(entry.refs?.length ?? 0) > 0 && (
        <div className="flex flex-wrap gap-1">
          {entry.refs!.map((r) => (
            <RefPill key={`${r.kind}:${r.name}`} gitRef={r} lane={lane} />
          ))}
        </div>
      )}
      {(entry.parents?.length ?? 0) > 0 && (
        <p className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
          {entry.parents!.length > 1 ? "Parents" : "Parent"}
          {entry.parents!.map((p) =>
            listed(p) ? (
              <button
                key={p}
                type="button"
                className="text-brand rounded-chip font-mono hover:underline"
                aria-label={`Show parent ${p.slice(0, 7)}`}
                onClick={() => onShow(p)}
              >
                {p.slice(0, 7)}
              </button>
            ) : (
              <span key={p} className="font-mono" title="Older than the commits listed">
                {p.slice(0, 7)}
              </span>
            ),
          )}
        </p>
      )}
      <section aria-label="Files changed" className="flex flex-col">
        <h4 className="text-faint text-2xs py-1 font-semibold tracking-wide uppercase">
          {shown ? `${shown.files.length}${shown.truncated ? "+" : ""} ${shown.files.length === 1 ? "file" : "files"} changed` : "Files changed"}
        </h4>
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        {!shown && !error && <ListSkeleton rows={3} />}
        {shown?.files.map((f) => {
          const letter = LETTER[f.change];
          const [dir, name] = splitPath(f.path);
          return (
            <button
              key={f.path}
              type="button"
              className="hover:bg-muted text-ui flex h-7 min-w-0 items-center gap-2 rounded-control px-1 text-left transition-colors disabled:cursor-default"
              disabled={!onOpenDiff}
              title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}
              onClick={() => onOpenDiff?.(f.path, sha)}
            >
              <span className={cn("w-3 shrink-0 font-mono text-xs font-semibold", letter.className)} aria-label={letter.label}>
                {letter.letter}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                <span className="text-muted-foreground">{dir}</span>
                {name}
              </span>
              {f.additions !== null && <span className="text-done shrink-0 text-xs tabular-nums">+{f.additions}</span>}
              {f.deletions !== null && <span className="text-destructive shrink-0 text-xs tabular-nums">−{f.deletions}</span>}
            </button>
          );
        })}
      </section>
      <div className="flex items-center gap-2 pt-1">
        {onOpenDiff && shown && shown.files.length > 0 && (
          <Button size="sm" variant="secondary" onClick={() => onOpenDiff(shown.files[0]!.path, sha)}>
            Review changes
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void navigator.clipboard?.writeText(sha).then(() => setCopied(true), () => {})}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy hash"}
        </Button>
      </div>
    </div>
  );
}
