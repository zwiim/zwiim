import { describe, expect, it } from "vitest";
import { transcriptPage } from "../src/sessions/transcript";

const rows = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("transcriptPage", () => {
  it("shows every row of a short session, with none hidden", () => {
    const all = rows(3);
    expect(transcriptPage(all, null, 30)).toEqual({ rows: all, hidden: 0 });
    expect(transcriptPage(all, null, 30).rows).toBe(all);
  });

  it("shows only the newest page of a long session until scrolled up", () => {
    expect(transcriptPage(rows(100), null, 30)).toEqual({ rows: rows(100).slice(70), hidden: 70 });
    expect(transcriptPage(rows(101), null, 30)).toEqual({ rows: rows(101).slice(71), hidden: 71 });
  });

  it("keeps its oldest row once scrolled up, so new rows don't push it out", () => {
    expect(transcriptPage(rows(105), 40, 30)).toEqual({ rows: rows(105).slice(40), hidden: 40 });
  });

  it("still shows a full page after the transcript shrinks", () => {
    expect(transcriptPage(rows(50), 40, 30)).toEqual({ rows: rows(50).slice(20), hidden: 20 });
  });
});
