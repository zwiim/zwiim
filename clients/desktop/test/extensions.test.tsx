// Extensions for the Editor: the page they are added on, and what they bring to the file that is typed in.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { ZwiimClientError, type EditorExtension, type FormatResult, type SnippetPack } from "@zwiim/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/App";
import { platform } from "@/lib/platform";
import { rememberWelcomed } from "@/lib/prefs";
import { loadMonaco } from "@/panels/editor/code/monaco";
import { snippetsAt } from "@/panels/editor/code/snippets";
import { codeEditor, codeText, focusCode, selectLines, typeCode, undoCode } from "./code";
import { type FakeTransport, tick } from "./fakes";
import { bridge, mount, workbenchHost } from "./workbench";
import { on, openSettings, settingRow } from "./ui";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

afterEach(cleanup);
beforeEach(() => rememberWelcomed());

const extension = (id: string, more: Partial<EditorExtension> = {}): EditorExtension => ({
  extension_id: id,
  name: id.toUpperCase(),
  description: `What ${id} is for.`,
  kind: "snippets",
  state: "available",
  busy: false,
  version: "1.0.0",
  update: null,
  size: 10,
  license: "MIT",
  page: `https://open-vsx.org/extension/x/${id}`,
  languages: [],
  line_languages: [],
  unsupported: null,
  ...more,
});
const prettier = (more: Partial<EditorExtension> = {}) =>
  extension("prettier", { name: "Prettier", kind: "formatter", languages: ["typescript", "css", "json"], line_languages: ["typescript"], ...more });

/** A Host that keeps `list`, and gives a snippet for each one that is on. */
function withExtensions(t: FakeTransport, list: EditorExtension[]) {
  const row = (id: string) => list.find((e) => e.extension_id === id)!;
  const answer = () => ({ extensions: list.map((e) => ({ ...e })) });
  t.handlers["extensions.list"] = answer;
  t.handlers["extensions.add"] = (p) => (Object.assign(row(p.extension_id), { state: "on", version: row(p.extension_id).update ?? "1.0.0", update: null }), answer());
  t.handlers["extensions.remove"] = (p) => (Object.assign(row(p.extension_id), { state: "available" }), answer());
  t.handlers["extensions.set"] = (p) => (Object.assign(row(p.extension_id), { state: p.on ? "on" : "off" }), answer());
  t.handlers["extensions.snippets"] = (): { packs: SnippetPack[] } => ({
    packs: list
      .filter((e) => e.state === "on")
      .map((e) => ({ extension_id: e.extension_id, name: e.name, snippets: [{ prefixes: [`from-${e.extension_id}`], body: "x", description: "", languages: null }] })),
  });
  return { row };
}

async function click(el: Element) {
  fireEvent.click(el);
  await tick();
}

