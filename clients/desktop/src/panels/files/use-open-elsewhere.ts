import { useState } from "react";
import { previewErrorMessage } from "@zwiim/preview";
import { readChunks } from "@zwiim/sdk";
import { openFileBytes } from "@/lib/bridge";
import { errorMessage, useController } from "@/lib/host-context";

/** Opening the file in its own app. */
export function useOpenElsewhere(workspaceId: string, path: string) {
  const controller = useController();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setOpening(true);
    setError(null);
    try {
      const chunks = readChunks(controller.client, workspaceId, path);
      const first = await chunks.next();
      if (first.done) return;
      async function* bytes() {
        yield first.value!.bytes;
        for await (const c of chunks) yield c.bytes;
      }
      await openFileBytes(first.value.name, first.value.mime_type, bytes());
    } catch (e) {
      setError(previewErrorMessage(e, path.slice(path.lastIndexOf("/") + 1)) ?? errorMessage(e));
    } finally {
      setOpening(false);
    }
  }
  return { opening, error, open: () => void run() };
}
