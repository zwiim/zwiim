// A tool call reads in the same plain words from the transcript (its tool's
// name and input) and live (the agent's title and kind), whichever agent ran it.
import { describe, expect, it } from "vitest";
import { programOf, readTool, toolWords, wordsFor, type ToolSource } from "@/lib/tools";

const history = (name: string, input: object | string | null): ToolSource => ({
  name,
  input_preview: input === null || typeof input === "string" ? input : JSON.stringify(input),
});
const live = (title: string, kind: string, input?: string): ToolSource => ({ title, kind, input });

describe("toolWords", () => {
  it("reads Claude's file read by the file's name, the path in the chip only when it has more", () => {
    expect(toolWords(live("Read a.rs", "read"))).toEqual({ verb: "Read", target: "a.rs", kind: "read" });
    expect(toolWords(history("Read", { file_path: "a.rs" }))).toEqual({ verb: "Read", target: "a.rs", kind: "read" });
    const deep = { verb: "Read", target: "a.rs", chip: "/w/src/a.rs", kind: "read" };
    expect(toolWords(live("Read /w/src/a.rs", "read"))).toEqual(deep);
    expect(toolWords(history("Read", { file_path: "/w/src/a.rs" }))).toEqual(deep);
  });

  it("reads Gemini's raw command as running its program, the command in the chip", () => {
    const words = { verb: "Run", target: "npm", chip: "npm test -- --run", kind: "run" };
    expect(toolWords(live("npm test -- --run", "execute"))).toEqual(words);
    expect(toolWords(history("run_shell_command", { command: "npm test -- --run" }))).toEqual(words);
    expect(toolWords(history("read_file", { path: "README.md" }))).toEqual({ verb: "Read", target: "README.md", kind: "read" });
  });

  it("reads Codex's own titles, List files with its folder in the chip", () => {
    expect(toolWords(live("List files", "read"))).toEqual({ verb: "List files", target: "", kind: "read" });
    expect(toolWords(live("List files in 'src'", "read"))).toEqual({ verb: "List files", target: "", chip: "src", kind: "read" });
    expect(toolWords(live("Read file 'src/a.ts'", "read"))).toEqual({ verb: "Read", target: "a.ts", chip: "src/a.ts", kind: "read" });
    // `zsh -lc "…"` reads as the script.
    expect(toolWords(live(`"cd app && cargo test"`, "execute"))).toEqual({
      verb: "Run",
      target: "cargo",
      chip: "cd app && cargo test",
      kind: "run",
    });
  });

  it("reads a command the same live and from the transcript", () => {
    const words = { verb: "Run", target: "cargo", chip: "cd src && cargo test -p host", kind: "run" };
    expect(toolWords(live("`cd src && cargo test -p host`", "execute"))).toEqual(words);
    expect(toolWords(history("Bash", { command: "cd src && cargo test -p host", description: "Run tests" }))).toEqual(words);
    expect(toolWords(history("exec_command", "cd src && cargo test -p host"))).toEqual(words);
    // A bare program says all there is on the row.
    expect(toolWords(live("`ls`", "execute"))).toEqual({ verb: "Run", target: "ls", kind: "run" });
  });

  it("reads an edit by its file, and a patch over several files by their count", () => {
    const words = { verb: "Edit", target: "app.ts", chip: "/w/src/app.ts", kind: "edit" };
    expect(toolWords(live("Edit /w/src/app.ts", "edit"))).toEqual(words);
    expect(toolWords(history("Edit", { file_path: "/w/src/app.ts", old_string: "a", new_string: "b" }))).toEqual(words);
    const patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** Update File: b.ts\n@@\n-c\n+d\n*** End Patch";
    expect(toolWords(history("apply_patch", patch))).toEqual({ verb: "Edit", target: "2 files", kind: "edit" });
  });

  it("reads a search by its pattern, Claude's Find and Grep alike", () => {
    const words = { verb: "Search", target: "", chip: "PTY_LOCK", kind: "search" };
    expect(toolWords(live("Find `PTY_LOCK`", "search"))).toEqual(words);
    expect(toolWords(history("Grep", { pattern: "PTY_LOCK", path: "runtime" }))).toEqual(words);
  });

  it("reads the web by its site, the address in the chip", () => {
    const words = { verb: "Fetch", target: "example.com", chip: "https://example.com/docs", kind: "web" };
    expect(toolWords(live("Fetch https://example.com/docs", "fetch"))).toEqual(words);
    expect(toolWords(history("WebFetch", { url: "https://example.com/docs", prompt: "x" }))).toEqual(words);
    expect(toolWords(history("WebSearch", { query: "acp registry" }))).toEqual({
      verb: "Search the web",
      target: "",
      chip: "acp registry",
      kind: "web",
    });
    expect(toolWords(history("mcp__zwiim-mcp__browser_navigate", { url: "https://example.org/" }))).toEqual({
      verb: "Go to",
      target: "",
      chip: "https://example.org/",
      kind: "web",
    });
  });

  it("reads a connector's tool as asking its server, the tool in the chip", () => {
    const words = { verb: "Ask", target: "deepwiki", chip: "read_wiki_structure", kind: "connector" };
    expect(toolWords(history("mcp__deepwiki__read_wiki_structure", { repoName: "zwiim/zwiim" }))).toEqual(words);
    expect(toolWords(live("mcp__deepwiki__read_wiki_structure", "other"))).toEqual(words);
    expect(toolWords(live("mcp.deepwiki.read_wiki_structure", "execute"))).toEqual(words);
    // Zwiim's own server is never a connector.
    expect(toolWords(history("mcp__zwiim-mcp__update_progress", null)).kind).toBe("other");
  });

  it("reads a read that returned an image as looking at it", () => {
    const tool = readTool(history("Read", { file_path: "/tmp/shot.png" }));
    expect(wordsFor(tool)).toEqual({ verb: "View", target: "shot.png", chip: "/tmp/shot.png", kind: "image" });
    expect(wordsFor(readTool(history("Read", { file_path: "/tmp/notes" })), 1).kind).toBe("image");
  });

  it("names the program a command runs", () => {
    expect(programOf("cargo test")).toBe("cargo");
    expect(programOf("cd a && cd 'b c' && npm run build")).toBe("npm");
    expect(programOf("RUST_LOG=debug /usr/bin/git status\nmore")).toBe("git");
    expect(programOf("")).toBe("");
    // A quoted program with spaces in its path, and the wrappers before it.
    expect(programOf('"/Applications/My Tools/bin/rg" -n foo')).toBe("rg");
    expect(programOf("sudo -E env FOO=1 npm test")).toBe("npm");
    expect(programOf("env -u HOME cargo build")).toBe("cargo");
  });
});
