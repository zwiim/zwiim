import type { ReactNode } from "react";
import { Loader2, X } from "lucide-react";
import type { FileLine } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import type { EditRequest } from "./requests";

/** What the agent did, or wants to do, to the file under it, and the answers. */
export function DriveStrip({ title, note, children }: { title: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <div
      className="bg-card animate-fade-in flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-2 text-xs shadow-[inset_2px_0_0_var(--brand)]"
      data-testid="drive-strip"
    >
      <p className="min-w-0 flex-1 basis-60 break-words" role="status">
        <span className="font-medium">{title}</span> {note && <span className="text-muted-foreground">{note}</span>}
      </p>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{children}</div>}
    </div>
  );
}

const CUT = { stopped: "Stopped before it finished.", failed: "The agent's turn failed." };

/** An Edit asked for from the code: that it waits, that it runs, then what it did, to keep or undo. */
export function RequestStrip({
  request,
  lines,
  file,
  undoing,
  onUndo,
  onClose,
}: {
  request: EditRequest;
  /** What Undo would take back; null when there is nothing, or it cannot. */
  lines: readonly FileLine[] | null;
  /** The file as it is now; null when it is gone. */
  file: string | null;
  undoing: boolean;
  onUndo(): void;
  onClose(): void;
}) {
  const { state, say, cut, others, before, after } = request;
  if (state !== "done") return <DriveStrip title={state === "queued" ? "Waits for the agent:" : "Working on"} note={`“${say}”`} />;
  const cutShort = cut ? `${CUT[cut]} ` : "";
  const also = others > 0 && `${others} other ${others === 1 ? "file" : "files"} changed too.`;
  if (lines)
    return (
      <DriveStrip title={`${cutShort}Changed since you asked:`} note={`“${say}” ${also ? `${also} Undo is for this one.` : ""}`}>
        <Button size="xs" variant="ghost" aria-disabled={undoing || undefined} onClick={onUndo}>
          {undoing && <Loader2 className="animate-spin" />} Undo
        </Button>
        <Button size="xs" variant="brand" onClick={onClose}>
          Keep
        </Button>
      </DriveStrip>
    );
  const title =
    file === null || after === null
      ? "The file is gone."
      : before === after
        ? "No change to this file"
        : before === null
          ? "Changed, along with your own saves. Undo it in Changes."
          : "These lines changed again since. Undo them in Changes.";
  return (
    <DriveStrip title={cutShort + title} note={`“${say}” ${also || ""}`}>
      <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
        <X />
      </Button>
    </DriveStrip>
  );
}
