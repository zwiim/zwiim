import type { MergeMethod, PrState } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { METHOD_LABELS } from "./text";

/**
 * Asks once before merging after a failed check, or past what GitHub holds
 * it for (spec §7.6 item 3): failed checks are named, and `admin` says the
 * merge uses the user's admin rights, which it does only where GitHub says
 * they have them. Focus starts on Cancel.
 */
export function MergeAnywayDialog({
  pr,
  method,
  failed,
  admin,
  onMerge,
  onClose,
}: {
  pr: PrState;
  method: MergeMethod;
  /** The failed checks' names. */
  failed: string[];
  /** Merging past GitHub's hold with admin rights; else GitHub merges it as it is. */
  admin: boolean;
  onMerge(): void;
  onClose(): void;
}) {
  const held =
    failed.length === 0
      ? "GitHub is waiting on required checks or a review."
      : failed.length === 1
        ? `1 check failed: ${failed[0]}.`
        : `${failed.length} checks failed: ${failed.join(", ")}.`;
  const how = admin
    ? "Merging skips them, using your admin rights on GitHub."
    : `GitHub doesn't require ${failed.length === 1 ? "it" : "them"}, so it merges as it is.`;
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
