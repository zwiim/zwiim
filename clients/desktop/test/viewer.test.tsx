import { describe, expect, it } from "vitest";
import { fullFile } from "@zwiim/sdk";
import { lineChanges } from "@/panels/DiffPanel";
import { carryChanges } from "@/panels/FilesPanel";

// A file's changes show in the Diff tab's review (diff-review.test.tsx) and in
// the file viewer's Changes view (file-viewer.test.tsx); these are the marks
// both draw from.

describe("line changes", () => {
  it("marks changed lines and removals by the line they now sit before", () => {
    const lines = fullFile("@@ -1,7 +1,6 @@\n a\n-B\n+b\n c\n-D\n-d0\n d\n e\n+f\n", "a\nb\nc\nd\ne\nf\n");
    const c = lineChanges(lines);
    expect([...c.added]).toEqual([1, 5]);
    expect([...c.removedBefore]).toEqual([3]);
  });

  it("carries marks across an edit, marking what was typed", () => {
    const c = { added: new Set([1, 5]), removedBefore: new Set([3]) };
    // A line typed after line 0 moves every later mark down by one.
    const moved = carryChanges(c, "a\nb\nc\nd\ne\nf\n", "a\nnew\nb\nc\nd\ne\nf\n");
    expect([...moved.added].sort()).toEqual([1, 2, 6]);
    expect([...moved.removedBefore]).toEqual([4]);
    // A line taken out leaves a removal where it was.
    const cut = carryChanges({ added: new Set(), removedBefore: new Set() }, "a\nb\nc\n", "a\nc\n");
    expect([...cut.removedBefore]).toEqual([1]);
  });
});
