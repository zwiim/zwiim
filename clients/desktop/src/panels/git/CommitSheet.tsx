import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { GitStatusEntry } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { cn, plural } from "@/lib/utils";
import { statusLabel } from "./status";

/**
 * The commit form, in the sheet the uncommitted row opens: the changed files
 * (each can be left out), the message, and Commit (⌘↵). Never retried: an
 * unknown outcome is resolved by looking at the repository again.
 */
export function CommitSheetBody({
  workspaceId,
  branch,
  status,
  message,
  onMessage,
  excluded,
  onExcluded,
  toReview,
  onCommitted,
  onSettled,
}: {
  workspaceId: string;
  branch: string | null;
  status: GitStatusEntry[];
  /** Kept by the panel, so a draft survives the sheet closing. */
  message: string;
  onMessage(message: string): void;
  excluded: ReadonlySet<string>;
  onExcluded(next: Set<string>): void;
  /** Files with changes nobody kept or undid yet, and how many (0: the whole file). */
  toReview: ReadonlyMap<string, number>;
  onCommitted(files: number): void;
  /** After any attempt: look at the repository again. */
  onSettled(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const files = status.map((e) => e.file).filter((f) => !excluded.has(f));
  const canCommit = online && !committing && message.trim() !== "" && files.length > 0;
  const allIncluded = status.every((e) => !excluded.has(e.file));

  async function commit() {
    if (!canCommit) return;
    setCommitting(true);
    setError(null);
    try {
      const r = await controller.client.request("git.commit", {
        workspace_id: workspaceId,
        message: message.trim(),
        files,
      });
      onMessage("");
      onExcluded(new Set());
      onCommitted(r.committed_files);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCommitting(false);
      onSettled();
    }
  }

  const toggle = (file: string) => {
    const next = new Set(excluded);
    if (next.has(file)) next.delete(file);
    else next.add(file);
    onExcluded(next);
  };

  return (
    <div className="flex flex-col gap-2" data-testid="git-commit">
      <div className="pr-8">
        <h3 className="text-sm font-semibold">
          Commit {status.length} changed {status.length === 1 ? "file" : "files"}
        </h3>
        {branch && (
          <p className="text-muted-foreground text-xs">
            to <span className="font-mono">{branch}</span>
          </p>
        )}
      </div>
      <div className="flex flex-col" data-testid="git-status">
        <label className="text-muted-foreground flex h-7 items-center gap-2 px-1 text-xs">
          <input
            type="checkbox"
            checked={allIncluded}
            onChange={() => onExcluded(allIncluded ? new Set(status.map((e) => e.file)) : new Set())}
          />
          All
        </label>
        {status.map((e) => {
          const s = statusLabel(e.status);
          return (
            <label
              key={e.file}
              className="hover:bg-muted text-ui flex h-7 items-center gap-2 rounded-control px-1 transition-colors"
            >
              <input type="checkbox" checked={!excluded.has(e.file)} onChange={() => toggle(e.file)} />
              <span className={cn("w-3 shrink-0 font-mono text-xs font-semibold", s.className)} title={s.label}>
                {s.letter}
              </span>
              {/* The name first, the folder after it giving way: a long path never cuts off the file you tick. */}
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={e.file}>
                {e.file.slice(e.file.lastIndexOf("/") + 1)}
                <span className="text-muted-foreground ml-2">{e.file.slice(0, e.file.lastIndexOf("/") + 1)}</span>
              </span>
              <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                {toReview.has(e.file) ? (toReview.get(e.file) ? `${plural(toReview.get(e.file)!, "change", "changes")} to review` : "To review") : s.label}
              </span>
            </label>
          );
        })}
      </div>
      <textarea
        className="bg-background focus-visible:border-brand min-h-16 rounded-control border px-2.5 py-2 text-ui outline-none transition-colors"
        placeholder="Message"
        aria-label="Commit message"
        value={message}
        onChange={(e) => onMessage(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void commit();
          }
        }}
        disabled={committing}
      />
      <div className="flex items-center gap-2">
        <Button size="sm" variant="brand" onClick={() => void commit()} disabled={!canCommit}>
          {committing && <Loader2 className="animate-spin" />}
          Commit {files.length} {files.length === 1 ? "file" : "files"}
        </Button>
        <Kbd keys="Mod+Enter" />
        {!online && <span className="text-muted-foreground text-xs">Reconnect to commit</span>}
      </div>
      {error && (
        <p className="text-destructive text-xs" role="alert" data-testid="git-commit-error">
          {error}
        </p>
      )}
    </div>
  );
}
