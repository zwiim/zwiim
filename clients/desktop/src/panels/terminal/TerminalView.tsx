import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { DEFAULT_SCROLLBACK_BYTES, hasCapability, type HostController } from "@zwiim/sdk";
import { TERMINAL_BG, TERMINAL_FG, terminalFonts } from "@/lib/appearance";
import { errorMessage, useHost } from "@/lib/host-context";
import { fonts } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";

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

export function TerminalView({
  controller,
  terminalId,
  alive,
  autoFocus,
  onError,
  onApi,
}: {
  controller: HostController;
  terminalId: string;
  /** An ended terminal stays readable; it takes no input or resizes. */
  alive: boolean;
  autoFocus: boolean;
  onError(msg: string): void;
  /** The terminal's handle while it is mounted, then null. */
  onApi?(api: TerminalApi | null): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const aliveRef = useRef(alive);
  aliveRef.current = alive;
  const focusRef = useRef(autoFocus);
  focusRef.current = autoFocus;
  const apiRef = useRef(onApi);
  apiRef.current = onApi;
  const fontFamily = usePref(terminalFonts);
  const fontSize = usePref(() => fonts().terminalSize);
  const shown = useRef<{ term: Terminal; fit(): void } | null>(null);
  const advanced = useHost((s) => hasCapability(s.connection.compat, "settings.advanced"));

  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: fonts().terminalSize,
      fontFamily: terminalFonts(),
      scrollback: scrollbackLines(DEFAULT_SCROLLBACK_BYTES),
      // xterm paints its own canvas: these mirror the `--terminal` token (styles.css), dark in both themes.
      theme: { background: TERMINAL_BG, foreground: TERMINAL_FG },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    // Drawn on the GPU when it can be; xterm's DOM renderer otherwise.
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // no WebGL2
    }

    // Listen before attaching so the initial snapshot is not missed.
    const off = controller.onTerminalOutput((id, out) => {
      if (id !== terminalId) return;
      if (out.kind === "reset") {
        term.reset();
        term.write(out.data);
      } else if (out.kind === "append") {
        term.write(out.data);
      } else if (out.kind === "exit") {
        term.write("\r\n\x1b[2m[process exited]\x1b[0m\r\n");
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
    shown.current = { term, fit: refit };
    apiRef.current?.({
      clear: () => term.clear(),
      text: () => bufferText(term),
      focus: () => term.focus(),
    });
    if (focusRef.current) term.focus();

    return () => {
      apiRef.current?.(null);
      shown.current = null;
      clearTimeout(resizeTimer);
      document.removeEventListener("transitionrun", onSlide);
      document.removeEventListener("transitionend", onSlid);
      document.removeEventListener("transitioncancel", onSlid);
      observer.disconnect();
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

  return <div ref={host} className="animate-fade-in h-full w-full" data-testid="terminal" />;
}
