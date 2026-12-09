import { describe, expect, it } from "vitest";
import { agentMentionParts, linkAgentMentions, matchAgents, mentionQuery, typedMentionParts } from "../src/index";

const agents = [
  { agent: "claude_code", name: "Claude Code" },
  { agent: "codex", name: "Codex" },
  { agent: "open_code", name: "OpenCode" },
];

describe("mentionQuery", () => {
  it("finds the @ word the caret is in", () => {
    expect(mentionQuery("ask @cla", 8)).toEqual({ start: 4, query: "cla" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
  });

  it("ignores an @ inside a word or behind the caret", () => {
    expect(mentionQuery("me@codex", 8)).toBeNull();
    expect(mentionQuery("@codex done", 11)).toBeNull();
  });
});

describe("matchAgents", () => {
  it("puts name or type prefixes first, then names that contain the query", () => {
    expect(matchAgents(agents, "co").map((a) => a.name)).toEqual(["Codex", "Claude Code", "OpenCode"]);
    expect(matchAgents(agents, "open").map((a) => a.name)).toEqual(["OpenCode"]);
    expect(matchAgents(agents, "").map((a) => a.name)).toEqual(["Claude Code", "Codex", "OpenCode"]);
  });
});

describe("linkAgentMentions", () => {
  it("links each mentioned agent by its own name, longest name first", () => {
    const withClaude = [...agents, { agent: "claude", name: "Claude" }];
    expect(linkAgentMentions("@Claude Code fix it, then @codex.", withClaude)).toBe(
      "[@Claude Code](zwiim://agent/claude_code) fix it, then [@Codex](zwiim://agent/codex).",
    );
  });

  it("leaves addresses, longer words and existing links alone", () => {
    expect(linkAgentMentions("mail me@codex.dev", agents)).toBe("mail me@codex.dev");
    expect(linkAgentMentions("@Codexy go", agents)).toBe("@Codexy go");
    expect(linkAgentMentions("[@Codex](zwiim://agent/codex) go", agents)).toBe("[@Codex](zwiim://agent/codex) go");
  });

  it("escapes a label the link syntax would end early", () => {
    const linked = linkAgentMentions("@A]B go", [{ agent: "custom:ab", name: "A]B" }]);
    expect(linked).toBe("[@A\\]B](zwiim://agent/custom:ab) go");
    expect(agentMentionParts(linked)[0]).toEqual({ mention: { label: "@A]B", agent: "custom:ab" } });
  });
});

describe("agentMentionParts", () => {
  it("splits a message into text and agent mentions", () => {
    expect(agentMentionParts("hi [@Codex](zwiim://agent/codex)!")).toEqual([
      { text: "hi " },
      { mention: { label: "@Codex", agent: "codex" } },
      { text: "!" },
    ]);
    expect(agentMentionParts("plain")).toEqual([{ text: "plain" }]);
  });
});

describe("typedMentionParts", () => {
  it("marks each typed mention as written, and the rest as text", () => {
    const text = "@claude code plan it, then @Codex review";
    const parts = typedMentionParts(text, agents);
    expect(parts).toEqual([
      { mention: { label: "@claude code", agent: "claude_code" } },
      { text: " plan it, then " },
      { mention: { label: "@Codex", agent: "codex" } },
      { text: " review" },
    ]);
    // The parts spell the text exactly, so they can be drawn under it.
    expect(parts.map((p) => ("mention" in p ? p.mention.label : p.text)).join("")).toBe(text);
  });

  it("leaves addresses and unknown names as text", () => {
    expect(typedMentionParts("mail me@codex or @nobody", agents)).toEqual([{ text: "mail me@codex or @nobody" }]);
    expect(typedMentionParts("@Codex", [])).toEqual([{ text: "@Codex" }]);
  });
});
