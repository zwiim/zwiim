import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController } from "@zwiim/sdk";
import { Workbench } from "@/App";
import {
  fontChoices,
  MAX_OTHER_FONTS,
  MONO_FONTS,
  monoFonts,
  stepZoom,
  terminalFonts,
  watchAppearance,
} from "@/lib/appearance";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { prefersReducedMotion } from "@/lib/motion";
import { platform } from "@/lib/platform";
import {
  codeLigatures,
  colorVision,
  editorTheme,
  fonts,
  markdownStyle,
  palette,
  reduceMotion,
  rememberCodeLigatures,
  rememberColorVision,
  rememberFonts,
  rememberPalette,
  rememberReduceMotion,
  rememberSoftDark,
  rememberWelcomed,
  rememberZoom,
  softDark,
  zoom,
} from "@/lib/prefs";
import { applyTheme } from "@/lib/theme";
import boot from "../public/theme-boot.js?raw";
import { FakeTransport, tick } from "./fakes";
import { on, openSettings } from "./ui";

// Vitest hands CSS imports back empty, so read the file; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
const styles: string = fs.readFileSync(path.join(process.cwd(), "src", "styles.css"), "utf8");

afterEach(cleanup);
beforeEach(() => {
  window.localStorage.clear();
  rememberWelcomed();
  const root = document.documentElement;
  root.style.removeProperty("--font-mono");
  root.classList.remove("no-code-ligatures", "soft-dark", "reduce-motion", "switching-theme", "dark");
  root.removeAttribute("data-color-vision");
  root.removeAttribute("data-palette");
});

function bridge(extra: Partial<NativeBridge> = {}): NativeBridge {
  return {
    discover: vi.fn(async () => null),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: true, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u-me", email: "me@example.com" })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    ...extra,
  };
}

async function mount(native: NativeBridge) {
  const client = new HostClient({ transport: new FakeTransport(), random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <Workbench bridge={native} />
    </HostProvider>,
  );
  await tick();
  return controller;
}

const mod = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };

describe("the Editor's theme", () => {
  it("is chosen in Settings, for a light and a dark window apart", async () => {
    const c = await mount(bridge());
    await openSettings("Appearance");
    const select = (name: string) => screen.getByRole("combobox", { name }) as HTMLSelectElement;
    const names = (el: HTMLSelectElement) => [...el.options].map((o) => o.text);
    const [light, dark] = [select("Editor theme, light"), select("Editor theme, dark")];
    expect([light.selectedOptions[0]!.text, dark.selectedOptions[0]!.text]).toEqual(["Same as Code theme", "Same as Code theme"]);
    expect(names(light)).toContain("Solarized Light");
    expect(names(light)).not.toContain("Dracula");
    fireEvent.change(dark, { target: { value: "dracula" } });
    await tick();
    expect(dark.selectedOptions[0]!.text).toBe("Dracula");
    expect([editorTheme(false), editorTheme(true)]).toEqual(["code", "dracula"]);
    c.dispose();
  });
});

