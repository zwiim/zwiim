// What the agent does to the file on screen, drawn in the file's place: an edit it asks leave to make, what an Edit asked
// for from these lines did, and what it is writing now.

import { useEffect, useMemo, useRef, useState } from "react";
import type { FileContent, FileLine } from "@zwiim/sdk";
import { useController, useHost } from "@/lib/host-context";
import { lineDiff } from "../../files/line-diff";
import type { Place } from "../../files/place";
import { LARGE_TEXT_CHARS } from "../../files/use-file-load";
import { useWriting } from "../review/writing";
import type { Look } from "./DriveStrip";
import { besides, fileOf, proposalFor, proposalLines, proposedFiles } from "./proposal";
import { undoRequest, useEditRequest, without } from "./requests";
import type { DriveTo } from "./SelectionBox";

/** Lines drawn in place of the file. */
export interface Over {
  testId: string;
  lines: FileLine[];
  note?: string;
}

export function useAgentView({
  workspaceId,
  path,
  code,
  active,
  driveTo,
  read,
  onDisk,
  conflicted,
  missing,
  unread,
  reviewed,
  comparing,
  dirty,
  asking,
  onLook,
  refresh,
}: {
  workspaceId: string;
  path: string;
  code: boolean;
  active: boolean;
  driveTo: DriveTo | null;
  read: FileContent | null;
  onDisk: FileContent | null;
  /** The file changed under typing, which is settled first. */
  conflicted: boolean;
  /** The file could not be read. */
  missing: boolean;
  /** Not text, or too large to be read whole. */
  unread: boolean;
  /** The Host remembers what is left to review here: an edit is kept or undone there. */
  reviewed: boolean;
  /** The person compares their typing with the agent's version. */
  comparing: boolean;
  dirty: boolean;
  /** The box to ask in is open. */
  asking: boolean;
  /** The person chose to look at the change: the box they had open is done with. */
  onLook(): void;
  /** Read the file again. */
  refresh(): Promise<void>;
}) {
  const controller = useController();
  // An Edit asked for from these lines: once its turn is over, what it did shows in place of the file.
  const asked = useEditRequest(controller, workspaceId, path);
  const request = code && !conflicted ? asked : null;
  const [settledFor, setSettledFor] = useState(0);
  const undone = useMemo(() => (request?.state === "done" && read ? without(request, read.content) : null), [request, read]);
  const undoLines = useMemo(
    () => (!reviewed && settledFor === asked?.n && undone !== null && read && undone !== read.content ? lineDiff(undone, read.content) : null),
    [undone, read, settledFor, asked, reviewed],
  );
  const [undoing, setUndoing] = useState(false);
  // An edit the agent asks leave to make here, drawn on the file as it is on disk.
  const pending = useHost((s) => (code && driveTo?.sessionId ? s.sessions[driveTo.sessionId]?.pendingRequest : null));
  const workspace = useHost((s) => s.workspaces?.find((w) => w.workspace_id === workspaceId));
  const toChange = useMemo(() => (workspace ? proposedFiles(pending, workspace) : []), [pending, workspace]);
  const proposing = pending?.kind === "permission" && toChange.includes(path) ? pending : null;
  // Not read whole, its place cannot be found.
  const proposalOver = onDisk ? onDisk.content : missing || unread ? null : undefined;
  const proposal = useMemo((): Over | null => {
    if (!proposing || proposalOver === undefined || !workspace) return null;
    const diffs = proposing.tool!.diffs.filter((d) => fileOf(d, workspace) === path);
    const placed = unread ? ({ kind: "apart", diffs } as const) : proposalFor(proposalOver, diffs);
    return {
      testId: "file-proposal",
      lines: proposalLines(proposalOver, placed),
      note: placed.kind === "apart" ? "Shown apart: these lines were not found once in the file" : undefined,
    };
  }, [proposing, proposalOver, workspace, path, unread]);

  // It takes the file's place as it comes, unless the person is typing or asking there: then they say when.
  const arrived = proposal ? proposing!.request_id : undoLines ? `edit-${asked!.n}` : null;
  const [look, setLook] = useState<{ at: string; shown: boolean; waited: boolean } | null>(null);
  const calm = !dirty && !asking;
  if (arrived && look?.at !== arrived) setLook({ at: arrived, shown: calm, waited: !calm });
  const looking = !!arrived && look?.at === arrived && look.shown;
  const looks: Look | null =
    arrived && look?.at === arrived && look.waited
      ? {
          shown: look.shown,
          onShow: (shown) => {
            if (shown) onLook();
            setLook({ at: arrived, shown, waited: true });
          },
        }
      : null;
  // Another reading place than the file's own: closing it leaves the person where they were.
  const overPlace = useRef<Place | null>(null);
  const drawnFor = useRef<string | null>(null);
  if (looking && drawnFor.current !== arrived) overPlace.current = null;
  drawnFor.current = looking ? arrived : null;
  const showAsked = driveTo?.showAsked ?? 0;
  const shownAsked = useRef(showAsked);
  useEffect(() => {
    if (shownAsked.current === showAsked) return;
    shownAsked.current = showAsked;
    if (active && proposal && !looking) looks?.onShow(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAsked]);
  const drawnProposal = active && looking && proposal ? proposing!.request_id : null;
  useEffect(() => {
    if (!drawnProposal || !driveTo) return;
    driveTo.onProposal(drawnProposal);
    return () => driveTo.onProposal(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawnProposal]);
  // The turn ended, maybe before the file was read again: what is said of it waits for that.
  const doneN = asked?.state === "done" ? asked.n : 0;
  useEffect(() => {
    if (!doneN) return;
    let live = true;
    void refresh().then(() => live && setSettledFor(doneN));
    return () => {
      live = false;
    };
  }, [doneN, refresh]);
  const over: Over | null = !looking ? null : (proposal ?? { testId: "file-result", lines: undoLines! });

  // What the agent writes here shows as it comes, over anything but what the person is doing.
  const written = useWriting(
    driveTo?.sessionId ?? null,
    workspaceId,
    path,
    onDisk ?? (missing ? null : undefined),
    code && active && calm && !pending && !over && !comparing,
    LARGE_TEXT_CHARS,
  );
  const writtenPlace = useRef<Place | null>(null);
  if (!written) writtenPlace.current = null;

  /** Take back what the Edit did. */
  async function undo() {
    if (!request) return;
    setUndoing(true);
    try {
      // Refused, the strip says so once the file has been read again.
      await undoRequest(controller, request);
      await refresh();
    } finally {
      setUndoing(false);
    }
  }

  return {
    /** The agent waits for an answer, about this file or not. */
    pending: !!pending,
    proposal: proposing && { request: proposing, files: toChange, besides: workspace ? besides(proposing, workspace) : 0 },
    /** The Edit asked for from here. */
    request: request && {
      request,
      settled: settledFor === request.n,
      /** The file is already as it was without the agent's lines. */
      back: undone !== null && undone === read?.content,
      /** What Undo would take back. */
      lines: undoLines,
      undoing,
      undo,
    },
    look: looks,
    /** The proposal or the result, while it is drawn; `at` names it. */
    over: over && { ...over, at: arrived!, place: overPlace, proposed: !!proposal },
    written: written && { ...written, place: writtenPlace },
  };
}
