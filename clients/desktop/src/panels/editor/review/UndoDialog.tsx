import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

/** Asks before an undo that takes more than one change of the agent's. */
export function UndoDialog({ title, body, onUndo, onClose }: { title: string; body: string; onUndo(): void; onClose(): void }) {
  return (
    <Dialog className="max-w-md" aria-label={title} onClose={onClose}>
      <div className="flex flex-col gap-2 px-5 pt-5">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        <p className="text-muted-foreground text-sm leading-relaxed">{body}</p>
      </div>
      <div className="flex justify-end gap-2 p-5">
        <Button variant="secondary" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => {
            onClose();
            onUndo();
          }}
        >
          Undo
        </Button>
      </div>
    </Dialog>
  );
}