describe("appearance preferences", () => {
  it("keeps only offered zoom levels and steps between them, stopping at either end", () => {
    expect(zoom()).toBe(1);
    rememberZoom(1.17);
    expect(zoom()).toBe(1);
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.5, 1)).toBe(1.5);
    expect(stepZoom(0.75, -1)).toBe(0.75);
    expect(stepZoom(1.17, 1)).toBe(1.1);
  });

  it("keeps font names one CSS string can hold, and a terminal size in range", () => {
    expect(fonts()).toEqual({ code: "", terminal: "", terminalSize: 12 });
    rememberFonts({ code: ' Fira "Code"\\\n', terminalSize: 99 });
    expect(fonts()).toEqual({ code: "Fira Code", terminal: "", terminalSize: 24 });
    rememberFonts({ terminalSize: 3.4 });
    expect(fonts().terminalSize).toBe(9);
  });

  it("draws the terminal in its own font, else the code font, else the app's", () => {
    expect(terminalFonts()).toBe(MONO_FONTS);
    rememberFonts({ code: "Fira Code" });
    expect(terminalFonts()).toBe(monoFonts("Fira Code"));
    rememberFonts({ terminal: "Menlo" });
    expect(terminalFonts()).toBe(`"Menlo", ${MONO_FONTS}`);
  });

  it("offers monospace fonts, and the rest only once searched for", () => {
    const all = [
      { name: "Arial", mono: false },
      { name: "Fira Code", mono: true },
      { name: "Menlo", mono: true },
    ];
    expect(fontChoices(all, "")).toEqual({ mono: ["Fira Code", "Menlo"], other: [] });
    expect(fontChoices(all, " AR ")).toEqual({ mono: [], other: ["Arial"] });
    expect(fontChoices(all, "e")).toEqual({ mono: ["Fira Code", "Menlo"], other: [] });
    const many = Array.from({ length: 80 }, (_, i) => ({ name: `Sans ${i}`, mono: false }));
    expect(fontChoices(many, "sans").other).toHaveLength(MAX_OTHER_FONTS);
  });

  it("applies zoom and the code font to the window only when they change", () => {
    const set = vi.fn(async () => {});
    const stop = watchAppearance(bridge({ zoom: { set } }));
    expect(set).not.toHaveBeenCalled();
    rememberZoom(1.25);
    rememberFonts({ terminalSize: 14 });
    expect(set.mock.calls).toEqual([[1.25]]);

    rememberFonts({ code: "Fira Code" });
    expect(document.documentElement.style.getPropertyValue("--font-mono")).toBe(`"Fira Code", ${MONO_FONTS}`);
    rememberFonts({ code: "" });
    expect(document.documentElement.style.getPropertyValue("--font-mono")).toBe("");
    stop();
  });

  it("draws ligatures and the usual colors until told otherwise, keeping only known choices", () => {
    expect([codeLigatures(), softDark(), colorVision(), markdownStyle()]).toEqual([true, false, "default", "default"]);
    window.localStorage.setItem("zwiim.desktop.color_vision", JSON.stringify("purple"));
    window.localStorage.setItem("zwiim.desktop.markdown_style", JSON.stringify("fancy"));
    window.localStorage.setItem("zwiim.desktop.soft_dark", JSON.stringify("yes"));
    expect([softDark(), colorVision(), markdownStyle()]).toEqual([false, "default", "default"]);
  });

  it("marks the window for ligatures off, softer dark and color vision, and unmarks it", () => {
    const root = document.documentElement;
    const stop = watchAppearance(bridge());
    expect(root.classList.contains("no-code-ligatures")).toBe(false);
    expect(root.classList.contains("soft-dark")).toBe(false);
    expect(root.hasAttribute("data-color-vision")).toBe(false);

    rememberCodeLigatures(false);
    rememberSoftDark(true);
    rememberColorVision("red_green");
    expect(root.classList.contains("no-code-ligatures")).toBe(true);
    expect(root.classList.contains("soft-dark")).toBe(true);
    expect(root.getAttribute("data-color-vision")).toBe("red_green");

    rememberColorVision("blue_yellow");
    expect(root.getAttribute("data-color-vision")).toBe("blue_yellow");
    rememberCodeLigatures(true);
    rememberSoftDark(false);
    rememberColorVision("default");
    expect(root.classList.contains("no-code-ligatures")).toBe(false);
    expect(root.classList.contains("soft-dark")).toBe(false);
    expect(root.hasAttribute("data-color-vision")).toBe(false);
    stop();
  });

  it("starts Warm, keeps only known palettes, and remembers Reduce motion", () => {
    expect(palette()).toBe("warm");
    rememberPalette("cool");
    expect(palette()).toBe("cool");
    window.localStorage.setItem("zwiim.desktop.palette", JSON.stringify("neon"));
    expect(palette()).toBe("warm");
    expect(reduceMotion()).toBe(false);
    rememberReduceMotion(true);
    expect(reduceMotion()).toBe(true);
  });

  it("marks the window with the palette and Reduce motion at once, and follows changes", () => {
    const root = document.documentElement;
    const stop = watchAppearance(bridge());
    expect(root.getAttribute("data-palette")).toBe("warm");
    expect(root.classList.contains("reduce-motion")).toBe(false);
    rememberPalette("cool");
    rememberReduceMotion(true);
    expect(root.getAttribute("data-palette")).toBe("cool");
    expect(root.classList.contains("reduce-motion")).toBe(true);
    rememberReduceMotion(false);
    expect(root.classList.contains("reduce-motion")).toBe(false);
    stop();
  });

  describe("without transitions", () => {
    const root = document.documentElement;
    let frames: FrameRequestCallback[];
    beforeEach(() => {
      frames = [];
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    });
    afterEach(() => vi.unstubAllGlobals());

    it("suppresses transitions for one frame while the theme switches", () => {
      applyTheme("dark");
      expect(root.classList.contains("dark")).toBe(true);
      expect(root.classList.contains("switching-theme")).toBe(true);
      frames.forEach((cb) => cb(0));
      expect(root.classList.contains("switching-theme")).toBe(false);
    });

    it("suppresses transitions for one frame while the palette switches, but not at start", () => {
      const stop = watchAppearance(bridge());
      expect(root.classList.contains("switching-theme")).toBe(false);
      rememberPalette("cool");
      expect(root.classList.contains("switching-theme")).toBe(true);
      frames.forEach((cb) => cb(0));
      expect(root.classList.contains("switching-theme")).toBe(false);
      stop();
    });
  });

  it("paints the saved palette, softer dark and Reduce motion before the app loads", () => {
    const root = document.documentElement;
    const run = () => {
      root.removeAttribute("data-palette");
      root.classList.remove("reduce-motion", "soft-dark");
      new Function(boot)();
    };
    run();
    expect(root.getAttribute("data-palette")).toBe("warm");
    expect(root.classList.contains("reduce-motion")).toBe(false);
    expect(root.classList.contains("soft-dark")).toBe(false);
    rememberPalette("cool");
    rememberReduceMotion(true);
    rememberSoftDark(true);
    run();
    expect(root.getAttribute("data-palette")).toBe("cool");
    expect(root.classList.contains("reduce-motion")).toBe(true);
    expect(root.classList.contains("soft-dark")).toBe(true);
    window.localStorage.setItem("zwiim.desktop.palette", "{not json");
    run();
    expect(root.getAttribute("data-palette")).toBe("warm");
  });

  it("makes Tailwind's motion-reduce and motion-safe variants follow the Reduce motion class", () => {
    expect(styles).toMatch(/@custom-variant motion-reduce \{[^]*?:root\.reduce-motion/);
    expect(styles).toMatch(/@custom-variant motion-safe \{[^]*?:root:not\(\.reduce-motion\)/);
  });

  it("counts the Reduce motion setting as reduced motion", () => {
    expect(prefersReducedMotion()).toBe(false);
    rememberReduceMotion(true);
    expect(prefersReducedMotion()).toBe(true);
  });
});