describe("the Extensions page", () => {
  async function page(list: EditorExtension[], prepare: (t: FakeTransport) => void = () => {}) {
    const t = workbenchHost();
    const host = withExtensions(t, list);
    prepare(t);
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const dialog = openSettings("Extensions");
    await tick();
    return { t, c, dialog, ...host };
  }
  const groups = (dialog: ReturnType<typeof within>) => dialog.getAllByRole("heading", { level: 3 }).map((h: HTMLElement) => h.textContent);

  it("adds one, turns it off, and removes it", async () => {
    const { c, dialog } = await page([extension("a"), extension("b")]);
    expect(groups(dialog)).toEqual(["To add"]);
    const add = settingRow("extension-a").getByRole("button", { name: "Add A" });
    add.focus();
    await click(add);
    expect(groups(dialog)).toEqual(["Added", "To add"]);
    const turn = settingRow("extension-a").getByRole("switch", { name: "A" });
    expect(on(turn)).toBe(true);
    // Its row went to the other group: the keyboard is still on it.
    expect(document.activeElement).toBe(turn);

    await click(turn);
    expect(on(settingRow("extension-a").getByRole("switch"))).toBe(false);

    await click(settingRow("extension-a").getByRole("button", { name: "More for A" }));
    await click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(groups(dialog)).toEqual(["To add"]);
    c.dispose();
  });

  it("says why one was not added, and lets it be tried again", async () => {
    const { t, c } = await page([extension("a")]);
    const add = t.handlers["extensions.add"]!;
    t.handlers["extensions.add"] = () => {
      throw new ZwiimClientError("extension_offline", "The extension store can't be reached. Check your connection and try again.");
    };
    await click(settingRow("extension-a").getByRole("button", { name: "Add A" }));
    expect(settingRow("extension-a").getByRole("alert").textContent).toContain("can't be reached");
    t.handlers["extensions.add"] = add;
    await click(settingRow("extension-a").getByRole("button", { name: "Add A" }));
    expect(settingRow("extension-a").getByRole("switch")).toBeTruthy();
    c.dispose();
  });

  /** The Host takes its time over what it is asked to add, and says so meanwhile. */
  async function slowly(t: FakeTransport, row: EditorExtension) {
    const add = t.handlers["extensions.add"]!;
    let finish = (_: "added" | "failed") => {};
    t.handlers["extensions.add"] = (p) =>
      new Promise((done, fail) => {
        finish = (how) => {
          row.busy = false;
          if (how === "added") done(add(p));
          else fail(new ZwiimClientError("extension_offline", "The extension store can't be reached."));
        };
      });
    const say = async () => {
      await t.feedEvent("extensions.changed", {});
      await tick();
    };
    return {
      start: async () => {
        row.busy = true;
        await say();
      },
      end: async (how: "added" | "failed") => {
        await act(async () => finish(how));
        await say();
      },
    };
  }

  it("keeps the keyboard where it was while one is being added, and after", async () => {
    const { t, c, row } = await page([extension("a"), extension("b")]);
    const host = await slowly(t, row("a"));
    const add = settingRow("extension-a").getByRole("button", { name: "Add A" });
    add.focus();
    await click(add);
    await host.start();
    const adding = settingRow("extension-a").getByRole("button", { name: "Adding A" });
    expect(document.activeElement).toBe(adding);
    await click(adding);
    expect(t.calls.filter((x) => x.op === "extensions.add")).toHaveLength(1);
    await host.end("added");
    expect(document.activeElement).toBe(settingRow("extension-a").getByRole("switch"));
    c.dispose();
  });

  it("leaves one that could not be updated where it is, and says why", async () => {
    const { t, c, dialog, row } = await page([extension("a", { state: "on", update: "2.0.0" })]);
    const host = await slowly(t, row("a"));
    await click(settingRow("extension-a").getByRole("button", { name: "Update A to 2.0.0" }));
    await host.start();
    expect(groups(dialog)).toEqual(["Added"]);
    expect(on(settingRow("extension-a").getByRole("switch"))).toBe(true);
    await host.end("failed");
    expect(settingRow("extension-a").getByRole("alert").textContent).toContain("can't be reached");
    c.dispose();
  });

  it("follows what another device does", async () => {
    const { t, c, row } = await page([extension("a")]);
    row("a").busy = true;
    await t.feedEvent("extensions.changed", {});
    await tick();
    expect(settingRow("extension-a").getByRole("button", { name: "Adding A" })).toBeTruthy();
    row("a").busy = false;
    row("a").state = "on";
    await t.feedEvent("extensions.changed", {});
    await tick();
    expect(settingRow("extension-a").getByRole("switch")).toBeTruthy();
    c.dispose();
  });

  it("offers a newer version, and leaves out a kind it does not know", async () => {
    const { c } = await page([extension("a", { state: "on", update: "2.0.0" }), extension("z", { kind: "debugger" as never })]);
    expect(document.querySelector('[data-setting-id="extension-z"]')).toBeNull();
    await click(settingRow("extension-a").getByRole("button", { name: "Update A to 2.0.0" }));
    expect(settingRow("extension-a").queryByRole("button", { name: /^Update/ })).toBeNull();
    expect(settingRow("extension-a").getByText(/Version 2\.0\.0/)).toBeTruthy();
    c.dispose();
  });

  const node = (state: "ready" | "missing") => ({ state, version: state === "ready" ? "24.5.0" : null, need: "Node 22.21 or later", found: null, done: null, total: null, error: null });
  const runtimes = (t: FakeTransport, state: "ready" | "missing") => (t.handlers["connector.runtime.status"] = () => ({ supported: true, reason: null, node: node(state), uv: node("missing") }));

  it("says what a formatter may do before it is added", async () => {
    const { t, c } = await page([prettier()], (t) => runtimes(t, "ready"));
    await click(settingRow("extension-prettier").getByRole("button", { name: "Add Prettier" }));
    const ask = () => within(screen.getByRole("dialog", { name: "Add Prettier?" }));
    expect(ask().getByText(/change your files, use the network, start programs/)).toBeTruthy();
    await click(ask().getByRole("button", { name: "Cancel" }));
    expect(t.calls.some((x) => x.op === "extensions.add")).toBe(false);
    await click(settingRow("extension-prettier").getByRole("button", { name: "Add Prettier" }));
    await click(ask().getByRole("button", { name: "Add" }));
    expect(screen.queryByRole("dialog", { name: "Add Prettier?" })).toBeNull();
    expect(on(settingRow("extension-prettier").getByRole("switch"))).toBe(true);
    c.dispose();
  });

  it("offers Node where a formatter that is added has none", async () => {
    const { t, c } = await page([prettier({ state: "on" })], (t) => runtimes(t, "missing"));
    expect(settingRow("extension-prettier").getByText("Needs Node 22.21 or later")).toBeTruthy();
    t.handlers["connector.runtime.install"] = () => ({ runtime: "node", state: node("ready") });
    await click(settingRow("extension-prettier").getByRole("button", { name: "Install Node for Zwiim" }));
    expect(settingRow("extension-prettier").queryByText(/Needs Node/)).toBeNull();
    c.dispose();
  });

  it("does not add a formatter where it can't run", async () => {
    const { c } = await page([prettier({ unsupported: "Needs a Mac" })], (t) => runtimes(t, "missing"));
    expect(settingRow("extension-prettier").getByText(/Needs a Mac/)).toBeTruthy();
    expect((settingRow("extension-prettier").getByRole("button", { name: "Add Prettier" }) as HTMLButtonElement).disabled).toBe(true);
    c.dispose();
  });

  it("is not there on an older Host", async () => {
    const t = workbenchHost();
    const hello = t.handlers["host.hello"]!({}) as { capabilities: string[] };
    t.handlers["host.hello"] = () => ({ ...hello, capabilities: hello.capabilities.filter((c) => c !== "extensions") });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const dialog = openSettings("General");
    expect(dialog.queryByText("Extensions")).toBeNull();
    c.dispose();
  });
});

