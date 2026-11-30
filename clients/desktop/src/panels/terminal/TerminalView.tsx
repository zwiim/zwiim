import { useContext, useEffect, useRef, useState } from "react";
import { MessageSquare, Copy } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { DEFAULT_SCROLLBACK_BYTES, hasCapability, type HostController } from "@zwiim/sdk";
import { terminalFonts } from "@/lib/appearance";
import { errorMessage, useHost } from "@/lib/host-context";
import { isModKey, platform } from "@/lib/platform";
import { fonts, terminalDark } from "@/lib/prefs";
import { matches, terminalCombo } from "@/lib/shortcuts";
import { usePref } from "@/lib/use-pref";
import { TerminalActionsContext, webAddress } from "./actions";
import { selectionBlock } from "./excerpt";
import { FindBar, type FindResults } from "./FindBar";
import { fileMentions, linkRange } from "./links";
import { EXITED, keptOutput, showOutput } from "./output-cache";
import { onThemeChange, terminalTheme } from "./theme";

/**
 * Sends keystrokes one request at a time so they reach the PTY in order,
 * coalescing what is typed while a write is in flight. Never retries: a
 * failed write drops its bytes and reports the error.
 */
export class InputQueue {
  private buffer = "";
  private inFlight = false;
  constructor(
    private readonly send: (data: string) => Promise<unknown>,
    private readonly onError: (e: unknown) => void,
  ) {}

  push(data: string): void {
    this.buffer += data;
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.inFlight || !this.buffer) return;
    const data = this.buffer;
    this.buffer = "";
    this.inFlight = true;
    try {
      await this.send(data);
    } catch (e) {
      this.buffer = "";
      this.onError(e);
    } finally {
      this.inFlight = false;
    }
    void this.pump();
  }
}

/**
 * Lines this window keeps of a terminal whose host keeps `bytes` of its
 * output: about one line per 80 bytes, so scrolling back shows what the host
 * would replay, within what xterm draws without strain.
 */
export function scrollbackLines(bytes: number): number {
  return Math.min(50_000, Math.max(1_000, Math.round(bytes / 80)));
}

/** What the dock asks of the terminal on screen. */
export interface TerminalApi {
  /** Empty the screen and this window's scrollback (the Host keeps its own). */
  clear(): void;
  /** Everything this window holds of it, as plain text. */
  text(): string;
  focus(): void;
  /** Open the find bar (⌘F). */
  find(): void;
}

/** All of `term`'s buffer as text, trailing blank lines dropped. */
function bufferText(term: Terminal): string {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    const line = buf.getLine(i);
    if (!line) continue;
    // A wrapped row continues the one before it.
    if (line.isWrapped && lines.length) lines[lines.length - 1] += line.translateToString(true);
    else lines.push(line.translateToString(true));
  }
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  return lines.join("\n");
}

const MOD_CLICK = platform() === "macos" ? "⌘-click" : "Ctrl-click";

/** A hint over a link, or the bar over a selection, at a point in the view. */
type Float = { x: number; y: number };

