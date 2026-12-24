import { ZwiimClientError, type AttachmentTarget, type PromptBlock, type UploadedAttachment } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import {
  draftAfterRemove,
  EMPTY_PENDING,
  fileNameOf,
  needsUpload,
  keepForkedFiles,
  pendingReducer,
  takeForkedFiles,
  uploadError,
  uploadKey,
  uploadPending,
  type DraftRef,
  type PendingAction,
  type PendingFile,
  type PendingState,
} from "../src/attachments/pending";

const MB = 1024 * 1024;
const picked = (id: string, size = 1000, name = `${id}.pdf`) => ({
  id,
  name,
  size,
  mime_type: "application/pdf",
  uri: `file:///cache/${name}`,
});
const uploaded = (attachment_id: string, draft_id?: string): UploadedAttachment => ({
  attachment_id,
  name: "x.pdf",
  size: 1,
  mime_type: "application/pdf",
  ...(draft_id ? { draft_id } : {}),
});
const add = (state: PendingState, ...files: ReturnType<typeof picked>[]) => pendingReducer(state, { type: "add", files });

describe("files left in a session that forked", () => {
  it("wait for the fork's composer, once", () => {
    const files = add(EMPTY_PENDING, picked("a")).files;
    keepForkedFiles("s2", files);
    expect(takeForkedFiles("s1")).toEqual([]);
    expect(takeForkedFiles("s2")).toEqual(files);
    expect(takeForkedFiles("s2")).toEqual([]);
  });
});

describe("files chosen for a message", () => {
  it("refuses files over 10 MB and more than 10 per message, keeping the rest", () => {
    let s = add(EMPTY_PENDING, picked("a"), picked("big", 10 * MB + 1, "big.xlsx"));
    expect(s.files.map((f) => f.id)).toEqual(["a"]);
    expect(s.errors).toEqual(["big.xlsx is larger than 10 MB."]);
    s = add(s, ...Array.from({ length: 10 }, (_, i) => picked(`f${i}`)));
    expect(s.files).toHaveLength(10);
    expect(s.errors).toEqual(["Up to 10 files per message."]);
    expect(s.files.every((f) => f.status === "ready")).toBe(true);
  });

  it("removing a file clears the refusals; clear empties it", () => {
    let s = add(EMPTY_PENDING, picked("a"), picked("big", 11 * MB));
    s = pendingReducer(s, { type: "remove", id: "a" });
    expect(s).toEqual({ files: [], errors: [] });
    s = pendingReducer(add(s, picked("b")), { type: "clear" });
    expect(s).toBe(EMPTY_PENDING);
  });

  it("uploads again into another workspace, or after the Host lost them", () => {
    let s = add(EMPTY_PENDING, picked("a"));
    s = pendingReducer(s, { type: "uploaded", id: "a", attachment_id: "att-a", workspace_id: "fix" });
    const a = s.files[0]!;
    expect(needsUpload(a, "fix")).toBe(false);
    expect(needsUpload(a, "other")).toBe(true);
    s = pendingReducer(s, { type: "forget_uploads" });
    expect(s.files[0]).toMatchObject({ status: "ready", attachment_id: undefined });
    expect(needsUpload(s.files[0]!, "fix")).toBe(true);
  });
});

/** Runs `uploadPending` against a reducer, as the hook does. */
async function run(
  start: PendingState,
  put: (f: PendingFile, to: AttachmentTarget) => Promise<string | UploadedAttachment>,
  to: AttachmentTarget = "fix",
  draft: DraftRef = { current: null },
) {
  let state = start;
  const puts: string[] = [];
  const targets: AttachmentTarget[] = [];
  const dispatch = (a: PendingAction) => (state = pendingReducer(state, a));
  const blocks = await uploadPending(
    start.files,
    to,
    async (f, target) => {
      puts.push(f.id);
      targets.push(target);
      const up = await put(f, target);
      return typeof up === "string" ? uploaded(up) : up;
    },
    dispatch,
    (e, target) => uploadError(e, "Studio Mac", target),
    draft,
  );
  return { blocks, state, puts, targets, draft };
}

describe("uploading before a send", () => {
  it("uploads each file in order and names them in the message", async () => {
    const { blocks, state } = await run(add(EMPTY_PENDING, picked("a"), picked("b")), async (f) => `att-${f.id}`);
    expect(blocks).toEqual<PromptBlock[]>([
      { type: "attachment", attachment_id: "att-a" },
      { type: "attachment", attachment_id: "att-b" },
    ]);
    expect(state.files.map((f) => f.status)).toEqual(["uploaded", "uploaded"]);
  });

  it("stops the send when one fails, then retries only that one", async () => {
    const first = await run(add(EMPTY_PENDING, picked("a"), picked("b")), async (f) => {
      if (f.id === "b") throw new ZwiimClientError("network", "offline", 0);
      return `att-${f.id}`;
    });
    expect(first.blocks).toBeNull();
    expect(first.state.files[1]).toMatchObject({ status: "failed", error: "Not connected to Studio Mac." });
    const second = await run(first.state, async (f) => `att-${f.id}-2`);
    expect(second.puts).toEqual(["b"]);
    expect(second.blocks).toEqual([
      { type: "attachment", attachment_id: "att-a" },
      { type: "attachment", attachment_id: "att-b-2" },
    ]);
  });
});

