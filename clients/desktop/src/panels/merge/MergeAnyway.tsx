import type { MergeMethod, PrState } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { METHOD_LABELS } from "./text";

/**
 * Asks once before merging past what GitHub holds it for (spec §7.6 item 3):
 * failed checks are named; admin rights are used only where the Host says
 * GitHub lets this user bypass them, otherwise GitHub may refuse and says why.
 * Focus starts on Cancel.
 */
export function MergeAnywayDialog({
  pr,
  method,
  failed,
  onMerge,
  onClose,
}: {
  pr: PrState;
  method: MergeMethod;
  /** The failed checks' names. */
  failed: string[];
  onMerge(): void;
  onClose(): void;
}) {
  const held =
    failed.length === 0
      ? "GitHub is waiting on required checks or a review."
      : failed.length === 1
        ? `1 check failed: ${failed[0]}.`
        : `${failed.length} checks failed: ${failed.join(", ")}.`;
  const how = pr.merge.can_bypass
    ? "Merging skips them, using your admin rights on GitHub."
    : "GitHub may refuse: this branch's rules require them, and GitHub doesn't say you can bypass them.";
  return (
    <Dialog className="max-w-md" onClose={onClose}>
      <DialogHeader title={`Merge #${pr.number} anyway?`} description={`${held} ${how}`} onClose={onClose} />
      <div className="flex justify-end gap-2 p-4">
        <Button variant="secondary" size="sm" autoFocus onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => {
            onClose();
            onMerge();
          }}
        >
          {METHOD_LABELS[method]} anyway
        </Button>
      </div>
    </Dialog>
  );
}
