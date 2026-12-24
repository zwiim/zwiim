import { useCallback, useReducer, useRef } from "react";
import { hasCapability, isClientError, uploadAttachment, type AttachmentTarget, type PromptBlock } from "@zwiim/sdk";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { needsUpload, pendingReducer, uploadKey, type PendingFile } from "./pending";

/** What to say when a send stopped because a file did not upload. */
export const UPLOAD_FAILED_MESSAGE = "A file did not upload. Send again to retry it, or remove it.";

/** Standard base64 of a file's bytes. */
export function readBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file."));
    reader.readAsDataURL(file);
  });
}

/**
 * The files chosen for the next message, and their upload into the workspace
 * (or free session, or draft) the message goes to. `initial` are files already chosen, carried from another
 * composer. `enabled` is false against a Host without attachments.
 */
export function usePendingAttachments(initial: PendingFile[] = []) {
  const controller = useController();
  const enabled = useHost((s) => hasCapability(s.connection.compat, "attachments"));
  const [state, dispatch] = useReducer(pendingReducer, { files: initial, errors: [] });
  const current = useRef(state);
  current.current = state;
  // The draft a free session's first message's files go to: made by the first upload to `{ draft: true }`,
  // after which later uploads, and `session.start`, name it.
  const draft = useRef<string | null>(null);

  const add = useCallback((files: Iterable<File>) => {
    const list = [...files];
    if (list.length === 0) return;
    dispatch({
      type: "add",
      files: list.map((f) => ({
        id: crypto.randomUUID(),
        name: f.name || "Pasted file",
        size: f.size,
        mime_type: f.type || "application/octet-stream",
        file: f,
      })),
    });
  }, []);

  /**
   * Upload what is not yet in `to`, one at a time (each may be
   * 10 MB through a relay). The attachment blocks in order, or null when any
   * failed; those chips say so and the next send tries them again.
   */
  const upload = useCallback(
    async (to: AttachmentTarget): Promise<PromptBlock[] | null> => {
      const ids: (string | null)[] = [];
      for (const f of current.current.files) {
        const target: AttachmentTarget =
          typeof to !== "string" && "draft" in to && draft.current ? { draft_id: draft.current } : to;
        if (!needsUpload(f, target)) {
          ids.push(f.attachment_id!);
          continue;
        }
        dispatch({ type: "uploading", id: f.id });
        try {
          const up = await uploadAttachment(controller.client, target, f.name, await readBase64(f.file));
          if (up.draft_id) draft.current = up.draft_id;
          const where = up.draft_id ? { draft_id: up.draft_id } : target;
          dispatch({ type: "uploaded", id: f.id, attachment_id: up.attachment_id, workspace_id: uploadKey(where) });
          ids.push(up.attachment_id);
        } catch (e) {
          // The Host dropped the draft (a restart cleared it) or a session already runs in it: the next send
          // starts another.
          if (
            typeof target !== "string" &&
            "draft_id" in target &&
            (isClientError(e, "not_found") || isClientError(e, "invalid_input"))
          ) {
            draft.current = null;
            dispatch({ type: "forget_uploads" });
          }
          dispatch({ type: "failed", id: f.id, error: errorMessage(e) });
          ids.push(null);
        }
      }
      if (ids.includes(null)) return null;
      return ids.map((attachment_id) => ({ type: "attachment", attachment_id: attachment_id! }));
    },
    [controller],
  );

  return {
    enabled,
    files: state.files,
    errors: state.errors,
    add,
    upload,
    remove: useCallback((id: string) => {
      // What was uploaded to the draft stays in its folder, where the agent will run: with no file left
      // there, the next one starts a new draft.
      const key = draft.current && uploadKey({ draft_id: draft.current });
      const left = current.current.files.filter((f) => f.id !== id);
      if (!left.some((f) => f.status === "uploaded" && f.workspace_id === key)) draft.current = null;
      dispatch({ type: "remove", id });
    }, []),
    /** The draft the files went to, once any has: `session.start` takes it. */
    draft,
    /** After `attachment_not_found`: upload them all again next time. */
    forgetUploads: useCallback(() => {
      draft.current = null;
      dispatch({ type: "forget_uploads" });
    }, []),
    clear: useCallback(() => {
      draft.current = null;
      dispatch({ type: "clear" });
    }, []),
  };
}

