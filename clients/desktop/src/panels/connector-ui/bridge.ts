// An MCP App's side of the conversation with Zwiim (MCP Apps, 2026-01-26):
// what the app posts comes here, checked, and goes back as the spec orders.
// The app gets what its tool was given and returned once it says it is
// ready; its tool calls and reads go to its own connector through the Host.

import { isOpenableLink } from "@/lib/bridge";

/** What the bridge reaches: the app, the Host, the card. */
export interface AppBridgeHost {
  /** Delivers one message to the app. */
  send(message: unknown): void;
  /** The app's call to its connector; MCP's result, or a throw. */
  call(method: "tools/call" | "resources/read", params: Record<string, unknown>): Promise<unknown>;
  /** The app's content is `height` CSS pixels tall. */
  resize(height: number): void;
  /** Opens a web or mail link the person agrees to; whether they did. */
  openLink(url: string): Promise<boolean>;
  /** Puts the app's message in the composer, for the person to send; whether it could. */
  draft(text: string): boolean;
  /** The app's CSP refused `origin`, for the person to allow. */
  blocked(origin: string): void;
  /** The app asks for display mode `requested`; the mode it is in after. */
  displayMode(requested: string): DisplayMode;
}

/** Where an app shows: in its card, or over the window. */
export type DisplayMode = "inline" | "fullscreen";

/** What the app was shown for. */
export interface AppShown {
  input: unknown;
  result: unknown;
}

const PROTOCOL_VERSION = "2026-01-26";

/** How long a closing app may take to answer `ui/resource-teardown`. */
export const TEARDOWN_WAIT_MS = 2000;

type Id = string | number;
type Params = Record<string, unknown>;

const isObject = (v: unknown): v is Params => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is Id => typeof v === "string" || typeof v === "number";

/** Why the Host refused, in words the app can show. */
function refusal(e: unknown): string {
  if (isObject(e) && e.code === "session_not_live") return "Start this chat's agent to use this app.";
  return e instanceof Error ? e.message : "The call failed.";
}

/** A call's params as MCP requires them, or null. */
function checked(method: string, params: unknown): Params | null {
  if (!isObject(params)) return null;
  if (method === "tools/call") {
    const ok = typeof params.name === "string" && (params.arguments === undefined || isObject(params.arguments));
    return ok ? { name: params.name, arguments: params.arguments ?? {} } : null;
  }
  return typeof params.uri === "string" ? { uri: params.uri } : null;
}

/** A `ui/message`'s text: the person's words, one text block or several. */
function messageText(params: unknown): string | null {
  if (!isObject(params) || params.role !== "user") return null;
  const blocks = Array.isArray(params.content) ? params.content : [params.content];
  const texts = blocks.map((b) => (isObject(b) && b.type === "text" && typeof b.text === "string" ? b.text : null));
  if (texts.some((t) => t === null)) return null;
  const text = texts.join("\n\n");
  return text.trim() ? text : null;
}

/** One open app's bridge. */
export interface AppBridge {
  /** Takes each message the app posts. */
  receive(message: unknown): void;
  /** Asks the app to finish before it closes; settles on its answer or after `TEARDOWN_WAIT_MS`. */
  teardown(reason: string): Promise<void>;
  /** Tells a ready app it now shows in `mode`. */
  displayModeChanged(mode: DisplayMode): void;
}

/**
 * The bridge for one open app. Nothing reaches the app before it answers
 * `ui/initialize` with `initialized`.
 */
export function appBridge(shown: AppShown, host: AppBridgeHost, context: { theme: "light" | "dark" }): AppBridge {
  let ready = false;
  // Zwiim's own requests to the app, waiting on its answers, by id.
  let nextId = 0;
  const waiting = new Map<string, () => void>();
  const answer = (id: Id, result: unknown) => host.send({ jsonrpc: "2.0", id, result });
  const fail = (id: Id, code: number, message: string) => host.send({ jsonrpc: "2.0", id, error: { code, message } });

  const request = (id: Id, method: string, params: unknown) => {
    switch (method) {
      case "ui/initialize":
        return answer(id, {
          protocolVersion: PROTOCOL_VERSION,
          hostInfo: { name: "Zwiim", version: "1" },
          hostCapabilities: { serverTools: {}, serverResources: {}, openLinks: {} },
          hostContext: {
            theme: context.theme,
            displayMode: "inline",
            availableDisplayModes: ["inline", "fullscreen"],
            platform: "desktop",
            locale: navigator.language,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
        });
      case "ping":
        return answer(id, {});
      case "ui/request-display-mode":
        if (!isObject(params) || typeof params.mode !== "string") return fail(id, -32602, "Invalid params");
        return answer(id, { mode: host.displayMode(params.mode) });
      case "ui/open-link": {
        if (!isObject(params) || typeof params.url !== "string") return fail(id, -32602, "Invalid params");
        if (!isOpenableLink(params.url)) return fail(id, -32000, "Invalid URL");
        host.openLink(params.url).then(
          (opened) => (opened ? answer(id, {}) : fail(id, -32000, "Link opening denied by user")),
          () => fail(id, -32000, "Link opening denied by user"),
        );
        return;
      }
      case "ui/message": {
        const text = messageText(params);
        if (text === null) return fail(id, -32000, "Invalid message format");
        return host.draft(text) ? answer(id, {}) : fail(id, -32000, "Message sending denied");
      }
      case "tools/call":
      case "resources/read": {
        const ok = checked(method, params);
        if (!ok) return fail(id, -32602, "Invalid params");
        host.call(method, ok).then(
          (result) => answer(id, result),
          (e: unknown) => fail(id, -32000, refusal(e)),
        );
        return;
      }
      default:
        return fail(id, -32601, "Method not found");
    }
  };

  const notification = (method: string, params: unknown) => {
    if (method === "ui/notifications/initialized" && !ready) {
      ready = true;
      host.send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: shown.input } });
      host.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: shown.result });
    } else if (method === "ui/notifications/size-changed" && isObject(params)) {
      const { height } = params;
      if (typeof height === "number" && Number.isFinite(height)) host.resize(height);
    } else if (method === "zwiim/blocked" && isObject(params) && typeof params.origin === "string") {
      // From Zwiim's script atop the app's page, not the MCP Apps spec.
      host.blocked(params.origin);
    }
  };

  return {
    receive(message) {
      if (!isObject(message) || message.jsonrpc !== "2.0") return;
      if (typeof message.method !== "string") {
        // An answer to one of Zwiim's requests.
        if (isId(message.id) && ("result" in message || "error" in message)) waiting.get(`${message.id}`)?.();
        return;
      }
      if (isId(message.id)) request(message.id, message.method, message.params);
      else if (message.id === undefined) notification(message.method, message.params);
    },
    displayModeChanged(mode) {
      if (ready) host.send({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: mode } });
    },
    teardown(reason) {
      if (!ready) return Promise.resolve();
      const id = `zwiim-${++nextId}`;
      return new Promise<void>((resolve) => {
        const timer = setTimeout(done, TEARDOWN_WAIT_MS);
        function done() {
          clearTimeout(timer);
          waiting.delete(id);
          resolve();
        }
        waiting.set(id, done);
        host.send({ jsonrpc: "2.0", id, method: "ui/resource-teardown", params: { reason } });
      });
    },
  };
}