describe("Appearance settings", () => {
  it("zooms from its stepper and from Mod with = - 0", async () => {
    const c = await mount(bridge({ zoom: { set: vi.fn(async () => {}) } }));
    const dialog = openSettings("Appearance");
    fireEvent.click(dialog.getByRole("button", { name: "Larger zoom" }));
    expect(zoom()).toBe(1.1);
    expect(dialog.getByRole("spinbutton", { name: "Zoom" }).textContent).toBe("110%");
    // Reset is its own button; Space on the value resets nothing.
    fireEvent.keyDown(dialog.getByRole("spinbutton", { name: "Zoom" }), { key: " " });
    expect(zoom()).toBe(1.1);
    fireEvent.click(dialog.getByRole("button", { name: "Reset zoom" }));
    expect(zoom()).toBe(1);
    expect((dialog.getByRole("button", { name: "Reset zoom" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.keyDown(window, { key: "-", ...mod });
    fireEvent.keyDown(window, { key: "-", ...mod });
    expect(zoom()).toBe(0.8);
    fireEvent.keyDown(window, { key: "=", ...mod });
    expect(zoom()).toBe(0.9);
    fireEvent.keyDown(window, { key: "0", ...mod });
    expect(zoom()).toBe(1);
    fireEvent.keyDown(window, { key: "=" });
    expect(zoom()).toBe(1);
    c.dispose();
  });

  it("offers no zoom where the window cannot zoom", async () => {
    const c = await mount(bridge());
    const dialog = openSettings("Appearance");
    expect(dialog.getByText("Theme")).toBeTruthy();
    expect(dialog.queryByText("Zoom")).toBeNull();
    fireEvent.keyDown(window, { key: "=", ...mod });
    expect(zoom()).toBe(1);
    c.dispose();
  });

  it("picks fonts from those installed, or by a typed name, and a terminal size from its stepper", async () => {
    const list = vi.fn(async () => [
      { name: "Arial", mono: false },
      { name: "Fira Code", mono: true },
      { name: "Menlo", mono: true },
    ]);
    const c = await mount(bridge({ fonts: { list } }));
    const dialog = openSettings("Appearance");
    const options = () => within(dialog.getByRole("listbox")).getAllByRole("option").map((o) => o.textContent);

    fireEvent.click(dialog.getByRole("button", { name: "Code font: Default" }));
    await tick();
    expect(options()).toEqual(["DefaultJetBrains Mono", "Fira Code", "Menlo"]);
    const search = dialog.getByRole("textbox", { name: "Search fonts" });
    fireEvent.change(search, { target: { value: "ar" } });
    expect(options()).toEqual(["Arial", "Use “ar”"]);
    expect(dialog.getByText("Not monospace")).toBeTruthy();
    fireEvent.change(search, { target: { value: "fira" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(fonts().code).toBe("Fira Code");
    expect(dialog.queryByRole("listbox")).toBeNull();

    const terminal = dialog.getByRole("button", { name: "Terminal font: Default" });
    expect(terminal.textContent).toBe("Default Fira Code");
    fireEvent.click(terminal);
    await tick();
    fireEvent.change(dialog.getByRole("textbox", { name: "Search fonts" }), { target: { value: ' My "Font" ' } });
    fireEvent.keyDown(dialog.getByRole("textbox", { name: "Search fonts" }), { key: "Enter" });
    expect(fonts().terminal).toBe("My Font");

    fireEvent.click(dialog.getByRole("button", { name: "Code font: Fira Code" }));
    await tick();
    fireEvent.keyDown(dialog.getByRole("textbox", { name: "Search fonts" }), { key: "Escape" });
    expect(dialog.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Code font: Fira Code" }));
    await tick();
    fireEvent.click(within(dialog.getByRole("listbox")).getByRole("option", { name: /Default/ }));
    expect(fonts().code).toBe("");
    expect(list).toHaveBeenCalledTimes(1);

    fireEvent.click(dialog.getByRole("button", { name: "Larger terminal text size" }));
    expect(fonts().terminalSize).toBe(13);
    expect(dialog.getByText("13px")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Reset terminal text size" }));
    expect(fonts().terminalSize).toBe(12);
    c.dispose();
  });

  it("previews code and the terminal in the font the list is on, and the terminal at its size", async () => {
    const list = vi.fn(async () => [
      { name: "Fira Code", mono: true },
      { name: "Menlo", mono: true },
    ]);
    const c = await mount(bridge({ fonts: { list } }));
    const dialog = openSettings("Appearance");
    const code = () => dialog.getByTestId("code-font-preview").style.fontFamily;
    const terminal = () => dialog.getByTestId("terminal-font-preview").style;
    const fontsOf = (name: string) => monoFonts(name).replace(/"/g, "");
    const norm = (f: string) => f.replace(/"/g, "");
    expect(norm(code())).toBe(fontsOf(""));
    expect(terminal().fontSize).toBe("12px");

    fireEvent.click(dialog.getByRole("button", { name: "Code font: Default" }));
    await tick();
    const search = dialog.getByRole("textbox", { name: "Search fonts" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(norm(code())).toBe(fontsOf("Fira Code"));
    fireEvent.pointerEnter(dialog.getByRole("option", { name: "Menlo" }));
    expect(norm(code())).toBe(fontsOf("Menlo"));
    expect(norm(terminal().fontFamily)).toBe(fontsOf(""));
    fireEvent.keyDown(search, { key: "Escape" });
    expect(norm(code())).toBe(fontsOf(""));

    rememberFonts({ code: "Fira Code", terminalSize: 15 });
    await tick();
    expect(norm(code())).toBe(fontsOf("Fira Code"));
    expect(norm(terminal().fontFamily)).toBe(fontsOf("Fira Code"));
    expect(terminal().fontSize).toBe("15px");
    c.dispose();
  });

  it("turns ligatures and the softer dark theme on and off, and picks color vision and markdown style", async () => {
    const c = await mount(bridge());
    const dialog = openSettings("Appearance");
    fireEvent.click(dialog.getByTestId("code-ligatures"));
    expect(codeLigatures()).toBe(false);
    fireEvent.click(dialog.getByTestId("soft-dark"));
    expect(softDark()).toBe(true);

    fireEvent.change(dialog.getByRole("combobox", { name: "Color vision" }), { target: { value: "red_green" } });
    expect(colorVision()).toBe("red_green");

    const preview = () => within(dialog.getByTestId("markdown-style-preview")).getByTestId("markdown");
    expect(preview().className).not.toContain("markdown-book");
    fireEvent.click(within(dialog.getByRole("radiogroup", { name: "Markdown files" })).getByRole("radio", { name: "Book" }));
    expect(markdownStyle()).toBe("book");
    await tick();
    expect(preview().className).toContain("markdown-book");
    c.dispose();
  });
  it("picks the palette from preview cards, with arrows, and applies it", async () => {
    const stop = watchAppearance(bridge());
    const c = await mount(bridge());
    const dialog = openSettings("Appearance");
    const group = dialog.getByRole("radiogroup", { name: "Palette" });
    const card = (name: string) => within(group).getByRole("radio", { name });
    expect(card("Warm").getAttribute("aria-checked")).toBe("true");
    expect(card("Cool").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(card("Cool"));
    expect(palette()).toBe("cool");
    expect(document.documentElement.getAttribute("data-palette")).toBe("cool");
    expect(card("Cool").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(card("Cool"), { key: "ArrowLeft" });
    expect(document.documentElement.getAttribute("data-palette")).toBe("warm");
    fireEvent.keyDown(card("Warm"), { key: "ArrowRight" });
    expect(document.documentElement.getAttribute("data-palette")).toBe("cool");
    c.dispose();
    stop();
  });

  it("draws each palette card in the colors of the window's current mode", async () => {
    const c = await mount(bridge());
    const dialog = openSettings("Appearance");
    const warm = () => dialog.getByRole("radio", { name: "Warm" }).querySelector<HTMLElement>("[data-swatch]")!;
    expect(warm().style.backgroundColor).toBe("rgb(250, 249, 246)");
    act(() => document.documentElement.classList.add("dark"));
    await tick();
    expect(warm().style.backgroundColor).toBe("rgb(28, 27, 25)");
    c.dispose();
  });

  it("turns Reduce motion on and off", async () => {
    const stop = watchAppearance(bridge());
    const c = await mount(bridge());
    const dialog = openSettings("Appearance");
    fireEvent.click(dialog.getByRole("switch", { name: "Reduce motion" }));
    expect(reduceMotion()).toBe(true);
    expect(document.documentElement.classList.contains("reduce-motion")).toBe(true);
    fireEvent.click(dialog.getByRole("switch", { name: "Reduce motion" }));
    expect(document.documentElement.classList.contains("reduce-motion")).toBe(false);
    c.dispose();
    stop();
  });
});
