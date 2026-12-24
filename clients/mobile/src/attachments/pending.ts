// The files chosen for the next message. They upload to where the message
// goes (a workspace, a chat's own folder, or a draft for a chat's first
// message) when it is sent; once uploaded there they are not uploaded again,
// and a file that failed is tried again on the next send.

import { checkAttachments, isClientError, type AttachmentTarget, type PromptBlock, type UploadedAttachment } from "@zwiim/sdk";

/** A file picked on this phone, read from `uri` when it uploads. */
export interface PickedFile {
  name: string;
  size: number;
  mime_type: string;
  uri: string;
}

export interface PendingFile extends PickedFile {
  id: string;
  status: "ready" | "uploading" | "uploaded" | "failed";
  /** Set once uploaded, with where it went (`uploadKey`: a workspace, a chat, or a draft). */
  attachment_id?: string;
  workspace_id?: string;
  /** Why the last upload failed. */
  error?: string;
}

export interface PendingState {
  files: PendingFile[];
  /** Refusals from the last add: too large, too many. */
  errors: string[];
}

export type PendingAction =
  | { type: "add"; files: (PickedFile & { id: string })[] }
  | { type: "remove"; id: string }
  | { type: "uploading"; id: string }
  | { type: "uploaded"; id: string; attachment_id: string; workspace_id: string }
  | { type: "failed"; id: string; error: string }
  /** The Host no longer has them: upload them again on the next send. */
  | { type: "forget_uploads" }
  | { type: "clear" };

export const EMPTY_PENDING: PendingState = { files: [], errors: [] };

/** What to say when a send stopped because a file did not upload. */
export const UPLOAD_FAILED_MESSAGE = "A file did not upload. Send again to retry it, or remove it.";

function update(state: PendingState, id: string, change: Partial<PendingFile>): PendingState {
  return { ...state, files: state.files.map((f) => (f.id === id ? { ...f, ...change } : f)) };
}

export function pendingReducer(state: PendingState, action: PendingAction): PendingState {
  switch (action.type) {
    case "add": {
      const { accepted, errors } = checkAttachments(state.files.length, action.files);
      return { files: [...state.files, ...accepted.map((f) => ({ ...f, status: "ready" as const }))], errors };
    }
    case "remove":
      return { files: state.files.filter((f) => f.id !== action.id), errors: [] };
    case "uploading":
      return update(state, action.id, { status: "uploading", error: undefined });
    case "uploaded":
      return update(state, action.id, {
        status: "uploaded",
        attachment_id: action.attachment_id,
        workspace_id: action.workspace_id,
      });
    case "failed":
      return update(state, action.id, { status: "failed", error: action.error });
    case "forget_uploads":
      return {
        ...state,
        files: state.files.map((f) =>
          f.status === "uploaded" ? { ...f, status: "ready", attachment_id: undefined, workspace_id: undefined } : f,
        ),
      };
    case "clear":
      return EMPTY_PENDING;
  }
}

/** The files left in a session's composer when it forked, for the fork's composer. */
const forkedFiles = new Map<string, PendingFile[]>();

export function keepForkedFiles(session_id: string, files: PendingFile[]): void {
  if (files.length > 0) forkedFiles.set(session_id, files);
}

/** The files waiting for `session_id`; they are handed over once. */
export function takeForkedFiles(session_id: string): PendingFile[] {
  const files = forkedFiles.get(session_id) ?? [];
  forkedFiles.delete(session_id);
  return files;
}

/**
 * What names where a file went: the workspace's id, `session:` and a chat's,
 * or `draft:` and the draft's id (empty for a draft not yet made, which no
 * file has gone to).
 */
export function uploadKey(to: AttachmentTarget): string {
  if (typeof to === "string") return to;
  if ("session_id" in to) return `session:${to.session_id}`;
  return `draft:${"draft_id" in to ? to.draft_id : ""}`;
}

/** Whether `file` still needs uploading to `to`. */
export function needsUpload(file: PendingFile, to: AttachmentTarget): boolean {
  return file.status !== "uploaded" || file.workspace_id !== uploadKey(to);
}

/** The draft a chat's first message's files go to: made by the first upload to `{ draft: true }`. */
export interface DraftRef {
  current: string | null;
}

/**
 * The draft after file `id` is removed. What went to the draft stays in its folder, where the agent will
 * run: with no uploaded file left there, the next one starts a new draft.
 */
export function draftAfterRemove(draft: string | null, files: readonly PendingFile[], id: string): string | null {
  if (!draft) return null;
  const key = uploadKey({ draft_id: draft });
  return files.some((f) => f.id !== id && f.status === "uploaded" && f.workspace_id === key) ? draft : null;
}

/**
 * Upload what is not yet in `to`, one at a time (each may be 10 MB through
 * the relay), reporting each step. The attachment blocks in order, or null
 * when any failed. For `{ draft: true }` the first upload makes the draft, kept
 * in `draft`; later ones, and `session.start`, name it. The Host dropping the
 * draft (a restart) or a session already running in it forgets the uploads, so
 * the next send starts another.
 */
export async function uploadPending(
  files: readonly PendingFile[],
  to: AttachmentTarget,
  put: (file: PendingFile, to: AttachmentTarget) => Promise<UploadedAttachment>,
  dispatch: (action: PendingAction) => void,
  describe: (e: unknown, to: AttachmentTarget) => string,
  draft: DraftRef,
): Promise<PromptBlock[] | null> {
  const ids: (string | null)[] = [];
  for (const f of files) {
    const target: AttachmentTarget = typeof to !== "string" && "draft" in to && draft.current ? { draft_id: draft.current } : to;
    if (!needsUpload(f, target)) {
      ids.push(f.attachment_id!);
      continue;
    }
    dispatch({ type: "uploading", id: f.id });
    try {
      const up = await put(f, target);
      if (up.draft_id) draft.current = up.draft_id;
      const where = up.draft_id ? { draft_id: up.draft_id } : target;
      dispatch({ type: "uploaded", id: f.id, attachment_id: up.attachment_id, workspace_id: uploadKey(where) });
      ids.push(up.attachment_id);
    } catch (e) {
      if (typeof target !== "string" && "draft_id" in target && (isClientError(e, "not_found") || isClientError(e, "invalid_input"))) {
        draft.current = null;
        dispatch({ type: "forget_uploads" });
      }
      dispatch({ type: "failed", id: f.id, error: describe(e, target) });
      ids.push(null);
    }
  }
  if (ids.includes(null)) return null;
  return ids.map((attachment_id) => ({ type: "attachment", attachment_id: attachment_id! }));
}

/** A picked file's name: the one the picker gave, else the last part of its URI. */
export function fileNameOf(uri: string, name?: string | null): string {
  const given = name?.trim();
  if (given) return given;
  const last = uri.split(/[?#]/)[0]!.split("/").filter(Boolean).pop();
  try {
    return last ? decodeURIComponent(last) : "File";
  } catch {
    return last ?? "File";
  }
}

/** Why one file did not upload, in a chip's words. */
export function uploadError(e: unknown, hostName: string, to: AttachmentTarget): string {
  if (isClientError(e, "attachment_too_large")) return "Larger than 10 MB.";
  if (isClientError(e, "network") || isClientError(e, "timeout")) return `Not connected to ${hostName}.`;
  if (typeof to === "string" && (isClientError(e, "not_found") || isClientError(e, "workspace_removed"))) {
    return "That worktree is gone.";
  }
  return "Couldn't upload it.";
}
