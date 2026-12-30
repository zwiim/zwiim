// One review row's changes, opened under it: the file's hunks, in the layout
// the review's header sets, fetched as the review compares them.

import { Fragment, useEffect, useMemo, useState } from "react";
import { fullFile, type DiffFile, type DiffRequest, type FileLine } from "@zwiim/sdk";
import { unmodifiedLines } from "@/constants";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { diffLayout } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { FileChanges } from "../FileChanges";

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/;

/** The patch's hunks, each as lines, and how many unchanged lines lie between it and the next. */
function hunksOf(patch: string | null): { lines: FileLine[]; gap: number }[] {
  if (!patch) return [];
  // Cut where each `@@` header starts; what comes before the first is the patch's own header.
  const parts = patch.split(/^(?=@@ )/m).filter((p) => HEADER.test(p));
  const old = parts.map((p) => {
    const [, start, count] = HEADER.exec(p)!;
    const n = count === undefined ? 1 : Number(count);
    // An empty side's start is the line before it.
    return { first: n ? Number(start) : Number(start) + 1, last: n ? Number(start) + n - 1 : Number(start) };
  });
  return parts.map((p, i) => ({
    lines: fullFile(p, null),
    gap: i + 1 < parts.length ? Math.max(0, old[i + 1]!.first - old[i]!.last - 1) : 0,
  }));
}

const NONE: Record<number, number> = {};

export function RowChanges({
  workspaceId,
  file,
  request,
  live,
}: {
  workspaceId: string;
  file: DiffFile;
  request: DiffRequest;
  /** The review shows: hidden, it asks for nothing, and catches up once shown. */
  live: boolean;
}) {
  const controller = useController();
  const revision = useHost((s) => s.diffRevision[workspaceId] ?? 0);
  const layout = usePref(diffLayout);
  const [patch, setPatch] = useState<{ text: string | null } | { error: string } | null>(null);
  /** Lines revealed per fold, for each hunk. */
  const [opened, setOpened] = useState<Record<number, Record<number, number>>>({});
  const noText = file.binary || file.too_large;
  const requestKey = JSON.stringify(request);
  // Another comparison: what showed answered the last one.
  useEffect(() => {
    setPatch(null);
    setOpened({});
  }, [requestKey]);
  useEffect(() => {
    if (noText || !live) return;
    let live_ = true;
    controller.loadDiff(workspaceId, file.path, request).then(
      (d) => live_ && setPatch({ text: d.patch ?? null }),
      (e) => live_ && setPatch({ error: errorMessage(e) }),
    );
    return () => {
      live_ = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, workspaceId, file.path, requestKey, revision, noText, live]);
  // Its hunks alone: the file around them stays in Open file.
  const hunks = useMemo(() => (patch && "text" in patch ? hunksOf(patch.text) : null), [patch]);

  const note = (text: string, alert = false) => (
    <p className="text-muted-foreground px-3 py-2 text-xs" role={alert ? "alert" : undefined}>
      {text}
    </p>
  );
  let body;
  if (file.binary) body = note("A binary file: open it to see it.");
  else if (file.too_large) body = note("Too large to show here: open the file to see it.");
  else if (!patch) body = note("Loading changes…");
  else if ("error" in patch) body = note(`Couldn't load the changes: ${patch.error}`, true);
  else if (!hunks?.length) body = note("No line changes, only the file's mode or name.");
  else
    body = hunks.map((h, i) => (
      <Fragment key={i}>
        <FileChanges
          path={file.path}
          lines={h.lines}
          layout={layout}
          opened={opened[i] ?? NONE}
          onReveal={(at, more) => setOpened((o) => ({ ...o, [i]: { ...o[i], [at]: (o[i]?.[at] ?? 0) + more } }))}
          words
        />
        {/* Between two hunks, the lines neither shows: Open file has them. */}
        {h.gap > 0 && (
          <p className="bg-muted text-muted-foreground px-3 py-1 font-mono text-xs tabular-nums" data-testid="hunk-gap">
            {unmodifiedLines(h.gap)}
          </p>
        )}
      </Fragment>
    ));
  return (
    <div className="rounded-control mt-0.5 mb-2 overflow-hidden border" data-testid="row-changes">
      {body}
    </div>
  );
}
