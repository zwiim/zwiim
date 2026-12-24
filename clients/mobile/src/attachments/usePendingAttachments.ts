import { useCallback, useReducer, useRef } from "react";
import { randomUUID } from "expo-crypto";
import { hasCapability, uploadAttachment, type AttachmentTarget, type PromptBlock } from "@zwiim/sdk";
import { useCurrentHost } from "../app/hooks";
import { currentHost } from "../services";
import { readBase64 } from "./native";
import { pendingReducer, uploadError, uploadKey, uploadPending, type PendingFile, type PickedFile } from "./pending";

/**
 * The files chosen for the next message, and their upload to where the message
 * goes (a workspace, a chat, or a draft). `initial` are files already chosen, carried from another
 * composer. `enabled` is false against a Host without attachments.
 */
export function usePendingAttachments(hostName: string, initial: PendingFile[] = []) {
  const { view } = useCurrentHost();
  const enabled = hasCapability(view?.compat ?? null, "attachments");
  const [state, dispatch] = useReducer(pendingReducer, { files: initial, errors: [] });
  const current = useRef(state);
  current.current = state;
  // The draft a chat's first message's files go to, once any has gone: `session.start` takes it.
  const draft = useRef<string | null>(null);

  const add = useCallback((files: PickedFile[]) => {
    if (files.length > 0) dispatch({ type: "add", files: files.map((f) => ({ ...f, id: randomUUID() })) });
  }, []);

  /** The attachment blocks in order, or null when a file did not upload; its chip says why. */
  const upload = useCallback(
    (to: AttachmentTarget): Promise<PromptBlock[] | null> =>
      uploadPending(
        current.current.files,
        to,
        async (f, target) => uploadAttachment(currentHost, target, f.name, await readBase64(f.uri)),
        dispatch,
        (e, target) => uploadError(e, hostName, target),
        draft,
      ),
    [hostName],
  );

  return {
    enabled,
    files: state.files,
    errors: state.errors,
    add,
    upload,
    remove: useCallback((id: string) => {
      // What went to the draft stays in its folder, where the agent will run: with no file left there, the
      // next one starts a new draft.
      const key = draft.current && uploadKey({ draft_id: draft.current });
      const left = current.current.files.filter((f) => f.id !== id);
      if (!left.some((f) => f.status === "uploaded" && f.workspace_id === key)) draft.current = null;
      dispatch({ type: "remove", id });
    }, []),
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