describe("uploading to a chat or a draft", () => {
  const files = () => add(EMPTY_PENDING, picked("a"), picked("b"));

  it("names where a file went", () => {
    expect(uploadKey("fix")).toBe("fix");
    expect(uploadKey({ session_id: "s1" })).toBe("session:s1");
    expect(uploadKey({ draft_id: "d1" })).toBe("draft:d1");
    expect(uploadKey({ draft: true })).toBe("draft:");
  });

  it("makes the draft with the first file and adds the next to it", async () => {
    const { blocks, targets, state, draft } = await run(
      files(),
      async (f) => uploaded(`att-${f.id}`, "d1"),
      { draft: true },
    );
    expect(targets).toEqual([{ draft: true }, { draft_id: "d1" }]);
    expect(draft.current).toBe("d1");
    expect(blocks).toHaveLength(2);
    expect(state.files.map((f) => f.workspace_id)).toEqual(["draft:d1", "draft:d1"]);
  });

  it("skips what already went to the draft, and to the chat", async () => {
    const draft: DraftRef = { current: "d1" };
    const first = await run(files(), async (f) => uploaded(`att-${f.id}`, "d1"), { draft: true }, draft);
    const again = await run(first.state, async () => uploaded("never"), { draft: true }, draft);
    expect(again.puts).toEqual([]);
    expect(again.blocks).toHaveLength(2);
    const chat = await run(files(), async (f) => `att-${f.id}`, { session_id: "s1" });
    expect(chat.state.files.map((f) => f.workspace_id)).toEqual(["session:s1", "session:s1"]);
    const sent = await run(chat.state, async () => "never", { session_id: "s1" });
    expect(sent.puts).toEqual([]);
    const moved = await run(chat.state, async (f) => `att2-${f.id}`, { session_id: "s2" });
    expect(moved.puts).toEqual(["a", "b"]);
  });

  it("starts another draft when the Host lost this one", async () => {
    const draft: DraftRef = { current: "d1" };
    const start = pendingReducer(add(EMPTY_PENDING, picked("a")), {
      type: "uploaded",
      id: "a",
      attachment_id: "att-a",
      workspace_id: "draft:d1",
    });
    const lost = await run(
      pendingReducer(start, { type: "add", files: [picked("b")] }),
      async () => {
        throw new ZwiimClientError("not_found", "gone", 404);
      },
      { draft: true },
      draft,
    );
    expect(lost.blocks).toBeNull();
    expect(draft.current).toBeNull();
    expect(lost.state.files.map((f) => f.status)).toEqual(["ready", "failed"]);
    expect(lost.state.files[1]!.error).toBe("Couldn't upload it.");
  });
});

describe("the draft when a file is removed", () => {
  const sent = (id: string, key: string) =>
    pendingReducer(add(EMPTY_PENDING, picked(id)), { type: "uploaded", id, attachment_id: `att-${id}`, workspace_id: key }).files[0]!;
  const a = sent("a", "draft:d1");
  const b = sent("b", "draft:d1");

  it("is kept while another file is in it", () => {
    expect(draftAfterRemove("d1", [a, b], "a")).toBe("d1");
  });

  it("is dropped with the last file in it", () => {
    expect(draftAfterRemove("d1", [a], "a")).toBeNull();
    expect(draftAfterRemove("d1", [a, b], "zzz")).toBe("d1");
  });

  it("is not kept for files that went elsewhere or not at all", () => {
    const elsewhere = sent("c", "draft:other");
    const ready = add(EMPTY_PENDING, picked("r")).files[0]!;
    expect(draftAfterRemove("d1", [a, elsewhere, ready], "a")).toBeNull();
  });

  it("stays none when there is none", () => {
    expect(draftAfterRemove(null, [a], "a")).toBeNull();
  });
});

describe("naming and errors", () => {
  it("names a picked file by what the picker said, else its URI", () => {
    expect(fileNameOf("file:///x/abc", "  Q3 report.xlsx ")).toBe("Q3 report.xlsx");
    expect(fileNameOf("file:///cache/My%20Doc.docx?x=1", null)).toBe("My Doc.docx");
    expect(fileNameOf("file:///cache/bad%E0.pdf")).toBe("bad%E0.pdf");
    expect(fileNameOf("", "")).toBe("File");
  });

  it("says why an upload failed", () => {
    const e = (code: string) => new ZwiimClientError(code, "x", 400);
    expect(uploadError(e("attachment_too_large"), "Mac", "fix")).toBe("Larger than 10 MB.");
    expect(uploadError(e("timeout"), "Mac", "fix")).toBe("Not connected to Mac.");
    expect(uploadError(e("workspace_removed"), "Mac", "fix")).toBe("That worktree is gone.");
    expect(uploadError(e("not_found"), "Mac", "fix")).toBe("That worktree is gone.");
    // Only a workspace can be a gone worktree.
    expect(uploadError(e("not_found"), "Mac", { session_id: "s1" })).toBe("Couldn't upload it.");
    expect(uploadError(e("not_found"), "Mac", { draft_id: "d1" })).toBe("Couldn't upload it.");
    expect(uploadError(new Error("disk"), "Mac", "fix")).toBe("Couldn't upload it.");
  });
});