/** The Editor on w2 with `path` open, `review`: how many changes of it are left to review. */
async function editor(path: string, content: string, { review = 0, list = [] as EditorExtension[], readonly = false } = {}) {
  const t = workbenchHost();
  const host = withExtensions(t, list);
  const left = { review };
  const hello = t.handlers["host.hello"]!({}) as { capabilities: string[] };
  t.handlers["host.hello"] = () => ({ ...hello, capabilities: [...hello.capabilities, "workspace.review"] });
  t.handlers["workspace.tree"] = () => [{ name: path, path, kind: "file" }];
  t.handlers["files.read"] = () => ({ path, content, etag: "e", mtime_ms: null, readonly, line_ending: "lf" });
  t.handlers["git.status"] = () => [];
  t.handlers["git.diff"] = () => ({ base_commit: "b".repeat(40), truncated: false, files: [] });
  t.handlers["review.list"] = () => ({ list_id: "", files: [], truncated: false });
  t.handlers["review.file"] = () => ({ patch: null, changes: Array(left.review).fill({ old: [1, 1], new: [1, 1] }), kept_id: left.review ? "k" : null, now_id: left.review ? "n" : null, yours: false });
  const c = await mount(t, <Workbench bridge={bridge()} />);
  await click(screen.getByText("repo-w2"));
  await click(screen.getByRole("button", { name: "Editor" }));
  // The Chat view has a list of its own, out of sight.
  const trees = screen.getAllByTestId("file-tree").filter((el) => !el.closest("[inert]"));
  await click(within(trees[0]!).getByText(path));
  await tick();
  const name = `Code of ${path}`;
  await screen.findByRole("textbox", { name });
  const press = async () => {
    fireEvent.keyDown(document.activeElement ?? window, { key: "Ï", code: "KeyF", shiftKey: true, altKey: true });
    await tick();
  };
  return { t, c, name, left, press, ...host };
}
const said = () => screen.getByTestId("file-said").textContent;
const palette = async (query: string) => {
  fireEvent.keyDown(window, { key: "k", code: "KeyK", ...(platform() === "macos" ? { metaKey: true } : { ctrlKey: true }) });
  await tick();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: query } });
};

