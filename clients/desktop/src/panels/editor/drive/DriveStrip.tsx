import { useState, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";
import type { AgentRequest, FileLine } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { SHOW_THE_CHANGE } from "@/constants";
import { answerRequest, useAnswers } from "@/lib/answers";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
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

/** The change waits behind the person's typing, or a box they have open: they say when to look, and can go back. */
export interface Look {
  shown: boolean;
  onShow(shown: boolean): void;
}
const LookButton = ({ look }: { look: Look }) => (
  <Button size="xs" variant="ghost" onClick={() => look.onShow(!look.shown)}>
    {look.shown ? "Back to your typing" : SHOW_THE_CHANGE}
  </Button>
);

/** An Edit asked for from the code: that it waits, that it runs, then what it did, to keep or undo. */
export function RequestStrip({
  request,
  lines,
  file,
  undoing,
  onUndo,
  onClose,
  look,
}: {
  request: EditRequest;
  /** What Undo would take back; null when there is nothing, or it cannot. */
  lines: readonly FileLine[] | null;
  /** The file as it is now; null when it is gone. */
  file: string | null;
  undoing: boolean;
  onUndo(): void;
  onClose(): void;
  look: Look | null;
}) {
  const { state, say, cut, others, before, after } = request;
  if (state !== "done") return <DriveStrip title={state === "queued" ? "Waits for the agent:" : "Working on"} note={`“${say}”`} />;
  const cutShort = cut ? `${CUT[cut]} ` : "";
  const also = others > 0 && `${others} other ${others === 1 ? "file" : "files"} changed too.`;
  if (lines)
    return (
      <DriveStrip title={`${cutShort}Changed since you asked:`} note={`“${say}” ${also ? `${also} Undo is for this one.` : ""}`}>
        {look && <LookButton look={look} />}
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

/** An edit the agent asks leave to make, answered here as on its card in the chat. */
export function ProposalStrip({
  sessionId,
  request,
  files,
  path,
  look,
  onNext,
}: {
  sessionId: string;
  request: Extract<AgentRequest, { kind: "permission" }>;
  /** Every file it would change, this one among them. */
  files: readonly string[];
  path: string;
  look: Look | null;
  /** Show the next of them. */
  onNext(path: string): void;
}) {
  const controller = useController();
  const online = useOnline();
  const agent = useHost(
    (s) => s.agents?.find((a) => a.agent === Object.values(s.sessionsByWorkspace).flat().find((x) => x.session_id === sessionId)?.agent)?.name,
  );
  const { sent } = useAnswers(sessionId);
  const [error, setError] = useState<{ on: string; text: string } | null>(null);
  const waiting = sent === request.request_id;
  const at = files.indexOf(path);
  return (
    <div role="region" aria-label="Approval">
      <DriveStrip
        title={`${agent ?? "The agent"} wants to change ${files.length > 1 ? `${files.length} files` : "this file"}.`}
        note={`Nothing is written yet.${files.length > 1 ? ` File ${at + 1} of ${files.length}` : ""}`}
      >
        {files.length > 1 && (
          <Button size="xs" variant="ghost" onClick={() => onNext(files[(at + 1) % files.length]!)}>
            Next file
          </Button>
        )}
        {look && <LookButton look={look} />}
        {request.options.map((o) => (
          <Button
            key={o.option_id}
            size="xs"
            variant={o.kind === "allow_once" ? "brand" : "outline"}
            disabled={waiting || !online}
            onClick={() => {
              setError(null);
              answerRequest(controller, sessionId, request, { kind: "permission", answer: { option_id: o.option_id } }).catch((e) =>
                setError({ on: request.request_id, text: errorMessage(e) }),
              );
            }}
          >
            {o.name}
          </Button>
        ))}
        {error?.on === request.request_id && (
          <p className="text-destructive basis-full" role="alert">
            {error.text}
          </p>
        )}
      </DriveStrip>
    </div>
  );
}
