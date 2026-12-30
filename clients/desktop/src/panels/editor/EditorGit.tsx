import { useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceInfo } from "@zwiim/sdk";
import { cn } from "@/lib/utils";
import { DiffPanel, type DiffFocus } from "../DiffPanel";
import { GitPanel } from "../GitPanel";

/**
 * Git as a tab of the Editor: the commit graph with the commit form, and over it the review of a commit's files, which goes
 * back to that commit. The graph stays mounted under the review, so a message being written and the scroll are kept.
 */
export function EditorGit({ workspace, active, onOpenFile }: { workspace: WorkspaceInfo; active: boolean; onOpenFile(path: string): void }) {
  const [focus, setFocus] = useState<DiffFocus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const graph = useRef<HTMLDivElement>(null);
  const back = useRef(false);
  // The review took the focus with it: the commit it came from has it next, else the graph.
  useLayoutEffect(() => {
    if (reviewing || !back.current) return;
    back.current = false;
    (graph.current?.querySelector<HTMLElement>('[role="dialog"]') ?? graph.current?.querySelector<HTMLElement>('[role="listbox"]'))?.focus({ preventScroll: true });
  }, [reviewing]);
  return (
    <div className="absolute inset-0">
      <div ref={graph} className={cn("absolute inset-0", reviewing && "invisible")} inert={reviewing}>
        <GitPanel
          workspace={workspace}
          editor
          wide
          onOpenDiff={(path, commit) => {
            setFocus((f) => ({ path, commit, n: (f?.n ?? 0) + 1 }));
            setReviewing(true);
          }}
        />
      </div>
      {focus && (
        <div className={cn("absolute inset-0", !reviewing && "invisible")} inert={!reviewing}>
          <DiffPanel
            workspace={workspace}
            active={active && reviewing}
            paused={!reviewing}
            review
            onReview={(on) => {
              if (on) return;
              back.current = true;
              setReviewing(false);
            }}
            focus={focus}
            // The file as it is now: a commit's own lines are read here.
            onOpenFile={onOpenFile}
            onMissing={onOpenFile}
          />
        </div>
      )}
    </div>
  );
}