/** What the code's right-click menu has now, each by its name. With nothing in it there is none; jsdom can't copy, so nor can this. */
const menuOf = (name: string) => {
  act(() => codeEditor(name).trigger("test", "editor.action.showContextMenu", null));
  const items = [...codeEditor(name).getContainerDomNode().querySelector(".shadow-root-host")?.shadowRoot!.querySelectorAll<HTMLElement>(".action-menu-item") ?? []];
  return new Map(items.map((item) => [item.querySelector(".action-label")!.textContent, item]));
};
const FORMATS = ["Format file", "Format selection"];
const formatsIn = (name: string) => [...menuOf(name).keys()].filter((label) => FORMATS.includes(label!));

describe("Format file", () => {
  it("lays out a JSON file as one step to take back, and does not save it", async () => {
    const { t, c, name, press } = await editor("a.json", '{"a":1,"b":[]}\n');
    focusCode(name);
    await press();
    expect(codeText(name)).toBe('{\n  "a": 1,\n  "b": []\n}\n');
    expect(said()).toBe("Formatted");
    expect(t.calls.some((x) => x.op === "files.write")).toBe(false);
    await press();
    expect(said()).toBe("Already formatted");
    undoCode(name);
    expect(codeText(name)).toBe('{"a":1,"b":[]}\n');
    c.dispose();
  });

  it("waits while something of the file is left to review", async () => {
    const { c, name, press, left } = await editor("a.json", '{"a":1}', { review: 3 });
    focusCode(name);
    await press();
    expect(codeText(name)).toBe('{"a":1}');
    expect(said()).toBe("Review the 3 changes first");
    left.review = 0;
    await press();
    expect(said()).toBe("Formatted");
    c.dispose();
  });

  it("does nothing when it cannot be told what is left to review", async () => {
    const { t, c, name, press } = await editor("a.json", '{"a":1}');
    t.handlers["review.file"] = () => {
      throw new Error("mid-merge");
    };
    focusCode(name);
    await press();
    expect(codeText(name)).toBe('{"a":1}');
    expect(said()).toContain("Couldn’t see what is left to review");
    c.dispose();
  });

  it("leaves alone what was typed while it asked", async () => {
    const { t, c, name, press } = await editor("a.json", '{"a":1}');
    let answer = (_: unknown) => {};
    t.handlers["review.file"] = () => new Promise((r) => (answer = r));
    focusCode(name);
    await press();
    typeCode(name, "2", 6);
    await act(async () => answer({ patch: null, changes: [], kept_id: null, now_id: null, yours: false }));
    await tick();
    expect(codeText(name)).toBe('{"a":12}');
    expect(said()).toContain("The file changed while it was being formatted");
    c.dispose();
  });

  it("runs once however often it is asked while it runs", async () => {
    const { t, c, name, press } = await editor("a.json", '{"a":1}');
    let answer = (_: unknown) => {};
    t.handlers["review.file"] = () => new Promise((r) => (answer = r));
    focusCode(name);
    await press();
    await press();
    await act(async () => answer({ patch: null, changes: [], kept_id: null, now_id: null, yours: false }));
    await tick();
    expect(t.calls.filter((x) => x.op === "review.file" && x.params.file === "a.json").length).toBeLessThanOrEqual(1);
    expect(said()).toBe("Formatted");
    c.dispose();
  });

  it("says so for a file that is only read", async () => {
    const { c, name, press } = await editor("a.json", '{"a":1}', { readonly: true });
    focusCode(name);
    await press();
    expect(codeText(name)).toBe('{"a":1}');
    expect(said()).toBe("This file can’t be edited here");
    c.dispose();
  });

  it("says where a file cannot be read, and changes nothing", async () => {
    const { c, name, press } = await editor("a.json", '{\n"a" 1}');
    focusCode(name);
    await press();
    expect(codeText(name)).toBe('{\n"a" 1}');
    expect(said()).toBe("Couldn’t format: line 2, colon expected");
    c.dispose();
  });

  it("runs from the palette too", async () => {
    const { c, name } = await editor("a.json", '{"a":1}');
    await palette("format");
    await click(screen.getByRole("option", { name: /Format file/ }));
    await tick();
    expect(codeText(name)).toBe('{\n  "a": 1\n}');
    c.dispose();
  });

  it("leaves its key to other text: there it types a letter", async () => {
    const { c, name } = await editor("a.json", '{"a":1}');
    const box = screen.getAllByRole("textbox").find((b) => b.tagName === "TEXTAREA" && b.getAttribute("aria-label") !== name && !b.closest("[inert]"))!;
    expect(fireEvent.keyDown(box, { key: "Ï", code: "KeyF", shiftKey: true, altKey: true })).toBe(true);
    await tick();
    expect(codeText(name)).toBe('{"a":1}');
    c.dispose();
  });

  it("says so for a file it has no formatter for, and is not in the palette there", async () => {
    const { c, name, press } = await editor("a.rs", "fn main(){}");
    focusCode(name);
    await press();
    expect(codeText(name)).toBe("fn main(){}");
    expect(said()).toBe("No formatter for .rs files");
    await palette("format");
    expect(screen.queryByRole("option", { name: /Format file/ })).toBeNull();
    c.dispose();
  });
});