export function TerminalView({
  controller,
  terminalId,
  alive,
  autoFocus,
  onError,
  onApi,
  workspaceId,
  name = "Terminal",
}: {
  controller: HostController;
  terminalId: string;
  /** An ended terminal stays readable; it takes no input or resizes. */
  alive: boolean;
  autoFocus: boolean;
  onError(msg: string): void;
  /** The terminal's handle while it is mounted, then null. */
  onApi?(api: TerminalApi | null): void;
  /** Its worktree: `path:line` inside it opens the file; its chat takes selections. */
  workspaceId?: string;
  /** What the chat calls it. */
  name?: string;
}) {
  const actions = useContext(TerminalActionsContext);
  const workspace = useHost((s) => s.workspaces?.find((w) => w.workspace_id === workspaceId) ?? null);
  const hasChat = useHost((s) => !!workspaceId && (s.sessionsByWorkspace[workspaceId]?.length ?? 0) > 0);
  const latest = useRef({ actions, workspace, workspaceId, name, hasChat });
  latest.current = { actions, workspace, workspaceId, name, hasChat };
  const [tip, setTip] = useState<(Float & { text: string }) | null>(null);
  const [selection, setSelection] = useState<Float | null>(null);
  const [finding, setFinding] = useState(false);
  const [results, setResults] = useState<FindResults | null>(null);
  const dark = usePref(terminalDark);
  const host = useRef<HTMLDivElement>(null);
  const aliveRef = useRef(alive);
  aliveRef.current = alive;
  const focusRef = useRef(autoFocus);
  focusRef.current = autoFocus;
  const apiRef = useRef(onApi);
  apiRef.current = onApi;
  const fontFamily = usePref(terminalFonts);
  const fontSize = usePref(() => fonts().terminalSize);
  const shown = useRef<{ term: Terminal; fit(): void; search: SearchAddon; recolor(): void } | null>(null);
  const advanced = useHost((s) => hasCapability(s.connection.compat, "settings.advanced"));

  useEffect(() => {
    const el = host.current!;
    const where = (e: MouseEvent): Float => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const hover = (e: MouseEvent, text: string) => setTip({ ...where(e), text: `${text} · ${MOD_CLICK}` });
    const leave = () => setTip(null);
    /** An http(s) address, on ⌘-click (Ctrl off a Mac) so a plain click can still select; nothing else opens. */
    const openWeb = (e: MouseEvent, uri: string) => {
      const url = webAddress(uri);
      if (!url || !isModKey(e)) return;
      e.preventDefault();
      latest.current.actions?.openUrl(url);
    };
    const term = new Terminal({
      cursorBlink: true,
      fontSize: fonts().terminalSize,
      fontFamily: terminalFonts(),
      scrollback: scrollbackLines(DEFAULT_SCROLLBACK_BYTES),
      // xterm paints its own canvas in the `--terminal-*` colours its box has (styles.css).
      theme: terminalTheme(el),
      // Output is text people read: colours a program picks are lifted to 4.5:1 on either theme.
      minimumContrastRatio: 4.5,
      // Find marks its matches with decorations.
      allowProposedApi: true,
      // OSC 8 hyperlinks a program prints: the same rule as an address in the text, never xterm's own
      // confirm-and-window.open.
      linkHandler: {
        activate: openWeb,
        hover: (e) => hover(e, "Open in the Zwiim browser"),
        leave,
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);
    // An http(s) address in the text opens in the Zwiim browser.
    term.loadAddon(new WebLinksAddon(openWeb, { hover: (e) => hover(e, "Open in the Zwiim browser"), leave }));
    // `path:line` inside the worktree opens the file; a path outside it is no link.
    const files = term.registerLinkProvider({
      provideLinks(y, callback) {
        const { workspace: ws, workspaceId: id, actions: act } = latest.current;
        const line = term.buffer.active.getLine(y - 1);
        if (!ws || !id || !act?.openFile || !line) return callback(undefined);
        const links = fileMentions(line.translateToString(true), ws).map((m) => ({
          // Offsets in the text are not columns once a wide character comes before.
          range: linkRange(line, m, y),
          text: `${m.path}:${m.line}`,
          activate: (e: MouseEvent) => {
            if (!isModKey(e)) return;
            e.preventDefault();
            latest.current.actions?.openFile?.(id, m.path);
          },
          hover: (e: MouseEvent) => hover(e, `Open ${m.path.split("/").pop()} in Zwiim`),
          leave,
        }));
        callback(links.length ? links : undefined);
      },
    });
    term.open(el);
    const recolor = () => {
      const theme = terminalTheme(el);
      term.options.theme = theme;
      search.clearActiveDecoration?.();
    };
    const offTheme = onThemeChange(recolor);
    const offResults = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setResults({ index: resultIndex + 1, count: resultCount }),
    );
    // ⌘F finds and ⌘K clears, from the registry; every other key is the shell's.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (matches(e, terminalCombo("terminal-find"))) {
        e.preventDefault();
        setFinding(true);
        return false;
      }
      if (matches(e, terminalCombo("terminal-clear"))) {
        e.preventDefault();
        term.clear();
        return false;
      }
      return true;
    });
    // A selection made with the pointer offers Copy and Add to chat where the pointer let go.
    const onUp = (e: MouseEvent) => {
      const at = where(e);
      requestAnimationFrame(() => setSelection(term.hasSelection() && term.getSelection().trim() ? at : null));
    };
    el.addEventListener("mouseup", onUp);
    const offSelection = term.onSelectionChange(() => {
      if (!term.hasSelection()) setSelection(null);
    });
    // Drawn on the GPU when it can be; xterm's DOM renderer otherwise.
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // no WebGL2
    }

    // An ended terminal is gone from the Host: what this window kept of it is all there is.
    if (!aliveRef.current) term.write(keptOutput(controller, terminalId));
    const unshow = showOutput(controller, terminalId);
    // Listen before attaching so the initial snapshot is not missed.
    const off = controller.onTerminalOutput((id, out) => {
      if (id !== terminalId) return;
      if (out.kind === "reset") {
        term.reset();
        term.write(out.data);
      } else if (out.kind === "append") {
        term.write(out.data);
      } else if (out.kind === "exit") {
        term.write(EXITED);
      }
    });
    controller.attachTerminal(terminalId);

    const input = new InputQueue(
      (data) => controller.client.request("terminal.write", { terminal_id: terminalId, data }),
      (e) => onError(errorMessage(e)),
    );
    const onData = term.onData((d) => aliveRef.current && input.push(d));

    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const onResize = term.onResize(({ cols, rows }) => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!aliveRef.current) return;
        controller.client
          .request("terminal.resize", { terminal_id: terminalId, cols, rows })
          .catch((e) => onError(errorMessage(e)));
      }, 100);
    });
    // While the dock folds open or shut, fit once at the end, not every frame.
    let sliding = 0;
    const refit = () => {
      // A collapsed panel has no size; fitting to it would shrink the PTY.
      if (sliding || el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        fit.fit();
      } catch {
        // not laid out yet
      }
    };
    const slides = (e: TransitionEvent) =>
      e.propertyName === "height" && e.target instanceof Node && e.target.contains(el);
    const onSlide = (e: TransitionEvent) => {
      if (slides(e)) sliding++;
    };
    const onSlid = (e: TransitionEvent) => {
      if (!slides(e) || !sliding) return;
      if (--sliding === 0) refit();
    };
    document.addEventListener("transitionrun", onSlide);
    document.addEventListener("transitionend", onSlid);
    document.addEventListener("transitioncancel", onSlid);
    const observer = new ResizeObserver(refit);
    observer.observe(el);
    shown.current = { term, fit: refit, search, recolor };
    apiRef.current?.({
      clear: () => term.clear(),
      text: () => bufferText(term),
      focus: () => term.focus(),
      find: () => setFinding(true),
    });
    if (focusRef.current) term.focus();

    return () => {
      apiRef.current?.(null);
      unshow();
      shown.current = null;
      clearTimeout(resizeTimer);
      document.removeEventListener("transitionrun", onSlide);
      document.removeEventListener("transitionend", onSlid);
      document.removeEventListener("transitioncancel", onSlid);
      observer.disconnect();
      el.removeEventListener("mouseup", onUp);
      offTheme();
      offResults.dispose();
      offSelection.dispose();
      files.dispose();
      onData.dispose();
      onResize.dispose();
      off();
      term.dispose();
    };
  }, [controller, terminalId, onError]);

  // As much as the host keeps (Settings → Advanced), read when the terminal opens.
  useEffect(() => {
    if (!advanced) return;
    let live = true;
    controller.client.request("settings.get", {}).then(
      (s) => {
        const bytes = s.values["terminal.scrollback"];
        const t = shown.current;
        if (live && t && typeof bytes === "number") t.term.options.scrollback = scrollbackLines(bytes);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [controller, terminalId, advanced]);

  // A font chosen in Settings redraws open terminals, refitted to the new cell size.
  useEffect(() => {
    const t = shown.current;
    if (!t || (t.term.options.fontFamily === fontFamily && t.term.options.fontSize === fontSize)) return;
    t.term.options.fontFamily = fontFamily;
    t.term.options.fontSize = fontSize;
    t.fit();
  }, [fontFamily, fontSize]);

  // "Always dark" moves the box into dark colours; xterm repaints in them, without a remount.
  useEffect(() => shown.current?.recolor(), [dark]);

  function find(query: string, backwards: boolean, incremental: boolean) {
    const t = shown.current;
    if (!t) return;
    if (!query) {
      t.search.clearDecorations();
      setResults(null);
      return;
    }
    const theme = terminalTheme(host.current!);
    const options = {
      incremental,
      decorations: {
        matchBackground: theme.match,
        matchOverviewRuler: theme.match,
        activeMatchBackground: theme.matchActive,
        activeMatchColorOverviewRuler: theme.matchActive,
      },
    };
    const found = backwards ? t.search.findPrevious(query, options) : t.search.findNext(query, options);
    if (!found) setResults({ index: 0, count: 0 });
  }

  function closeFind() {
    shown.current?.search.clearDecorations();
    setFinding(false);
    setResults(null);
    shown.current?.term.focus();
  }

  const selected = () => shown.current?.term.getSelection() ?? "";
  const chat = actions?.addToChat && workspaceId && hasChat;

  return (
    <div className="relative h-full w-full">
      <div ref={host} className="animate-fade-in h-full w-full" data-testid="terminal" />
      {tip && !selection && (
        <span
          role="tooltip"
          className="bg-foreground text-background rounded-control animate-tooltip-in pointer-events-none absolute z-10 px-2 py-1 text-xs whitespace-nowrap"
          style={{ left: tip.x, top: Math.max(0, tip.y - 32) }}
        >
          {tip.text}
        </span>
      )}
      {selection && (
        <div
          role="toolbar"
          aria-label="Selected output"
          className="bg-popover border-border rounded-popover shadow-pop absolute z-10 flex gap-0.5 border p-0.5"
          style={{ left: Math.max(4, selection.x - 60), top: Math.max(4, selection.y - 40) }}
          onKeyDown={(e) => e.key === "Escape" && setSelection(null)}
        >
          <button
            type="button"
            className="hover:bg-muted rounded-control text-ui flex h-7 items-center gap-1.5 px-2 transition-colors duration-120"
            onClick={() => {
              void navigator.clipboard?.writeText(selected()).catch(() => {});
              setSelection(null);
            }}
          >
            <Copy className="size-3.5" aria-hidden />
            Copy
          </button>
          {chat && (
            <button
              type="button"
              className="bg-brand text-brand-foreground hover:bg-brand/88 rounded-control text-ui flex h-7 items-center gap-1.5 px-2 transition-colors duration-120"
              onClick={() => {
                actions.addToChat!(workspaceId, selectionBlock(name, selected()));
                shown.current?.term.clearSelection();
                setSelection(null);
              }}
            >
              <MessageSquare className="size-3.5" aria-hidden />
              Add to chat
            </button>
          )}
        </div>
      )}
      {finding && <FindBar results={results} onFind={find} onClose={closeFind} />}
    </div>
  );
}