describe("Format file, by a formatter that was added", () => {
  const by = { version: "3.5.3", own: true, wanted: false };
  /** A file with Prettier on, which answers with `result`. */
  async function withPrettier(path: string, content: string, result: Omit<FormatResult, "extension_id" | "name"> | (() => never)) {
    const e = await editor(path, content, { list: [prettier({ state: "on" })] });
    e.t.handlers["extensions.format"] = () => (typeof result === "function" ? result() : { extension_id: "prettier", name: "Prettier", ...result });
    focusCode(e.name);
    const asked = () => e.t.calls.filter((x) => x.op === "extensions.format").map((x) => x.params);
    return { ...e, asked };
  }

  it("types what it made of the file, as one step to take back", async () => {
    const { c, name, press, asked } = await withPrettier("a.ts", "let a=1", { outcome: "formatted", text: "let a = 1;\n", by } as never);
    await press();
    expect(asked()).toEqual([{ workspace_id: "w2", path: "a.ts", language: "typescript", text: "let a=1" }]);
    expect(codeText(name)).toBe("let a = 1;\n");
    expect(said()).toBe("Formatted with Prettier 3.5.3");
    undoCode(name);
    expect(codeText(name)).toBe("let a=1");
    c.dispose();
  });

  it("is used for JSON too, in place of the one that is built in", async () => {
    const { c, name, press } = await withPrettier("a.json", '{"a":1}', { outcome: "formatted", text: '{ "a": 1 }\n', by } as never);
    await press();
    expect(codeText(name)).toBe('{ "a": 1 }\n');
    c.dispose();
  });

  it.each([
    ["the same text", { outcome: "formatted", text: "a", by }, "Already formatted"],
    ["a version that is not the project's", { outcome: "formatted", text: "a;", by: { version: "3.7.4", own: false, wanted: true } }, "Formatted with Prettier 3.7.4, not your project’s"],
    ["a file it is to leave", { outcome: "ignored", by }, "Prettier is told to leave this file alone"],
    ["a mistake in the file", { outcome: "failed", why: "Expression expected.", line: 12, by }, "Couldn’t format: line 12, expression expected"],
    ["a mistake in its settings", { outcome: "failed", why: "YAML Error in .prettierrc: Expected more", line: null, by }, "Couldn’t format: YAML Error in .prettierrc: Expected more"],
  ])("says what came of %s", async (_, result, want) => {
    const { c, press } = await withPrettier("a.css", "a", result as never);
    await press();
    expect(said()).toBe(want);
    c.dispose();
  });

  it("changes nothing when it fails, is stopped or has no Node", async () => {
    let code = "extension_stopped";
    const { c, name, press } = await withPrettier("a.css", "a", () => {
      throw new ZwiimClientError(code, "Prettier couldn't format: it took too long and was stopped");
    });
    await press();
    expect(said()).toBe("Prettier couldn't format: it took too long and was stopped");
    code = "runtime_missing";
    await press();
    expect(said()).toBe("Prettier needs Node. Get it in Settings, Extensions");
    expect(codeText(name)).toBe("a");
    c.dispose();
  });

  it("drops what it made of a file that was typed in meanwhile", async () => {
    const { t, c, name, press } = await withPrettier("a.css", "a", { outcome: "ignored", by } as never);
    let answer = (_: unknown) => {};
    t.handlers["extensions.format"] = () => new Promise((r) => (answer = r));
    await press();
    expect(said()).toBe("Formatting…");
    typeCode(name, "b", 1);
    await act(async () => answer({ extension_id: "prettier", name: "Prettier", outcome: "formatted", text: "a;", by }));
    await tick();
    expect(codeText(name)).toBe("ab");
    expect(said()).toContain("The file changed while it was being formatted");
    c.dispose();
  });

  it("waits for the review like the other", async () => {
    const e = await editor("a.ts", "let a=1", { list: [prettier({ state: "on" })], review: 1 });
    focusCode(e.name);
    await e.press();
    expect(said()).toBe("Review the 1 change first");
    expect(e.t.calls.some((x) => x.op === "extensions.format")).toBe(false);
    e.c.dispose();
  });

  it("is not asked once it is turned off", async () => {
    const e = await editor("a.ts", "let a=1", { list: [prettier({ state: "off" })] });
    focusCode(e.name);
    await e.press();
    expect(said()).toBe("No formatter for .ts files");
    e.c.dispose();
  });

  it("takes only the lines selected, where it can", async () => {
    const { c, name, asked } = await withPrettier("a.ts", "one\ntwo\nthree", { outcome: "formatted", text: "one\nTWO\nthree", by } as never);
    await palette("format");
    expect(screen.queryByRole("option", { name: /Format selection/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    await tick();
    selectLines(name, 2, 2);
    await palette("format");
    await click(screen.getByRole("option", { name: /Format selection/ }));
    await tick();
    expect(asked()[0]).toMatchObject({ range: [4, 7] });
    expect(codeText(name)).toBe("one\nTWO\nthree");
    c.dispose();
  });

  it("leaves empty lines alone", async () => {
    const { c, name, asked } = await withPrettier("a.ts", "\n\nlet a", { outcome: "ignored", by } as never);
    selectLines(name, 1, 2);
    await palette("format");
    await click(screen.getByRole("option", { name: /Format selection/ }));
    await tick();
    expect(asked()).toEqual([]);
    expect(said()).toBe("Nothing to format in these lines");
    c.dispose();
  });

  it("is in the right-click menu, with its key, and does the same from there", async () => {
    const { c, name, asked } = await withPrettier("a.ts", "one\ntwo\nthree", { outcome: "formatted", text: "one\nTWO\nthree", by } as never);
    expect(formatsIn(name)).toEqual(["Format file"]);
    selectLines(name, 2, 2);
    expect(formatsIn(name)).toEqual(FORMATS);
    const items = menuOf(name);
    expect(items.has("Command Palette")).toBe(false);
    expect(items.get("Format file")!.querySelector(".keybinding")!.textContent).toMatch(/F$/);
    // Monaco lets a menu that has just opened ignore the mouse for a moment, so that the click that opened it picks nothing.
    await act(() => new Promise((done) => setTimeout(done, 150)));
    fireEvent.mouseUp(items.get("Format selection")!);
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(asked()).toMatchObject([{ range: [4, 7] }]);
    expect(codeText(name)).toBe("one\nTWO\nthree");
    c.dispose();
  });

  it.each([
    ["a.rs", {}, []],
    ["a.json", {}, ["Format file"]],
    ["a.json", { readonly: true }, []],
  ])("is in the right-click menu of %s (%o) as %j", async (path, more, has) => {
    const { c, name } = await editor(path, "{}", more);
    focusCode(name);
    selectLines(name, 1, 1);
    expect(formatsIn(name)).toEqual(has);
    c.dispose();
  });

  it("has no Format selection for a language it takes only whole files of", async () => {
    const { c, name } = await withPrettier("a.css", "a\nb", { outcome: "ignored", by } as never);
    selectLines(name, 1, 1);
    await palette("format");
    expect(screen.queryByRole("option", { name: /Format selection/ })).toBeNull();
    expect(screen.getByRole("option", { name: /Format file/ })).toBeTruthy();
    c.dispose();
  });
});

describe("the snippets of extensions", () => {
  it("are suggested in the Editor, for as long as the extension is on", async () => {
    const { t, c, name, row } = await editor("a.txt", "", { list: [extension("a", { state: "on" })] });
    const monaco = await loadMonaco();
    const offered = () => {
      const model = codeEditor(name).getModel()!;
      return snippetsAt(monaco, model, model.getPositionAt(0)).suggestions.map((s) => (s.label as { label: string }).label);
    };
    expect(offered()).toEqual(["from-a"]);
    row("a").state = "off";
    await t.feedEvent("extensions.changed", {});
    await tick();
    expect(offered()).toEqual([]);
    c.dispose();
  });
});
