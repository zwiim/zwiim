// Wire types for Zwiim Protocol V1 (`/zwiim/v1`). These mirror the host's
// projections in `runtime/host/src/protocol/{http,events,ws}.rs`; clients
// address everything by `workspace_id`, `session_id` and `terminal_id`.

export const PROTOCOL_PREFIX = "/zwiim/v1";
export const EVENTS_SUBPROTOCOL = "zwiim-events";
export const TOKEN_SUBPROTOCOL_PREFIX = "zwiim-token.";

// ─── errors ──────────────────────────────────────────────────────────────

export type HostErrorCode =
  | "unauthenticated"
  | "invalid_request"
  | "invalid_input"
  | "not_found"
  | "turn_in_progress"
  | "session_not_live"
  | "agent_not_installed"
  | "option_unavailable"
  | "host_owned"
  | "unknown_operation"
  | "method_not_allowed"
  | "already_exists"
  | "permission_denied"
  | "not_a_git_repository"
  | "workspace_busy"
  | "workspace_dirty"
  | "large_folder"
  | "repository_init_failed"
  | "workspace_removed"
  | "identity_unavailable"
  /** `repository.settings.*`: the Host's keychain, which keeps environment variables, would not open. */
  | "keychain_unavailable"
  | "cloud_unavailable"
  | "host_restarting"
  | "update_unavailable"
  | "not_mergeable"
  | "pr_changed"
  /** `git.pr_auto_merge`: the repository has "Allow auto-merge" off on GitHub. */
  | "auto_merge_disabled"
  /** `workspace.continue`: the pull request is not merged on GitHub. */
  | "pr_not_merged"
  /** `workspace.continue`: the branch moved past the merged head, so Continue would strand commits. */
  | "head_not_merged"
  | "gh_unavailable"
  | "gh_unauthenticated"
  /** GitHub could not be reached from the Host (not this client's connection). */
  | "github_unreachable"
  /** `workspace.resolve_conflicts`: the branch has no conflicts with its base (checked after a fetch). */
  | "no_conflicts"
  /** `session.start` / `session.send` / `terminal.spawn` / `workspace.run_script` in a root: sessions run in a worktree. */
  | "root_workspace"
  /** Plan approval, retry, continue, revert and fork on a free session, which has no workspace. */
  | "free_session"
  /** `workspace.run_script`: the repository has no such script. Details `{ script }`. */
  | "script_not_set"
  /** `workspace.add` with `publish`: GitHub did not take the repository. Details `{ created_on_github }`. */
  | "publish_failed"
  /** `attachments.upload`: the file is larger than 10 MB. */
  | "attachment_too_large"
  /** `session.start` / `session.send`: an `attachment` block names a file that is gone. */
  | "attachment_not_found"
  /** `attachments.upload`: nothing is left of the file name once cleaned. */
  | "invalid_name"
  /** `files.download`: the file is larger than 10 MB. */
  | "file_too_large"
  | "file_too_large_for_remote"
  /** `session.revert`: the turn has no saved state that is certainly its own. */
  | "checkpoint_unavailable"
  /** `review.*`: the file is not as it was when it was read, or the decision to put back is not the last. */
  | "review_moved"
  /** `session.fork`: this turn can't be forked now; re-read the session's history. */
  | "fork_unavailable"
  /** `session.send`: a forked session's transcript file is gone; sending again goes on without it. */
  | "transcript_missing"
  /** `session.set_agent`: only a fork waiting for its first message can change agent. */
  | "agent_fixed"
  /** `session.retry` / `session.retry_in_new_chat`: the session has no saved can't-reach turn to retry. */
  | "nothing_to_retry"
  /** `agent.error` code: the agent could not reach its provider's server. */
  | "agent_unreachable"
  /** `host.instructions.set`: an instruction text is larger than 8 KiB. */
  | "too_large"
  /** `browser.tab.*`: no such tab. */
  | "tab_not_found"
  /** `browser.tab.open` / `browser.tab.navigate`: only http, https and about:blank open. */
  | "unsupported_url"
  /** `browser.view.open` / a stream's `viewport` input: 100 to 8192 pixels each way, scale 0.5 to 4. */
  | "invalid_viewport"
  /** `browser.view.close` / the stream socket: no such stream (they expire 30 s unopened). */
  | "stream_not_found"
  /** The stream socket: the stream already has its viewer. */
  | "stream_attached"
  /** `browser.ui.answer`: the request was already answered, or dismissed unanswered after 60 s. */
  | "request_not_found"
  /** `browser.ui.answer`: the answer is not of the request's kind. */
  | "invalid_answer"
  /** `browser.sites.set`: an entry is not a site pattern or an address. */
  | "invalid_site"
  /** `browser.tab.open`: the session holds its most tabs (`browser.session_tabs`), or the browser 30. */
  | "too_many_tabs"
  /** `browser.tab.open`: the browser is at its memory budget; the message says who holds the most. */
  | "browser_memory_full"
  /** `browser.tab.print`: the page's PDF would be over 200 MB. */
  | "page_too_large"
  /** `browser.login.save`: the session holds no cookies or storage for the sites named. */
  | "nothing_to_save"
  /** `browser.login.*`: the Host keeps no browser logins, or cannot open the saved one. */
  | "login_unavailable"
  /**
   * `playbook.*` / `run.*` / `site.*` (automation-engine spec 11.2.2). All
   * gated by the `playbooks.enabled` Labs setting.
   */
  /** `run.start`: the playbook already has an active run. Details `{ run_id }`. */
  | "run_active"
  /** A rule set an always-ask kind (pay, change_account, delete) to auto. */
  | "action_kind_requires_ask"
  /** A token budget was set for an agent that reports no token usage. */
  | "budget_unsupported_for_agent"
  /** An approval was already answered. Details `{ state }`. */
  | "approval_not_pending"
  /** `site.resume`: the site is not paused. */
  | "site_not_paused"
  /** `run.resume`: the run is not paused. */
  | "run_not_paused"
  /** `run.pause`: the run is not running. */
  | "run_not_running"
  /** A playbook failed validation. Details `[{ line, field, problem, fix }]`. */
  | "playbook_invalid"
  /** `run.start` from the phone or a schedule: 1a-i starts from the Mac only. */
  | "run_start_requires_mac"
  /** `run.start` / `run.try`: a playbook site has no risk step yet. Details `{ sites }`. */
  | "site_risk_not_accepted"
  | "no_open_question"
  /** `run.resolve`: the item is not waiting on the person. */
  | "item_not_waiting"
  /** `playbook.file.remove`: a step still uses the input (revision 45). */
  | "input_in_use"
  /** `playbook.file.set`: the file is over 50 MB. */
  | "file_too_large"
  /** `playbook.file.set`: the path is not a file on the Host's computer. */
  | "file_not_found"
  /** `connector.create` / `connector.validate`: the server could not be reached or listed (revision 46). */
  | "connection_failed"
  /** `connector.validate`: the connector is revoking or revoked. */
  | "connector_unavailable"
  /** `connector.sign_in.start`: the sign-in server doesn't support PKCE with S256 (revision 60). */
  | "oauth_no_s256"
  /** A sign-in's browser answer didn't match it (revision 60). */
  | "oauth_state"
  /** The sign-in server's name didn't match where it was found (revision 60). */
  | "oauth_issuer"
  /** The person, or the server, refused the sign-in (revision 60). */
  | "oauth_denied"
  /** The browser didn't finish in 10 minutes (revision 60). */
  | "oauth_timeout"
  /** `connector.sign_in.start`: the server registers no client; send `client` (revision 60). */
  | "oauth_client_needed"
  /** The sign-in server wouldn't give tokens (revision 60). */
  | "oauth_token"
  /** The service's sign-in server couldn't be found or reached (revision 60). */
  | "oauth_discovery"
  /** `connector.validate`: the connector's definition changed since it was connected; connect it again. */
  | "definition_changed"
  /** A local connector's operation on a Host that can't sandbox (revision 62, no capability `connector.stdio`). */
  | "stdio_requires_sandbox"
  /** A local connector's first connection: Node or uv isn't there, or is too old (`connector.runtime.install`; revision 62). */
  | "runtime_missing"
  /** A local connector's first connection: a folder it asks for isn't approved (`connector.folders.set`; revision 62). */
  | "folders_needed"
  /** A local connector's first connection: a key it takes isn't saved (revision 62). */
  | "credential_missing"
  /** A local connector's first connection: its package couldn't be installed; try again (revision 62). */
  | "install_failed"
  /** `connector.package.resolve` / `connector.create`: a PyPI package with no wheel can't be added (revision 62). */
  | "package_unsupported"
  /** `connector.package.resolve` / `connector.create`: the package registry can't be reached (revision 62). */
  | "package_unavailable"
  /** `session.respond` `connector_approval`: the answer names another call (revision 49). */
  | "approval_mismatch"
  /** `session.respond` `connector_approval`: already answered; `details.decided_by` is `host` or `device`. */
  | "already_resolved"
  /** `session.respond` `connector_approval`: no one answered in time. */
  | "approval_expired"
  /**
   * `connector.tool.set_enabled`: the tool doesn't fit in what the limit leaves
   * (`details {needs, left, tool_budget}`); `connector.tool_budget.set`: below
   * what is on (`details {used}`). Revision 50.
   */
  | "over_budget"
  /** Enabling a schedule before a completed show-me run (1a-ii). */
  | "schedule_needs_show_me_run"
  /** Any `playbook.*` / `run.*` / `site.*` while Playbooks are off in Settings > Labs. */
  | "playbooks_disabled"
  | "internal";

export interface WireError {
  code: HostErrorCode | (string & {});
  message: string;
  /** Structured facts, only on codes that document them. */
  details?: Record<string, unknown>;
}

/** `workspace_busy` details: what still runs in the worktree. */
export interface WorkspaceBusyDetails {
  live_sessions: number;
  terminals: number;
  /** The sessions whose agents run there (an agent not bound to one yet is only counted). */
  session_ids: string[];
  /**
   * Set when the repository, not an agent, is busy: the operation it is in the
   * middle of (`merge`, `rebase`, `cherry_pick`, `revert`, `conflict`, `index_lock`).
   */
  operation?: string;
}

/** `host_restarting` details: the Host is draining to stop or restart. */
export interface HostRestartingDetails {
  /** When to try again; the connection itself reconnects on its own. */
  retry_after_ms: number;
}

/** `not_mergeable` details: why GitHub would not merge it now, in words for the user. */
export interface NotMergeableDetails {
  reason: string;
}

/** `workspace_dirty` details: uncommitted entries a forced removal discards. */
export interface WorkspaceDirtyDetails {
  changes: number;
}

/** `large_folder` details: what the folder's first commit would hold. `at_least`: counting stopped at a limit. */
export interface LargeFolderDetails {
  files: number;
  bytes: number;
  at_least: boolean;
}

/** `option_unavailable` details: the option and value the agent does not offer. */
export interface OptionUnavailableDetails {
  option: "model" | "effort" | "mode" | (string & {});
  value: string;
}

/** `host_owned` details: the account that already owns the host. */
export interface HostOwnedDetails {
  owner_email: string | null;
}

// ─── device ──────────────────────────────────────────────────────────────

/**
 * A one-time key-pairing invitation: the v2 QR payload. It carries no network
 * address; the device pins `host_static_pubkey`.
 */
export interface KeyPairingInvitation {
  /** 3 (revision 67) adds `cloud`. */
  v: 2 | 3;
  host_id: string;
  host_static_pubkey: string;
  code: string;
  expires_at: string;
  /** The origin of the Cloud the host is enrolled with, if it is. */
  cloud?: string;
}

/** Revision 67: a device waiting for the owner's Allow. */
export interface PairRequest {
  request_id: string;
  device_id: string;
  device_name: string;
  /** Four digits the device shows too; null for a pairing without a handshake. */
  match_code: string | null;
  requested_at: string;
  /** Another device also presented this request's code: warn before allowing. */
  reused: boolean;
}

/** A device the host trusts, or has revoked. */
export interface DeviceInfo {
  device_id: string;
  device_name: string;
  status: "trusted" | "revoked";
  /** X25519 static public key; `null` for a device paired with a bearer credential. */
  device_pubkey: string | null;
  paired_at: string;
  revoked_at: string | null;
  last_seen_at: string | null;
  /** What it may do with the Host browser: `view` its sessions' tabs, or `control` them. */
  browser_access: BrowserAccess;
}

/** A paired device's browser rights (browser design 7.6); a newly paired one has `view`. */
export type BrowserAccess = "none" | "view" | "control";

// ─── cloud ───────────────────────────────────────────────────────────────

/** The host's link to Zwiim Cloud. Public facts only; never a credential. */
export interface CloudStatus {
  enrolled: boolean;
  cloud_url: string | null;
  /** The account the host is enrolled into. */
  user_id: string | null;
  enrolled_at: string | null;
  connection: "not_enrolled" | "connecting" | "online" | "offline";
  connected_since: string | null;
  last_error: string | null;
}

// ─── keep awake ──────────────────────────────────────────────────────────

/** When the host keeps its Mac awake so phones can still reach it. */
export type KeepAwakeMode = "off" | "while_working" | "always";

/**
 * Whether the host's Mac stays awake, and why not when it won't. Defaults
 * to always, on AC power only; lets go on battery below 10%.
 */
export interface KeepAwakeStatus {
  /** False where the host cannot keep the computer awake (not a Mac). */
  supported: boolean;
  mode: KeepAwakeMode;
  /** Also keep awake on battery (still stops below 10%). */
  on_battery: boolean;
  lid_closed: { support: "no_lid" | "unavailable" | "needs_setup" | "available"; enabled: boolean };
  /** The Mac is being kept awake right now. */
  active: boolean;
  /** Why the Mac will sleep although the mode asks to keep it awake. */
  blocked_by: "on_battery" | "low_battery" | "thermal" | null;
  warnings: ("lid_close_will_sleep" | "on_battery_will_drain")[];
  power: { source: "ac" | "battery" | "unknown"; battery_percent: number | null };
}

// ─── browser ─────────────────────────────────────────────────────────────

/**
 * Whose a browser tab is: a session's (its agent may use it), the person's,
 * or a run's lane, one (site, account) login that only the Mac sees and only
 * runs open.
 */
export type BrowserTabOwner =
  | { kind: "session"; session_id: string }
  | { kind: "personal" }
  | { kind: "lane"; site: string; account: string };

/** A Host browser tab. */
export interface BrowserTab {
  tab_id: string;
  owner: BrowserTabOwner;
  url: string;
  title: string;
  /** Order among its owner's tabs. */
  position: number;
  loading: boolean;
  /** Not loaded in the engine; it loads again from `url` when next used. */
  discarded: boolean;
  /** Its page crashed; reloading brings it back. */
  crashed: boolean;
  /** It loads again when files in its session's worktree change; absent from older Hosts. */
  reload_on_save?: boolean;
  /** The device it is previewed as; absent for a desktop page. */
  preview?: BrowserPreviewId;
}

/** A device a tab can be previewed as (`browser.tab.preview`). */
export type BrowserPreviewId = "iphone" | "android" | "ipad";

/** The devices, with the screen the Host gives each, in CSS pixels. */
export const BROWSER_PREVIEWS: readonly { id: BrowserPreviewId; name: string; width: number; height: number }[] = [
  { id: "iphone", name: "iPhone", width: 393, height: 852 },
  { id: "android", name: "Android phone", width: 412, height: 915 },
  { id: "ipad", name: "iPad", width: 820, height: 1180 },
];

/** Why the browser engine could not run. */
export type BrowserEngineFailure =
  | "download_offline"
  | "checksum_mismatch"
  | "disk_full"
  | "unsupported_platform"
  | "crash_loop"
  | "setup_failed"
  | (string & {});

/** The Host's browser engine. It starts with the first tab, downloading itself first if needed. */
export type BrowserEngine =
  | { state: "stopped" }
  | { state: "starting" }
  | { state: "running"; version: string }
  | { state: "failed"; code: BrowserEngineFailure; message: string };

/** A browser view's page size in CSS pixels, and its device pixel ratio (default 1). */
export interface BrowserViewport {
  width: number;
  height: number;
  scale?: number;
}

/** Alt 1, Ctrl 2, Meta 4, Shift 8, as CDP counts them. */
export type BrowserModifiers = number;

/**
 * Input a viewer sends as JSON text on its stream socket. Coordinates are CSS
 * pixels of the page: map the pointer through the frame header first.
 */
export type BrowserInput =
  | {
      type: "mouse";
      action: "move" | "down" | "up" | "wheel";
      x: number;
      y: number;
      button?: "none" | "left" | "middle" | "right" | "back" | "forward";
      /** Buttons held, as `MouseEvent.buttons`. */
      buttons?: number;
      click_count?: number;
      modifiers?: BrowserModifiers;
      delta_x?: number;
      delta_y?: number;
    }
  | {
      type: "key";
      action: "down" | "up";
      /** `KeyboardEvent.key` and `.code`. */
      key: string;
      code: string;
      /** What the key types, for a key that types something. */
      text?: string;
      modifiers?: BrowserModifiers;
      /** `KeyboardEvent.keyCode`; Enter, Backspace and the arrows need it. */
      key_code?: number;
    }
  | { type: "text"; text: string }
  | ({ type: "viewport" } & BrowserViewport);

/** A JavaScript dialog's kind; `beforeunload` asks whether to leave the page. */
export type BrowserDialogType = "alert" | "confirm" | "prompt" | "beforeunload";

/**
 * Something a tab waits on a person for, which the stream does not show:
 * each client draws it, and the first answer wins.
 */
export type BrowserUiRequest = {
  request_id: string;
  tab_id: string;
  owner: BrowserTabOwner;
} & (
  | {
      kind: "dialog";
      dialog: BrowserDialogType;
      message: string;
      /** A `prompt`'s default answer. */
      default_text?: string;
      /** The page that asked. */
      url: string;
    }
  | {
      /** A site, or a proxy when `proxy`, asks for a username and password. Cancelled after 5 minutes unanswered. */
      kind: "auth";
      /** `scheme://host:port` of who asks. */
      origin: string;
      /** `basic`, `digest`, `ntlm` or `negotiate`. */
      scheme: string;
      realm: string;
      proxy: boolean;
      /** The page being loaded. */
      url: string;
    }
  | {
      /** A page's `<input type=file>` asks for files. Cancelled after 5 minutes unanswered. */
      kind: "file_chooser";
      /** More than one file may be picked. */
      multiple: boolean;
      /** The page that asked. */
      url: string;
    }
  | ({
      /** A `<select>` opened: one option to pick. Ends with its document, or after 5 minutes. */
      kind: "select";
      options: BrowserSelectOption[];
    } & BrowserPageBox)
  | ({
      /** A date or time input's picker button. Ends with its document, or after 5 minutes. */
      kind: "date";
      input_type: "date" | "time" | "datetime-local" | "month" | "week";
      /** The input's value, in its own format; empty when unset. */
      value: string;
      min?: string;
      max?: string;
    } & BrowserPageBox)
  | {
      /**
       * An agent's tab loads a site nobody allowed for the session, and
       * `browser.agent_ask_sites` is on. The page waits; refused after 5 minutes.
       */
      kind: "site";
      /** `host:port`. */
      site: string;
      /** The address being loaded. */
      url: string;
      /** This machine or the local network. */
      local: boolean;
    }
);

/** An element's box in the page's CSS pixels. */
export type BrowserPageBox = { x: number; y: number; width: number; height: number };

/** One option of a `<select>`. */
export type BrowserSelectOption = {
  index: number;
  label: string;
  disabled: boolean;
  selected: boolean;
  /** The `<optgroup>` it is in. */
  group?: string;
};

/**
 * A right-click the page left to the browser, at `x`, `y` in its CSS pixels:
 * the client draws its own menu there. Addresses are http(s) only.
 */
export type BrowserMenu = {
  tab_id: string;
  x: number;
  y: number;
  link_url?: string;
  image_url?: string;
  /** The selected text, up to 2000 characters. */
  selection?: string;
  /** On a field the person can type into. */
  editable: boolean;
};

/**
 * The answer to a {@link BrowserUiRequest}, of its kind. A dialog: OK (or
 * Leave) when `accept`; `text` answers a `prompt`. A sign-in: the
 * credentials when `accept`, Cancel otherwise. They reach the Host's engine
 * only; nothing stores them. A file chooser: up to 100 files in workspace
 * `workspace_id`, relative to its root (a session's tab: its session's
 * workspace only), when `accept`; the input stays as it was otherwise. A
 * select: the option at `index`. A date: `value` in the input's own format,
 * empty to clear it.
 */
export type BrowserUiAnswer =
  | { kind: "dialog"; accept: boolean; text?: string }
  | { kind: "auth"; accept: boolean; username?: string; password?: string }
  | { kind: "file_chooser"; accept: boolean; workspace_id?: string; paths?: string[] }
  | { kind: "select"; accept: boolean; index?: number }
  | { kind: "date"; accept: boolean; value?: string }
  /** Allow the site for the session, or every session with `always`; refuse it for the session otherwise. */
  | { kind: "site"; allow: boolean; always?: boolean };

/**
 * What an agent is about to do on a tab: the point its pointer goes to and,
 * when known, the element's box, in the page's CSS pixels.
 */
export type BrowserAgentAction = {
  tab_id: string;
  kind: "click" | "hover" | "type" | "press" | "select";
  x: number;
  y: number;
  box?: { x: number; y: number; width: number; height: number };
};

/**
 * An element a person picked on a page (`browser.tab.pick`): `text` is a
 * markdown block marked as page content, for the agent; `label` names the
 * element (`button#go`); `url` leaves out secret-looking query values.
 */
export type BrowserPick = { label: string; text: string; url: string };

/** What a recorded step did (revision 45). */
export type RecordedStepAction = "click" | "fill" | "choose" | "file" | "protected" | "navigate";

/** One thing the person did while the tab recorded. A protected field's value is never kept. */
export interface RecordedStep {
  action: RecordedStepAction;
  role: string;
  name: string;
  value?: string;
  url: string;
  /** A file step's files, on the Host's computer. */
  paths?: string[];
}

/** The kinds of outward action a playbook sends (spec 8.1.1). */
export type PlaybookActionKind =
  | "submit_application"
  | "submit_form"
  | "publish_post"
  | "send_message"
  | "comment"
  | "follow"
  | "delete"
  | "pay"
  | "change_account";

/** Where a drafted playbook's items come from. */
export type PlaybookDraftSource = { type: "search"; url: string } | { type: "list"; urls: string[] };

/** What a drafted step does with a value. */
export type PlaybookDraftValue =
  | { kind: "none" }
  /** The person's info: input `input`. */
  | { kind: "my_info"; input: string; value: string }
  /** The same text every time, kept in the step. */
  | { kind: "fixed"; text: string }
  /** A file input; `path` is the file to copy in (chosen while recording, or in review). */
  | { kind: "file"; input: string; path: string | null }
  /** A protected field: the agent asks the person each time. */
  | { kind: "needs_you" };

export interface PlaybookDraftStep {
  action: RecordedStepAction;
  /** The control's name, as the person sees it. */
  target: string;
  role: string;
  url: string;
  value: PlaybookDraftValue;
}

/** A playbook drafted from a recording, for the person to review (revision 45). */
export interface PlaybookDraft {
  name: string;
  goal: string;
  source: PlaybookDraftSource;
  sites: string[];
  steps: PlaybookDraftStep[];
  /** The step that sends, by index; required to save. */
  send_step: number | null;
  send_kind: PlaybookActionKind;
  /** Text the page shows once the send worked; without it the agent judges. */
  check_text: string | null;
}

/** A tab's recording (`browser.record.stop`). */
export interface Recording {
  tab_id: string;
  start_url: string;
  steps: RecordedStep[];
}

/** `browser.subscribe` frames. Events carry a tab's whole state. */
export type BrowserFrame =
  | {
      type: "browser.snapshot";
      tabs: BrowserTab[];
      engine: BrowserEngine;
      ui_requests?: BrowserUiRequest[];
      /** The sign-in window is open (revision 68). */
      signin?: boolean;
      /** The site the open sign-in window signs in to. */
      signin_site?: string | null;
      /** The browser the open sign-in window is (`Brave`, `Chrome for Testing`). */
      signin_browser?: string | null;
      /** The open sign-in window finishes by itself (a site whose login cookie Zwiim knows). */
      signin_auto?: boolean;
    }
  /** The sign-in window opened or closed (revision 68); `error` says why its sign-in could not be brought in. */
  /** `site`: while open, the one signed in to; on closing, the one now signed in, if it was. */
  | {
      type: "browser.signin.state";
      open: boolean;
      site?: string | null;
      browser?: string | null;
      /** While open: it finishes by itself. */
      auto?: boolean;
      /** On closing: what came of it ("Signed in to x.com.", "Imported 12 cookies from app.example."). */
      note?: string | null;
      error?: string;
    }
  | { type: "browser.tab.state"; tab: BrowserTab }
  | { type: "browser.tab.removed"; tab_id: string; owner: BrowserTabOwner }
  | { type: "browser.engine.state"; engine: BrowserEngine }
  | { type: "browser.ui.request"; request: BrowserUiRequest }
  /** Answered, dismissed unanswered after 60 s, or its tab went. */
  | { type: "browser.ui.done"; request_id: string; tab_id: string }
  /** Sent just before the agent acts. */
  | { type: "browser.agent.action"; action: BrowserAgentAction }
  /** The agent's browser tools are using this tab: reading, capturing, loading or acting on it (revision 35). */
  | { type: "browser.agent.working"; tab_id: string }
  | { type: "browser.ui.menu"; menu: BrowserMenu }
  /** A recording tab kept a step: how many it has, and the latest one's action and name (never a typed value). */
  | {
      type: "browser.tab.recorded";
      tab_id: string;
      owner: BrowserTabOwner;
      count: number;
      last: { action: RecordedStepAction; name: string };
    }
  /** A pick ended: the element, or `null` when it was called off, the page went, or nobody picked. */
  | { type: "browser.tab.picked"; tab_id: string; owner: BrowserTabOwner; pick: BrowserPick | null }
  /** `browser.subscribe` was refused (`permission_denied` on a paired device). */
  | { type: "browser.error"; error: WireError };

// ─── lan ─────────────────────────────────────────────────────────────────

/**
 * The host's direct LAN access. Off until the operator turns it on; while
 * on, the host advertises its id, port and public key on the local network
 * and accepts the device tunnel on `port`.
 */
export interface LanStatus {
  enabled: boolean;
  listening: boolean;
  port: number | null;
  advertised: boolean;
  last_error: string | null;
}

/**
 * Where a paired device on the host's network can dial it directly
 * (`host.lan_endpoint`): the LAN port and the machine's addresses. Only a
 * hint: the device tunnel's handshake still proves the host holds its
 * pinned key.
 */
export interface HostLanEndpoint {
  addresses: string[];
  port: number;
}

// ─── host ────────────────────────────────────────────────────────────────

/** The account a host belongs to. Never a token. */
export interface HostOwner {
  user_id: string;
  email: string | null;
}

export interface HostHello {
  host_id: string;
  /** `zwiim/<major>`. */
  protocol: string;
  /** The Host's product version. Display only: compatibility uses `revision`. */
  version: string;
  /** Null until an account claims the host. */
  owner: HostOwner | null;
  /** Protocol revision the Host speaks. Absent on Hosts older than the handshake. */
  revision?: number;
  /** Oldest client revision the Host serves. */
  min_client_revision?: number;
  /** Optional features the Host offers. Unknown names are ignored. */
  capabilities?: string[];
  /** The Host's own verdict for the client that introduced itself; null if it did not. */
  compat?: "compatible" | "update_required" | null;
}

/** The `client` a `host.hello` body carries (see `helloClient`). */
export interface HostHelloParams {
  client?: {
    app: string;
    version: string;
    build?: string;
    platform?: string;
    revision: number;
    capabilities: readonly string[];
  };
}

// ─── workspace / files / git ─────────────────────────────────────────────

export type WorkspaceKind = "root" | "worktree" | (string & {});

export interface WorkspaceInfo {
  workspace_id: string;
  name: string;
  alias: string | null;
  kind: WorkspaceKind;
  parent_workspace_id: string | null;
  /**
   * A Git repository now (`.git` in the workspace's own folder). A plain
   * folder is still a full workspace (files, terminals, sessions); only a
   * repository has branches, changes and worktrees. False once removed.
   */
  is_git_repo: boolean;
  /** Checked-out branch, read live; null when detached, not a repository, or removed. */
  branch: string | null;
  /** Worktrees only: the root branch and commit it was created from. */
  base_branch: string | null;
  base_commit: string | null;
  /** A removed worktree, kept listed while it still holds sessions or its checkout. */
  removed: boolean;
  /**
   * A removed worktree that was hidden: its checkout stays on the host and it
   * is listed even without sessions. Absent before revision 72.
   */
  checkout_kept?: boolean;
  /**
   * Roots only: "~" or "~/Projects/zwiim" when inside the host user's home;
   * null for worktrees and roots outside home. Presentation only.
   */
  display_path: string | null;
}

/** A folder in `workspace.browse`. */
export interface BrowseEntry {
  /** One path segment; never "." / ".." / dot-prefixed. */
  name: string;
  /** `<folder>/.git` exists. */
  is_git_repo: boolean;
  /** A live workspace already points here. */
  is_workspace: boolean;
  /** The host can list it. */
  is_readable: boolean;
}

/** The folders inside a folder under the host user's home. */
export interface BrowseListing {
  /** The folder's name segments under home; [] is home. */
  path: string[];
  /** "~" or "~/Projects": presentation only. */
  display_path: string;
  /** Child folders, sorted case-insensitively. */
  entries: BrowseEntry[];
  /** More than 1,000 folders; the first 1,000 are listed. */
  truncated: boolean;
}

/** A folder's Git state before adding it: no repository, a repository with no `origin`, or one with an `origin`. */
export type GitState = "none" | "no_origin" | "origin";

/** One GitHub account the Host's signed-in user can publish to. */
export interface GithubOwner {
  login: string;
  kind: "user" | "org";
}

/** Whether the Host can reach GitHub to publish, and as whom. */
export type GithubStatus =
  | { available: true; login: string; owners: GithubOwner[] }
  | { available: false; reason: "gh_unavailable" | "gh_unauthenticated" | "github_unreachable" };

/** `workspace.inspect`: what a folder is before adding it. */
export interface WorkspaceInspection {
  git: GitState;
  branch: string | null;
  suggested_name: string;
  first_commit: { files: number; bytes: number; at_least: boolean; large: boolean } | null;
  github: GithubStatus | null;
}

/** A private GitHub repository to create from a folder on `workspace.add`. */
export interface PublishTarget {
  owner: string;
  name: string;
}

/** One repository the Host's GitHub account can see (`github.repos`). */
export interface GithubRepo {
  owner: string;
  name: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  description: string | null;
  pushed_at: string | null;
  size_kb: number;
  default_branch: string | null;
  /** The root workspace already opened on this repository, if any. */
  workspace_id: string | null;
}

export interface GithubRepoPage {
  repos: GithubRepo[];
  next_page: number | null;
}

export type CloneState = "queued" | "cloning" | "adding" | "done" | "failed" | "cancelled";
export type ClonePhase = "receiving" | "resolving" | "checkout";

/**
 * A GitHub clone on the Host. States only move forward but may be skipped
 * (the feed coalesces); `done` arrives after its workspaces.
 */
export interface CloneJob {
  clone_id: string;
  owner: string;
  name: string;
  state: CloneState;
  phase: ClonePhase | null;
  percent: number | null;
  workspace_id: string | null;
  worktree_id: string | null;
  error: { code: string; message: string } | null;
}

/** A new clone job, or the root already opened on the repository. */
export type CloneStart = { clone_id: string } | { workspace_id: string };

export interface WorktreeRemoved {
  workspace_id: string;
  parent_workspace_id: string;
  /** Sessions that stay (read-only) on the removed worktree. */
  kept_sessions: number;
  /** The branch the worktree had (revision 17); null when it had none. */
  branch?: string | null;
  /** The branch was deleted with it (`git.delete_branch_on_remove`). */
  branch_deleted?: boolean;
  /** Why deleting was asked for but the branch was kept: unpushed commits, the base branch. */
  branch_kept_reason?: string | null;
  /** How the repository's archive script ended, when one ran (revision 19). */
  archive_script?: ScriptRun;
  /** The worktree was hidden, its checkout kept on the host (revision 72). */
  checkout_kept?: boolean;
}

/** A named group of repositories. One level: a group never holds a group. */
export interface WorkspaceGroup {
  group_id: string;
  name: string;
}

/** A repository and its live worktrees, in order. */
export interface LayoutWorkspace {
  workspace_id: string;
  worktrees: string[];
}

export type LayoutEntry =
  | (WorkspaceGroup & { kind: "group"; workspaces: LayoutWorkspace[] })
  | (LayoutWorkspace & { kind: "workspace" });

/**
 * How the Host arranges its workspaces. `workspace.list` stays flat; all order
 * comes from here. Removed worktrees are never in it.
 */
export interface WorkspaceLayout {
  entries: LayoutEntry[];
}

/** What `workspace.layout_set` takes: a `LayoutEntry` without the group's name. */
export type LayoutEntryInput =
  | { kind: "group"; group_id: string; workspaces: LayoutWorkspace[] }
  | (LayoutWorkspace & { kind: "workspace" });

export interface WorkspaceRemoved {
  workspace_id: string;
  /** The worktrees archived with it, as `workspace.remove_worktree` does. */
  archived_worktrees: string[];
  /** The hidden worktrees deleted for good with it (revision 74). */
  deleted_worktrees?: string[];
}

/** How a repository script the Host ran ended. */
export interface ScriptRun {
  /** Null when it was stopped, killed or never started. */
  exit_code: number | null;
  /** Stopped after its time limit (5 minutes for an archive script). */
  timed_out: boolean;
  /** The end of what it printed, or why it could not start. */
  output: string;
}

export interface WorkspaceDetail extends WorkspaceInfo {
  git_branch: string | null;
  default_agent: AgentType | null;
}

/** `ignored`: named by `.gitignore` (or `.ignore`); listed only with `include_ignored`. */
export type FileTreeNode =
  | { kind: "file"; name: string; path: string; ignored?: boolean }
  | { kind: "dir"; name: string; path: string; children: FileTreeNode[]; symlink?: boolean; ignored?: boolean };

/** `files.find`: files whose name or path holds the query, best first. */
export interface FoundFiles {
  files: { name: string; path: string }[];
  /** More may match than were returned. */
  truncated: boolean;
}

/** One matching line. `start`/`end` mark the match in `text` (JavaScript string offsets). */
export interface SearchMatch {
  path: string;
  /** 1-based. */
  line: number;
  /** The line, or the part of a long one around the match. */
  text: string;
  start: number;
  end: number;
}

/** `files.search`: matching lines, file by file. */
export interface SearchResults {
  matches: SearchMatch[];
  /** More may match: a cap or the time limit ended the search. */
  truncated: boolean;
}

/** Which files `files.find` and `files.search` look at, and how many they return. */
export interface FileQueryScope {
  /** A folder to look in; the whole workspace when absent. */
  path?: string;
  include_ignored?: boolean;
  include_hidden?: boolean;
  /** 200 unless asked; 1,000 at most. */
  limit?: number;
  /** A newer call with the same id stops this one on the Host. */
  query_id?: string;
}

export interface FileContent {
  path: string;
  content: string;
  etag: string;
  mtime_ms: number | null;
  readonly: boolean;
  line_ending: string;
}

/** `files.write`: the saved file's new `etag`, for the next save. */
export interface FileSaveResult {
  path: string;
  etag: string;
  mtime_ms: number | null;
  readonly: boolean;
  line_ending: string;
}

/** `files.download`: a workspace file's bytes. */
export interface FileDownload {
  name: string;
  mime_type: string;
  /** The whole file's size, also for a range. */
  size: number;
  /** Where a ranged read started; absent for a whole-file read. */
  offset?: number;
  /** Standard base64. */
  data: string;
}

/** `attachments.upload`: the stored file; send `attachment_id` in a prompt block. */
export interface UploadedAttachment {
  attachment_id: string;
  /** The cleaned file name the Host stored. */
  name: string;
  size: number;
  mime_type: string;
  /** Given for an upload to a draft: pass it to `session.start`, or to the next upload to the draft. */
  draft_id?: string;
}

export interface GitStatusEntry {
  status: string;
  file: string;
}

export interface GitLogFileChange {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface GitLogEntry {
  hash: string;
  full_hash: string;
  author: string;
  date: string;
  message: string;
  files: GitLogFileChange[];
  pushed: boolean | null;
  /** Full hashes of the parents, first parent first; empty for a root commit (Hosts with `git.log_graph`). */
  parents?: string[];
  /** Names pointing at the commit (Hosts with `git.log_graph`). */
  refs?: GitLogRef[];
}

/** `head`: the checked-out branch, or `HEAD` itself when detached. */
export type GitLogRefKind = "head" | "local" | "remote" | "tag";

export interface GitLogRef {
  /** `main`, `origin/main`, `v1.0`; `HEAD` for a detached head. */
  name: string;
  kind: GitLogRefKind;
}

/** Branches a new worktree can start from, and the one to suggest (the remote's default branch, else the checked-out one). */
export interface WorktreeBases {
  local: string[];
  remote: string[];
  default: string | null;
  /**
   * When each listed branch's last commit was made (RFC 3339), for listing
   * by recency; a branch git can't date is missing. Revision 57+.
   */
  committed_at?: Record<string, string>;
}

/**
 * How bringing a new worktree's base up to date went: `fetched` from the
 * remote, `failed` (the worktree started from the local copy; `message` says
 * why in plain words) or `skipped` (a local base, or no remote). Revision 57+.
 */
export type BaseFetch =
  | { status: "fetched"; branch: string }
  | { status: "failed"; branch: string; message: string }
  | { status: "skipped" };

/** `workspace.create_worktree`'s reply: the new worktree, and its base's fetch (revision 57+). */
export type WorktreeCreated = WorkspaceInfo & { fetch?: BaseFetch };

/** An open pull request a new worktree can start from (`git.prs`, revision 57+). */
export interface OpenPullRequest {
  number: number;
  title: string;
  /** The branch it merges from. */
  head: string;
  author: string | null;
  draft: boolean;
  /** Its branch lives in a fork; a worktree can't start from it. */
  fork: boolean;
  updated_at: string;
}

export interface GitLogResult {
  entries: GitLogEntry[];
  has_upstream: boolean;
}

/** `renamed` only comes back when the request asked for `renames`. */
export type DiffChange = "added" | "modified" | "deleted" | "renamed";

export interface DiffFile {
  path: string;
  /** A renamed file's path before the move. */
  old_path?: string;
  change: DiffChange;
  /** Null for binary and oversized files. */
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  too_large: boolean;
  untracked: boolean;
}

export interface WorkspaceDiff {
  /** What the diff is against; null for a repository without commits. */
  base_commit: string | null;
  files: DiffFile[];
  /** More files changed than the host lists. */
  truncated: boolean;
  /** Only with `file`: its patch, or null when binary/oversized. */
  patch?: string | null;
  /** With `scope: "last_commit"` or `"commit"`: the commit shown. */
  commit?: { sha: string; subject: string };
  /** With `file` and `whole_file`: the patch holds every line of the file. */
  whole_file?: boolean;
  /** With `file` and `images`, for an image: each side base64, null where missing or too large. */
  images?: { before: string | null; after: string | null };
}

/**
 * One change in a file to review: whole lines, no context. Each side is its first line, from 1, and how many; with none,
 * the line it comes after.
 */
export interface ReviewChange {
  old: [start: number, count: number];
  new: [start: number, count: number];
}

/** More of the text an agent is writing into `path`. */
export interface WritingDelta {
  tool_call_id: string;
  /** Relative to the workspace. */
  path: string;
  /** The edit begins: without having seen this, the rest says nothing. */
  start: boolean;
  /** With `start`: what the text replaces; null for a whole file. */
  old_text: string | null;
  append: string;
}

/** A file an agent changed and the person has not decided on. */
export interface ReviewFile extends DiffFile {
  /** How many changes it has; 0 when only the whole file can be decided on. */
  changes: number;
  /** The person's own lines are in among the agent's. */
  yours: boolean;
}

/** What an agent says of a change it made: its word, not a check. */
export interface ReviewReason {
  /** The agent's id. */
  agent: string;
  what: string;
  why: string | null;
  /** The way it did not take, and why not. */
  instead_of: string | null;
  /** What it is unsure of, or left undone. */
  look_at: string | null;
  /** The change was edited after it was said. */
  edited: boolean;
}

/** One file to review, as last kept against as it is now. */
export interface ReviewDetail {
  /** Every line of the file; null when there are none to show, it is too large, or nothing is left to review. */
  patch: string | null;
  changes: ReviewChange[];
  /** What is said of each of `changes`, null where nothing is; empty while `review.explain_changes` is off (Hosts with `workspace.review_reasons`). */
  reasons?: (ReviewReason | null)[];
  /** Its two sides, null where the file is not there: what a decision names in `seen`. */
  kept_id: string | null;
  now_id: string | null;
  yours: boolean;
}

/** What `review.keep` and `review.undo` decide on: everything, a `file`, or one `change` of it as `review.file` gave it. */
export interface ReviewTarget {
  file?: string;
  change?: ReviewChange;
  /** The sides the person saw; `review_moved` when they are not the ones there. A `change` needs it. */
  seen?: Pick<ReviewDetail, "kept_id" | "now_id">;
  /** With no `file`: the `review.list` the person saw; `review_moved` when there is another by now. */
  list_id?: string;
}

/** An extension for the Editor that a person can add, and how it stands on the Host (`extensions`). */
export interface EditorExtension {
  extension_id: string;
  name: string;
  description: string;
  /** What it does in Zwiim; a client leaves out a kind it does not know. */
  kind: "snippets" | "formatter";
  state: "available" | "on" | "off";
  /** Being downloaded, to be added or for a newer version; `state` is as it was until then. */
  busy: boolean;
  /** The version on the Host; before it is added, the one it would get. */
  version: string;
  /** The version adding it again brings; null when that is the one there. */
  update: string | null;
  /** The download, in bytes. */
  size: number;
  license: string;
  /** Its page at the store it comes from. */
  page: string;
  /** What a formatter takes, by VS Code's ids; and those it can format some lines of. */
  languages: string[];
  line_languages: string[];
  /** Why it can't run on the Host's computer; null when it can. */
  unsupported: string | null;
}

/** What a formatter made of a file (`extensions.format`). */
export type FormatResult = {
  extension_id: string;
  name: string;
} & (
  | { outcome: "formatted"; /** The whole file; the same when there was nothing to do. */ text: string; by: FormattedBy }
  | { outcome: "ignored"; by: FormattedBy }
  | { outcome: "failed"; why: string; /** The file's line it is about, from 1. */ line: number | null; by: FormattedBy | null }
);

export interface FormattedBy {
  version: string | null;
  /** The version installed in the worktree did it. */
  own: boolean;
  /** The project names a version of its own, which is not installed. */
  wanted: boolean;
}

/** A ready-made piece of code, in VS Code's snippet syntax. */
export interface Snippet {
  /** What is typed to get it. */
  prefixes: string[];
  body: string;
  description: string;
  /** VS Code's language ids; null for every language. */
  languages: string[] | null;
}

/** The snippets of one extension. */
export interface SnippetPack {
  extension_id: string;
  name: string;
  snippets: Snippet[];
}

/**
 * What `git.diff` compares: `base`, everything since the workspace's base
 * (the default); `uncommitted`, the working tree against HEAD;
 * `last_commit`, HEAD against its parent; `commit`, the commit named by
 * `commit` against its first parent (Hosts with `git.log_graph`).
 */
export type DiffScope = "base" | "uncommitted" | "last_commit" | "commit";

/** `git.diff`'s options (Hosts with `git.diff_scopes`). */
export interface DiffRequest {
  scope?: DiffScope;
  /** A moved file is one `renamed` file with its `old_path`. */
  renames?: boolean;
  ignore_whitespace?: boolean;
  /** With a file: its patch holds every line. */
  whole_file?: boolean;
  /** With an image file: its bytes before and after. */
  images?: boolean;
  /** With `scope: "commit"`: a hash `git.log` listed. */
  commit?: string;
}

// ─── terminal ────────────────────────────────────────────────────────────

export interface TerminalInfo {
  terminal_id: string;
  title: string;
  /** The workspace the terminal runs in; null outside every workspace. */
  workspace_id: string | null;
}

export interface TerminalSnapshot {
  terminal_id: string;
  alive: boolean;
  data: string;
  /** Seq of the last chunk in `data`; 0 when unknown. */
  seq: number;
}

export type TerminalEvent =
  | { terminal_id: string; seq: number; type: "terminal.output"; payload: { data: string } }
  | {
      terminal_id: string;
      seq: number;
      type: "terminal.exit";
      /**
       * `exit_code`: what the process exited with; null when a signal ended
       * it (a kill) or it is unknown. Absent from Hosts before revision 56.
       */
      payload: { exit_code?: number | null };
    };

// ─── session ─────────────────────────────────────────────────────────────

export type AgentType = string;

// ─── agents and session options ──────────────────────────────────────────

/** One value of an agent-defined option (a model, an effort level). */
export interface OptionValue {
  value: string;
  label: string;
  description: string | null;
}

/** An agent-defined choice: what is in effect and what may be chosen. */
export interface ChoiceOption {
  current: string;
  values: OptionValue[];
}

/**
 * The `kind` tags agents put on their modes (ACP `_meta.kind`), passed through
 * by the Host as-is. Other values may appear; untagged modes have none. Use
 * them only to style a warning, never to rename or group the agent's modes.
 */
export const MODE_KIND = {
  standard: "standard",
  plan: "plan",
  autoReview: "auto_review",
  fullAccess: "full_access",
} as const;

/** One of the agent's own modes. `kind` is the agent's `_meta.kind`, passed through; null when untagged. */
export interface ModeValue {
  value: string;
  label: string;
  description: string | null;
  kind: string | null;
}

/** The agent's own modes: the one in effect and every one it offers. */
export interface ModesOption {
  current: string;
  values: ModeValue[];
  /**
   * The mode that asks before acting, by id: where "Ask first again" and
   * leaving plan go (Codex's Workspace access, not its read-only sandbox).
   * Null when the agent has none.
   */
  ask_first: string | null;
}

/** What a session can choose; an option the agent does not offer is null. */
export interface SessionOptions {
  model: ChoiceOption | null;
  effort: ChoiceOption | null;
  /**
   * The agent's own speed choice for the current model, under its names
   * (codex-acp's Standard / Fast / Ultrafast); null when the model offers none,
   * absent before revision 71. Claude's fast mode is `fast`, not this.
   */
  speed?: ChoiceOption | null;
  /**
   * The agent's own modes, by native id; null when it offers none, absent
   * before revision 71. Capability `session.native_modes`.
   */
  modes?: ModesOption | null;
  /** Whether Codex's plan switch is on; null without one, absent before revision 71. */
  plan?: boolean | null;
  /**
   * Whether the agent's fast mode is on; null where the model offers none,
   * absent on older Hosts. Capability `session.fast`.
   */
  fast?: boolean | null;
  /**
   * Whether `session.revert` can rewind this session's chat as well as its
   * files. Present on `session.options` replies; absent on older Hosts and on
   * live option changes (keep the last value seen).
   */
  can_rewind_chat?: boolean;
}

/** A requested change; absent fields are left alone. */
export interface OptionsRequest {
  model?: string;
  effort?: string;
  /** One of the agent's own speeds, by value. From revision 71. */
  speed?: string;
  /** One of the agent's own modes, by native id. Capability `session.native_modes`. */
  mode_id?: string;
  /** Codex's plan switch. Capability `session.native_modes`. */
  plan?: boolean;
  /** Capability `session.fast`. A new session starts with it off unless `true`. */
  fast?: boolean;
}

/** A slash command the agent offers. Run it by sending `/name args` as text. */
export interface SessionCommand {
  /** Without the leading `/`. */
  name: string;
  description: string;
  /** What to type after the name, when the command takes input. */
  hint: string | null;
}

export type AgentUnavailableReason =
  | "not_installed"
  | "unsupported_platform"
  | "disabled"
  /** Host-managed adapters (Claude Code, Codex) only. */
  | "installing"
  | "needs_network"
  | "setup_failed";

/** `supported`: Claude Code and Codex. `experimental`: every other agent, as-is. */
export type AgentSupport = "supported" | "experimental";

export type AdapterSetup =
  | { state: "idle" }
  | { state: "installing" }
  | { state: "needs_network"; message: string }
  | { state: "failed"; message: string };

/** A host-managed adapter: installed from the host build's lock, never from PATH. */
export interface AdapterStatus {
  /** The version that launches, if any. */
  version: string | null;
  /** The version this host build pins. */
  locked_version: string | null;
  installed: boolean;
  /** Answered the health probe; null until probed since the host started. */
  healthy: boolean | null;
  /** Vendor credentials were found (the agent itself is the final judge). */
  authenticated: boolean;
  /** Installed, healthy and authenticated. */
  usable: boolean;
  setup: AdapterSetup;
  /** `dev_path` only on a development host. */
  source: "managed" | "dev_path" | null;
}

export interface AgentSummary {
  agent: AgentType;
  name: string;
  /** Whether a session can be started with this agent on this host. */
  available: boolean;
  reason: AgentUnavailableReason | (string & {}) | null;
  support: AgentSupport | (string & {});
  /** Null for agents the host does not manage. */
  adapter: AdapterStatus | null;
  /** What a new session can choose; null before the agent's first session here. */
  options: SessionOptions | null;
  /**
   * Effort belongs to the model: the effort a new session can choose on each
   * model that has run here, by model value; null where that model offers
   * none. See `effortFor`.
   */
  effort_by_model: Record<string, ChoiceOption | null>;
  /**
   * Fast mode belongs to the model too: whether each model that has run here
   * offers it, by model value. See `fastFor`. Capability `session.fast`.
   */
  fast_by_model?: Record<string, boolean>;
  /**
   * The speeds a new session can choose on each model that has run here;
   * null for a model that offers none. Absent before revision 71.
   */
  speed_by_model?: Record<string, ChoiceOption | null>;
  /** The slash commands it offered in its last session here; null before its first. */
  commands: SessionCommand[] | null;
  /** It is the agent new sessions start with (`defaults.agent`). Capability `settings`. */
  default?: boolean;
  /**
   * The Host's defaults this agent offers, already current in `options` and
   * `effort_by_model`; null where none applies. Capability `settings`.
   */
  defaults?: AgentDefaults;
  /** Added on this Host rather than shipped with Zwiim. Capability `agent.custom`. */
  custom?: boolean;
  /** Where an added agent came from; null for the others. Capability `agent.custom`. */
  source?: "registry" | "manual" | null;
  /** What an added agent runs; null for the others, and for a paired device. Capability `agent.custom`. */
  definition?: CustomAgentDefinition | null;
}

/** What an added agent runs (`agent.list`). */
export interface CustomAgentDefinition {
  description: string;
  /** The program, as launched: a name on the Host's PATH or a full path. */
  command: string;
  args: string[];
  /** Its environment variables' names; the values stay in the Host's keychain. */
  env: string[];
  /** Zwiim's tools (zwiim-mcp) are given to it. */
  supports_mcp: boolean;
}

/** One ACP registry agent the Agents library can add (`agent.registry`). */
export interface RegistryAgent {
  registry_id: string;
  name: string;
  description: string;
  version: string | null;
  /** Who makes it. */
  authors: string[];
  website: string | null;
  repository: string | null;
  license: string | null;
  /** Already one of the Host's agents. */
  added: boolean;
  /** It publishes something the Host's Mac can run. */
  runs_here: boolean;
}

export interface RegistryList {
  agents: RegistryAgent[];
  fetched_at: string;
  /** Set when the Host couldn't fetch it and this is the last list it kept: why, in words. */
  stale: string | null;
}

/**
 * `agent.save_custom`: a new agent running `command` (with `args`), or a
 * change to an added one (`id`). `env` names every variable the agent keeps,
 * each with its new value or null to keep the stored one; one left out is
 * removed. Values go to the Host's keychain and never come back.
 */
export interface SaveCustomAgent {
  id?: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string | null>;
  supports_mcp?: boolean;
}

/** A folder an agent on the Host's Mac worked in lately (`host.recent_projects`). */
export interface RecentProject {
  path: string;
  name: string;
  last_used_at: string;
  /** The agents whose history has it. */
  agents: AgentType[];
}

/** What a new session of an agent starts with unless the client picks otherwise. */
export interface AgentDefaults {
  model: string | null;
  effort: string | null;
  /** One of the agent's own modes, by native id. From revision 71. */
  mode_id?: string | null;
}

/**
 * The Host's settings, shared by every device. Keys: `defaults.agent`,
 * `defaults.claude_code.model` / `.effort`,
 * `defaults.codex.model` / `.effort`, from revision 71 (capability
 * `session.native_modes`) `defaults.claude_code.mode` / `defaults.codex.mode`
 * (one of the agent's own modes, by native id), and from revision 17 (capability
 * `settings.git`) `git.branch_prefix` (`github` | `custom`),
 * `git.branch_prefix_custom` and `git.delete_branch_on_remove` (a boolean),
 * and from revision 18 (capability `settings.prompts`) the user's own
 * instructions to agents for pull requests and branch names:
 * `prompts.pull_request` and `prompts.branch_name`, each up to
 * `MAX_PROMPT_BYTES` (their other instructions are `host.instructions`), and
 * from revision 20 (capability `settings.advanced`)
 * `terminal.scrollback`, the bytes of output each terminal keeps (within
 * `SCROLLBACK_RANGE`; unset keeps `DEFAULT_SCROLLBACK_BYTES`), and
 * `git.push_sets_upstream`, whether a plain `git push` in a worktree sets the
 * branch's upstream (unset is on), and from revision 33 (capability
 * `browser`) `browser.agent_passwords`, whether agents may type into
 * password fields on any site rather than only on loopback dev servers
 * (unset is off), and `browser.agent_ask_sites`, whether a site an agent's
 * tab loads for the first time in a session waits for a person (unset is
 * off), and `browser.open_dev_servers`, whether a dev server a session starts
 * opens in that session's tab (unset is on), and `browser.session_tabs`, the
 * most tabs one session holds, those its pages open included (within
 * `SESSION_TABS_RANGE`; unset keeps `DEFAULT_SESSION_TABS`), and
 * `browser.timeline_mb` and `browser.timeline_days`, how much of each
 * session's browser recording the Host keeps (within `TIMELINE_MB_RANGE`
 * and `TIMELINE_DAYS_RANGE`; unset keeps the defaults), and from revision 36
 * `browser.search_engine`, where the address bar sends a search (one of
 * `SEARCH_ENGINES`; unset is Google), and from revision 65 (capability
 * `settings.delegation`) `delegation.enabled`, whether an agent may hand a
 * task to another agent on this computer (unset is off, and reads `false`),
 * and from revision 72 `git.archive_deletes_checkout`, whether archiving a
 * worktree deletes its folder (unset is on; off, archive hides it and keeps
 * the checkout on disk), and from revision 76 (capability
 * `workspace.review_reasons`) `review.explain_changes`, whether agents say
 * what each of their changes does and why (unset is off: it costs tokens on
 * every turn that changes files).
 * Null when unset.
 */
export type HostSettingKey =
  | "defaults.agent"
  | "defaults.claude_code.model"
  | "defaults.claude_code.effort"
  | "defaults.codex.model"
  | "defaults.codex.effort"
  | "defaults.claude_code.mode"
  | "defaults.codex.mode"
  | "git.branch_prefix"
  | "git.branch_prefix_custom"
  | "git.delete_branch_on_remove"
  | "git.archive_deletes_checkout"
  | "prompts.pull_request"
  | "prompts.branch_name"
  | "terminal.scrollback"
  | "git.push_sets_upstream"
  | "browser.agent_passwords"
  | "browser.agent_ask_sites"
  | "browser.open_dev_servers"
  | "browser.session_tabs"
  | "browser.timeline_mb"
  | "browser.timeline_days"
  | "browser.search_engine"
  | "delegation.enabled"
  | "review.explain_changes";

/** Longest `prompts.*` setting the Host accepts, in UTF-8 bytes. */
export const MAX_PROMPT_BYTES = 8000;

/** What `terminal.scrollback` can be, in bytes. */
export const SCROLLBACK_RANGE = { min: 64 * 1024, max: 16 * 1024 * 1024 } as const;

/** What a terminal keeps while `terminal.scrollback` is unset, in bytes. */
export const DEFAULT_SCROLLBACK_BYTES = 1024 * 1024;

/** What `browser.session_tabs` can be. */
export const SESSION_TABS_RANGE = { min: 1, max: 30 } as const;

/** Tabs a session holds while `browser.session_tabs` is unset. */
export const DEFAULT_SESSION_TABS = 20;

/** What `browser.timeline_mb` and `browser.timeline_days` can be, and their defaults. */
export const TIMELINE_MB_RANGE = { min: 1, max: 1000 } as const;
export const DEFAULT_TIMELINE_MB = 50;
export const TIMELINE_DAYS_RANGE = { min: 1, max: 90 } as const;
export const DEFAULT_TIMELINE_DAYS = 7;

/** What `browser.search_engine` can be, unset being `google` (revision 36). */
export const SEARCH_ENGINES = ["google", "duckduckgo", "brave"] as const;
export type SearchEngine = (typeof SEARCH_ENGINES)[number];

/** `host.folders`: where the Host keeps its data, worktrees and clones (revision 20). */
export interface HostFolders {
  data: string;
  worktrees: string;
  repositories: string;
}

export interface HostSettings {
  values: Partial<Record<HostSettingKey | (string & {}), string | number | boolean | null>>;
}

/**
 * One repository's own settings, from revision 19 (capability
 * `repository.settings`), shared by its worktrees; null when unset.
 *
 * 1. `scripts.setup`, run in a `Setup` terminal of each new worktree,
 *    `scripts.run`, run on asking (`workspace.run_script`) in a `Run` terminal,
 *    and `scripts.archive`, run before a worktree is removed: shell scripts up
 *    to `MAX_SCRIPT_BYTES`. They, and the worktree's agents and terminals,
 *    get `ZWIIM_PORT`, the first of ten ports of the worktree's own.
 * 2. `files.copy`: `.gitignore`-style patterns picking the Git-ignored files of
 *    the repository folder copied into each new worktree;
 *    `DEFAULT_FILES_TO_COPY` when unset, nothing when empty.
 * 3. `env`: variables every agent, terminal and script of the repository's
 *    worktrees gets. Names match `[A-Za-z_][A-Za-z0-9_]*` and don't start with
 *    `ZWIIM_`; values are one line. The Host keeps them in the OS keychain;
 *    updating fails with `keychain_unavailable` when it can't be used.
 * 4. `preview.urls`: where to open a worktree's servers (`workspace.previews`),
 *    up to `MAX_PREVIEW_URLS` `http(s)` URLs, each with an optional name. In a
 *    URL `$ZWIIM_PORT`, `${ZWIIM_PORT}` and `$((ZWIIM_PORT + n))` (n 0–9) become
 *    the worktree's ports; nothing else is expanded. When unset, the servers
 *    the worktree's terminals printed are opened.
 * 5. `browser.profile` (revision 68): `"shared"` (unset) puts the chats of the
 *    repository's worktrees in the Host browser's one shared profile, with the
 *    person's own tabs and every other shared workspace; `"own"` gives them a
 *    profile of their own, kept in the workspace's sealed login.
 */
export type RepositorySettingKey =
  | "scripts.setup"
  | "scripts.run"
  | "scripts.archive"
  | "files.copy"
  | "env"
  | "preview.urls"
  | "browser.profile";

/** A repository script run in a terminal of its own, titled `Setup` / `Run`. */
export type RepositoryScript = "setup" | "run";

/** The title of the terminal a repository script runs in, by which clients know it. */
export const SCRIPT_TERMINAL_TITLES: Readonly<Record<RepositoryScript, string>> = { setup: "Setup", run: "Run" };

/** Longest repository script the Host accepts, in UTF-8 bytes. */
export const MAX_SCRIPT_BYTES = 16000;

/** The files a new worktree gets while `files.copy` is unset. */
export const DEFAULT_FILES_TO_COPY: readonly string[] = [".env*"];

/** Most `files.copy` patterns, and longest one in UTF-8 bytes. */
export const MAX_FILES_TO_COPY = 100;
export const MAX_FILE_PATTERN_BYTES = 256;

/** Longest `env` name, and most UTF-8 bytes of all names and values. */
export const MAX_ENV_NAME_BYTES = 128;
export const MAX_ENV_BYTES = 32000;

/** Most `preview.urls`, longest URL and longest name, in UTF-8 bytes. */
export const MAX_PREVIEW_URLS = 10;
export const MAX_PREVIEW_URL_BYTES = 2048;
export const MAX_PREVIEW_NAME_BYTES = 64;

/** A place to open a worktree's server: as set, or detected (no name). */
export interface Preview {
  name?: string | null;
  url: string;
}

/** Which browser profile a repository's chats use (`browser.profile`). */
export type BrowserProfileSetting = "shared" | "own";

export type RepositorySettingValue = string | string[] | Record<string, string> | Preview[] | null;

export interface RepositorySettings {
  values: {
    "scripts.setup"?: string | null;
    "scripts.run"?: string | null;
    "scripts.archive"?: string | null;
    "files.copy"?: string[] | null;
    env?: Record<string, string> | null;
    "preview.urls"?: Preview[] | null;
    "browser.profile"?: BrowserProfileSetting | null;
  } & Partial<Record<string, RepositorySettingValue>>;
}

/** Persisted session status. */
export type SessionStatus = "in_progress" | "pending_review" | "completed" | "cancelled";

/** Live agent status (snapshot `status`). */
export type AgentStatus = "connecting" | "connected" | "prompting" | "disconnected" | "error";

export interface SessionSummary {
  session_id: string;
  workspace_id: string | null;
  title: string | null;
  agent: AgentType | null;
  status: SessionStatus;
  live: boolean;
  created_at: string;
  updated_at: string;
  /**
   * Prompts queued behind the running turn, first to go out first; absent
   * when none are. Capability `session.follow_ups`.
   */
  follow_ups?: QueuedFollowUp[];
  /**
   * What its live agent wants from the person: `needs_you` while a question,
   * approval or plan waits on them; `failed` once its last turn failed, until
   * the next prompt. Absent otherwise. Revision 57+.
   */
  attention?: SessionAttention;
  /**
   * Where a free session was moved to (`session.fork` with target `worktree`):
   * the newest session forked from it into a worktree. Absent while it has
   * not moved. Capability `session.free`.
   */
  moved_to?: MovedTo;
}

/** The session a free session was moved into. */
export interface MovedTo {
  session_id: string;
  workspace_id: string;
  title: string | null;
}

export type SessionAttention = "needs_you" | "failed";

/** A prompt waiting for the session's running turn to end. */
export interface QueuedFollowUp {
  follow_up_id: string;
  /** What the user typed; the part an edit replaces. */
  text: string;
  /** How many images and files go with it. */
  attachments: number;
}

/**
 * `sent`: it went out as the next turn. `queued`: it waits in the queue.
 * `steered`: it went into the agent's running turn.
 */
export type FollowUpOutcome = "sent" | "queued" | "steered";

export type PromptBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mime_type: string }
  /** A file uploaded with `attachments.upload` into the session's workspace. */
  | { type: "attachment"; attachment_id: string };

/**
 * A file attached to a user message. `path` is workspace-relative (open it with
 * `files.read` / `files.download`); `size` is absent when the file is gone.
 */
export interface AttachmentBlock {
  type: "attachment";
  attachment_id: string;
  name: string;
  mime_type: string;
  size?: number;
  path: string;
}

export type UserBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mime_type: string }
  | AttachmentBlock;

/**
 * A tool call's progress, in the SDK's one spelling. The host may send ACP's
 * `in_progress` as `inprogress`; the SDK decodes both to `in_progress`.
 */
export type ToolCallStatus = "pending" | "in_progress" | "completed" | "failed" | (string & {});

/** An image an agent produced, as a file in the session's workspace. */
export interface AgentImage {
  name: string;
  mime_type: string;
  /** Workspace-relative; open or read it like any workspace file. */
  path: string;
}

export interface ToolCall {
  tool_call_id: string;
  title: string | null;
  kind?: string | null;
  status: ToolCallStatus | null;
  content: unknown;
  /**
   * The call's arguments as JSON text (at most 2,000 characters), only for
   * Zwiim's own tools other than Git; absent for every other tool.
   */
  input?: string;
  images?: AgentImage[];
  /**
   * The sub-agent tool call that made this call; absent on the main thread
   * (Host capability `agent.subagents`).
   */
  parent_id?: string;
  /**
   * Set when this call launches a sub-agent, with what is known of it so far
   * (`model`, `duration_ms`, `tokens` and `tool_uses` usually arrive with
   * the result). Read it
   * through `liveSubagentCards`.
   */
  subagent?: SubagentInfo;
}

/** A sub-agent as the tool call that launched it describes it. */
export interface SubagentInfo {
  /** The short task title the agent gave it. */
  description?: string;
  /** The model it ran on, by its plain id or the alias it was asked for. */
  model?: string;
  /** What it was asked to do. */
  prompt?: string;
  duration_ms?: number;
  /** Tokens it spent, once its result says (revision 7). */
  tokens?: number;
  /** Tool calls it made, once its result says (revision 7). */
  tool_uses?: number;
  /**
   * When it started, RFC 3339 UTC (revision 10): when the Host first saw the
   * launch, or on reload its transcript's first entry. Absent when unknown.
   */
  started_at?: string;
}

export interface PermissionOption {
  option_id: string;
  name: string;
  kind: string;
}

/** A proposed file change; paths are workspace-relative. */
export interface ToolDiff {
  path: string | null;
  old_text: string | null;
  new_text: string | null;
}

/** What a permission request would do. */
export interface PermissionTool {
  tool_call_id: string | null;
  kind: string | null;
  text: string | null;
  diffs: ToolDiff[];
  command: string | null;
}

export interface QuestionOption {
  label: string;
  description: string;
}

export interface QuestionSpec {
  question_id: string;
  header: string;
  question: string;
  multi_select: boolean;
  options: QuestionOption[];
}

export type AgentRequest =
  | {
      kind: "permission";
      request_id: string;
      title: string | null;
      tool: PermissionTool | null;
      /** A plan the agent asks to proceed with; its options are the agent's own. */
      plan_markdown: string | null;
      options: PermissionOption[];
    }
  | { kind: "question"; request_id: string; questions: QuestionSpec[] }
  | { kind: "plan_approval"; request_id: string; plan_markdown: string }
  | ConnectorApprovalRequest;

/**
 * Revision 49: a call through a connector waits for the user. Answer with
 * `session.respond` kind `connector_approval`, carrying `binding_hash` back.
 * One card per session at a time; the next shows when this one comes down.
 */
export interface ConnectorApprovalRequest {
  kind: "connector_approval";
  request_id: string;
  binding_hash: string;
  connector: { label: string; slug: string };
  tool: { name: string; title: string | null };
  /** What the tool says of itself; it never decides anything. */
  risk: "read" | "write" | "destructive" | "unknown";
  /** The arguments, redacted and short. */
  preview: string;
  expires_at: string;
  /** `always` and `always_deny` change a grant: only on the Host itself. */
  answers: ConnectorApprovalDecision[];
}

/**
 * `once` and `deny` for this call; `session` for this tool until the session
 * ends; `always` and `always_deny` save a rule for the tool.
 */
export type ConnectorApprovalDecision = "once" | "session" | "always" | "deny" | "always_deny";

export type RequestKind = AgentRequest["kind"];

export type RequestAnswer =
  | { kind: "permission"; answer: { option_id: string } }
  | {
      kind: "question";
      answer: { answers: { question_id: string; labels: string[] }[]; declined?: boolean };
    }
  | {
      kind: "plan_approval";
      /** `hand_off` (Host capability `session.plan_hand_off`) continues the plan in a new session. */
      answer: { decision: "approve" | "request_changes" | "abandon" | "hand_off"; feedback?: string };
    }
  | { kind: "connector_approval"; answer: { decision: ConnectorApprovalDecision; binding_hash: string } };

export type LiveBlock =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | { type: "tool_call"; tool_call_id: string }
  | ({ type: "agent_image" } & AgentImage);

export interface LiveMessage {
  message_id: string | null;
  role: string;
  content: LiveBlock[];
  /**
   * Snapshots only: each sub-agent's own blocks, by the tool call that
   * launched it, in order of first appearance. Never part of `content`.
   * The session reducer moves them to `LiveTurn.subagents`.
   */
  subagents?: { parent_id: string; blocks: LiveBlock[] }[];
}

export interface PendingUserMessage {
  message_id: string;
  blocks: UserBlock[];
}

export interface SessionErrorInfo {
  message: string;
  code: string | number | null;
}

/**
 * The session's context window as the agent last reported it. A field the
 * agent did not report is null — never estimated.
 */
export interface Usage {
  /** Tokens in the context window. */
  used: number | null;
  /** The context window's size, in tokens. */
  size: number | null;
}

/** Token counts the agent reported for the last finished turn. */
export interface TurnUsage {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  /** Null: not reported by the agent. */
  thought_tokens: number | null;
  cached_read_tokens: number | null;
  cached_write_tokens: number | null;
}

/** One step of the agent's plan. */
export type StepStatus = "pending" | "in_progress" | "completed";

export interface ProgressStep {
  title: string;
  status: StepStatus;
}

/** The steps an agent is working through (`agent.progress`, revision 26). */
export interface Progress {
  steps: ProgressStep[];
  completed: number;
  total: number;
}

/** The newest plan a session saved, as `session.history` sends it (revision 26). */
export interface SavedPlan extends Progress {
  plan_id: string;
  agent: AgentType;
  /** How the plan's turn ended; `running` while it still runs. */
  state: "running" | "completed" | "interrupted" | "cancelled";
  /** A new session can finish it (`session.continue_plan`). */
  resumable: boolean;
}

/** The plan a session was started to finish, and where it came from (revision 26). */
export interface PlanContinues {
  session_id: string;
  plan_id: string;
  /** Absent from links saved before the Host recorded it. */
  agent?: AgentType | null;
  completed?: number;
  total?: number;
  title?: string | null;
}

export interface SessionSnapshot {
  status: AgentStatus;
  live_message: LiveMessage | null;
  tool_calls: ToolCall[];
  pending_request: AgentRequest | null;
  pending_user_message: PendingUserMessage | null;
  last_error: SessionErrorInfo | null;
  /** The agent is reconnecting after losing its server. Absent from Hosts before revision 14 (read as false). */
  reconnecting?: boolean;
  usage: Usage | null;
  /** Null until the agent reports a finished turn's tokens. */
  turn_usage?: TurnUsage | null;
  /** Null until the agent has advertised its options. */
  options: SessionOptions | null;
  /** Empty until the agent has announced its commands. */
  commands: SessionCommand[];
  /** Background work still running. Absent from Hosts before revision 5. */
  background?: SessionBackground;
  /**
   * Changes whenever the session's history does (a finished turn, a chat
   * rewind). Compare with `SessionHistory.history_generation` of the history
   * on screen: equal means that history is current. Absent from Hosts before
   * revision 5.
   */
  history_generation?: number;
  /** The turn's current steps; null when it has none. Absent from Hosts before revision 26. */
  progress?: Progress | null;
  /**
   * Whether the agent launched with the delegation tools, fixed for its
   * connection: agent mentions reach another agent only when true. Null
   * while the agent is still launching; `session.delegation` follows. Absent
   * from Hosts before revision 66.
   */
  delegation?: boolean | null;
}

/** One task the agent launched to run in the background. */
export interface BackgroundTask {
  /** Opaque; stable for the task while it runs. */
  task_id: string;
  /** Human text for the task. */
  label: string;
  /** `running` | `paused`. */
  state: string;
  /** The tool call that launched it, when the agent linked them. */
  tool_call_id?: string;
  /**
   * A background sub-agent's tokens so far, read from its own transcript.
   * Absent until there is a reading, and from Hosts before revision 11
   * (capability `background.tokens`).
   */
  tokens?: number;
}

/** The session's background work. */
export interface SessionBackground {
  /** Tasks launched and not yet finished. */
  outstanding: number;
  /** What is known about each (may be fewer than `outstanding`). */
  tasks: BackgroundTask[];
  /**
   * RFC 3339: since when the agent has had nothing left to do but wait for
   * its background work. Null while a turn runs or nothing is outstanding.
   */
  waiting_since: string | null;
}

/** `session.background`: the background work, plus where history stands. */
export interface SessionBackgroundEvent extends SessionBackground {
  /**
   * The session's history generation when the event was sent. It moves when
   * turns land outside a turn (background work finishing after the turn
   * ended), which no `agent.turn_complete` announces. Absent from older Hosts.
   */
  history_generation?: number;
}

interface EventBase<T extends string, P> {
  session_id: string;
  seq: number;
  type: T;
  payload: P;
}

export type SessionEvent =
  | EventBase<"agent.message_delta", { text: string }>
  | EventBase<"agent.thought_delta", { text: string }>
  /** A sub-agent's own text and thinking, by the tool call that launched it. */
  | EventBase<"agent.subagent_message_delta", { parent_id: string; text: string }>
  | EventBase<"agent.subagent_thought_delta", { parent_id: string; text: string }>
  | EventBase<"agent.message_image", AgentImage>
  | EventBase<"agent.user_message", PendingUserMessage>
  /** A message the agent took into its running turn (revision 22). */
  | EventBase<"agent.steered", PendingUserMessage>
  | EventBase<"agent.tool_call", ToolCall>
  | EventBase<"agent.tool_call_update", Omit<ToolCall, "kind">>
  /** The text of an edit while the agent writes it, where it sends it (revision 75). A preview, in no snapshot. */
  | EventBase<"agent.writing", WritingDelta>
  | EventBase<"agent.request", AgentRequest>
  | EventBase<"agent.request_resolved", { kind: RequestKind; request_id: string }>
  | EventBase<"agent.turn_complete", { stop_reason: string | null }>
  | EventBase<"agent.error", SessionErrorInfo>
  /** The agent's step list changed (revision 26). */
  | EventBase<"agent.progress", Progress>
  | EventBase<"session.status", { status: SessionStatus }>
  /** The agent started or stopped reconnecting after losing its server (revision 14). */
  | EventBase<"session.reconnecting", { reconnecting: boolean }>
  | EventBase<"session.options", { options: SessionOptions }>
  | EventBase<"session.commands", { commands: SessionCommand[] }>
  /** The agent's launch decided whether it has the delegation tools (revision 66). */
  | EventBase<"session.delegation", { delegation: boolean }>
  | EventBase<"session.usage", Usage>
  | EventBase<"session.turn_usage", TurnUsage>
  /** The background work changed (revision 5). */
  | EventBase<"session.background", SessionBackgroundEvent>;

export type HistoryBlock =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | { type: "image"; data: string; mime_type: string }
  | AttachmentBlock
  | ({ type: "agent_image"; revised_prompt?: string } & AgentImage)
  | {
      type: "image_generation";
      revised_prompt: string | null;
      image: { data: string; mime_type: string } | null;
    }
  | {
      type: "tool_call";
      tool_call_id: string | null;
      title: string;
      input_preview: string | null;
      status: ToolCallStatus | null;
      /**
       * Set when this call launched a sub-agent; `blocks` is everything the
       * sub-agent did, when its transcript was found.
       */
      subagent?: SubagentInfo & { blocks?: HistoryBlock[] };
    }
  | {
      type: "tool_result";
      tool_call_id: string | null;
      output_preview: string | null;
      is_error: boolean;
      images?: AgentImage[];
      /**
       * Revision 6: set when the call launched a sub-agent that ran in the
       * background. How the task ended, or `null` while the transcript does
       * not say (still running, or the session stopped first). Then
       * `output_preview` is the sub-agent's report.
       */
      background?: "completed" | "failed" | "stopped" | null;
    };

/**
 * Where a forked session runs: this worktree, a new one holding the files as
 * at the turn, or (`worktree`, a free session's only target) an existing one
 * named by the fork's `workspace_id`, with its files as they are.
 */
export type ForkTarget = "current" | "new_worktree" | "worktree";

/** What a fork to a new worktree made. `files` counts the files in the copy. */
export interface ForkWorktree {
  repository: string;
  name: string;
  branch?: string | null;
  files: number;
}

/** The session a fork came from; `title` is null once it is gone. `worktree` only on a fork that made one. */
export interface ForkedFrom {
  session_id: string;
  title?: string | null;
  worktree?: ForkWorktree | null;
}

export interface HistoryTurn {
  turn_id: string;
  role: string;
  /**
   * User turns only: `session.revert` can put back the files this turn
   * started with. Absent on agent turns and from older Hosts.
   */
  revertible?: boolean;
  /**
   * Set only on the last agent turn of a finished exchange: where
   * `session.fork` can start from here. Absent from Hosts before revision 29.
   */
  fork_targets?: ForkTarget[];
  blocks: HistoryBlock[];
  timestamp: string;
  completed_at: string | null;
  duration_ms: number | null;
  model: string | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens: number;
    cache_read_input_tokens: number;
  } | null;
}

export interface SessionRevertResult {
  files_restored: boolean;
  /**
   * The chat was taken back to before the turn. `false` when `chat` was not
   * asked for, the agent cannot rewind (see `SessionOptions.can_rewind_chat`)
   * or, with `files`, the rewind failed after the files were restored.
   */
  chat_rewound: boolean;
  /** The checked-out commit moved since the turn started; it was left as it is. */
  head_moved: boolean;
}

export interface SessionHistory {
  session_id: string;
  turns: HistoryTurn[];
  /**
   * See `SessionSnapshot.history_generation`; null when no agent is attached.
   * Absent from older Hosts.
   */
  history_generation?: number | null;
  /**
   * The can't-reach error saved on a session with no live agent. Null when
   * there is none. Absent from Hosts before revision 14.
   */
  last_error?: { message: string; code: "agent_unreachable" } | null;
  /** The newest saved plan. Absent from Hosts before revision 26 (capability `agent.progress`). */
  progress?: SavedPlan | null;
  /** The plan this session was started to finish. Absent before revision 26. */
  continues?: PlanContinues | null;
  /** The new session that took this session's plan over. Absent before revision 26. */
  continued_in?: { session_id: string } | null;
  /** The session this one was forked from. Absent before revision 29. */
  forked_from?: ForkedFrom | null;
  /** Where this free session was moved to; null while it has not moved. Capability `session.free`. */
  moved_to?: MovedTo | null;
  /**
   * The transcript the next message carries, until a turn delivers it; a
   * message can be sent with this alone. Absent before revision 30.
   */
  pending_transcript?: AttachmentBlock | null;
  /** The MCP Apps shown in this session, oldest first. Absent before revision 63. */
  connector_ui?: ConnectorUiCard[];
  /** The Agent UI surfaces shown in this session, oldest first. Absent before revision 64. */
  agent_ui?: AgentUiCard[];
}

/** An MCP App shown in a session (revision 63, capability `connector.apps`). */
export interface ConnectorUiCard {
  instance_id: string;
  connector_id: string;
  tool_name: string;
  title: string | null;
  /** The turn it goes after; `null`: before every turn. */
  after_turn: string | null;
  /** When it was shown (RFC 3339). Absent before revision 64. */
  shown_at?: string;
}

/** An Agent UI surface an agent showed in a session (revision 64, capability `agent_ui`). */
export interface AgentUiCard {
  /** The agent's id for it, unique within the session. */
  surface_id: string;
  title: string;
  /** Counts its changes; an `agent_ui` event one past the drawn version applies on top. */
  version: number;
  /** The turn it goes after; `null`: before every turn. */
  after_turn: string | null;
  /** When it was shown (RFC 3339). */
  shown_at: string;
}

/** What `agent_ui.open` returns: an A2UI 1.0 surface as the agent last set it. */
export interface AgentUiOpened {
  surface_id: string;
  title: string;
  version: number;
  /** A2UI components, by the catalog `https://zwiim.dev/a2ui/catalogs/agent-ui/v1`. */
  components: Record<string, unknown>[];
  data_model: unknown;
}

/** An `agent_ui` event: an agent showed, updated or deleted a surface. */
export interface AgentUiEvent {
  session_id: string;
  surface_id: string;
  title: string;
  version: number;
  change: "shown" | "updated" | "deleted";
  /** An update's A2UI messages, to apply on top of the person's values. */
  messages?: Record<string, unknown>[];
}

/** What `connector.ui.open` returns: all an MCP App needs to draw again. */
export interface ConnectorUiOpened {
  instance_id: string;
  session_id: string;
  connector_id: string;
  tool_name: string;
  /** The app's `ui://` resource. */
  resource_uri: string;
  html: string;
  /** The tool input the app was shown. */
  input: Record<string, unknown>;
  /** The tool result as the service sent it (`content`, `structuredContent`, `isError`). */
  result: Record<string, unknown>;
  /**
   * The origins the app may reach: the secure (`https`, `wss`) ones its
   * page declared. It reaches no others.
   */
  csp: ConnectorUiCsp;
}

/** An MCP App's allowed origins, by what it uses them for (MCP Apps `_meta.ui.csp`). */
export interface ConnectorUiCsp {
  connect_domains: string[];
  resource_domains: string[];
  frame_domains: string[];
  base_uri_domains: string[];
}

// ─── pull requests ───────────────────────────────────────────────────────

export type PrLifecycle = "open" | "draft" | "merged" | "closed";
export type CheckState = "passed" | "failed" | "pending" | "skipped";
export type MergeMethod = "merge" | "squash" | "rebase";
/** GitHub's `mergeStateStatus`. */
export type MergeStatus =
  | "clean"
  | "unstable"
  | "has_hooks"
  | "blocked"
  | "behind"
  | "dirty"
  | "draft"
  | "unknown";

export interface PrCheckItem {
  name: string;
  workflow: string | null;
  state: CheckState;
  /** The check's page on GitHub. */
  link: string | null;
}

export interface PrChecksSummary {
  passed: number;
  failed: number;
  pending: number;
  skipped: number;
  items: PrCheckItem[];
}

export interface PrMergeInfo {
  /** GitHub would merge it now. */
  allowed: boolean;
  status: MergeStatus;
  /** Why not, in words for the user; null when allowed or settled. */
  reason: string | null;
  /** The method a merge uses unless told otherwise. */
  method: MergeMethod | null;
  methods: MergeMethod[];
  /** GitHub merges it by itself once its requirements are met; null when off. Revision 22+. */
  auto?: PrAutoMerge | null;
  /** Auto-merge can be turned on: open and waiting only on required checks or review. Revision 22+. */
  auto_available?: boolean;
  /**
   * The user can merge it anyway with their admin rights (`git.pr_merge`
   * `admin`): it waits only on required checks or review, and GitHub says
   * they may bypass every rule on its base. False when unknown. Revision 55+.
   */
  can_bypass?: boolean;
}

/** An auto-merge GitHub has queued for a pull request. */
export interface PrAutoMerge {
  /** How GitHub will merge it. */
  method: MergeMethod | null;
}

/** A workspace branch's pull request as the Host last saw it on GitHub. */
export interface PrState {
  number: number;
  url: string;
  title: string;
  state: PrLifecycle;
  base: string;
  head: string;
  /** The head commit a merge is pinned to. */
  head_sha: string;
  merged_at: string | null;
  checks: PrChecksSummary;
  merge: PrMergeInfo;
}

/** Why the Host cannot see pull requests: `gh_unavailable` | `gh_unauthenticated`. */
export interface PrError {
  code: string;
  message: string;
}

/** A workspace's pull request: `pr` null when its branch has none. */
export interface PrEntry {
  pr: PrState | null;
  error: PrError | null;
}

/**
 * Where a workspace's branch stands against its base (`origin/main`, or a
 * root's upstream). `conflicts`: merging the base in would conflict in
 * `files`. `in_progress`: a merge or rebase stopped on `files`; `operation`
 * is `unmerged` when entries are left with none running.
 */
export type ConflictCheck = { base: string; base_sha: string; head_sha: string } & (
  | { state: "clean" }
  | { state: "conflicts"; files: string[] }
  | { state: "in_progress"; operation: string; files: string[] }
);

/** How a resolve turn brings the base in. */
export type ResolveStrategy = "merge" | "rebase";

/** The conflicts a resolve turn was sent for. */
export interface ResolveStarted {
  base: string;
  files: string[];
}

export interface PrMerged {
  number: number;
  method: MergeMethod;
  merged_at: string | null;
}

/** `on`: GitHub merges it once its requirements are met. `merged`: it was mergeable, so it was merged now. */
export type AutoMergeOutcome = "on" | "merged" | "off";

export interface PrAutoMerged {
  number: number;
  outcome: AutoMergeOutcome;
  /** The method GitHub merges, or merged, with; null when off. */
  method: MergeMethod | null;
}

// ─── host state feed ─────────────────────────────────────────────────────

/**
 * Host-wide state changes, in feed order. Upserts carry the whole object;
 * `workspace.diff_changed` only says the workspace's diff may differ now.
 */
export type HostFeedEvent = { seq: number } & (
  | { type: "workspace.changed"; payload: { workspace: WorkspaceInfo } }
  | { type: "workspace.removed"; payload: { workspace_id: string } }
  | { type: "workspace.diff_changed"; payload: { workspace_id: string } }
  | { type: "workspace.layout"; payload: { layout: WorkspaceLayout } }
  | { type: "session.changed"; payload: { session: SessionSummary } }
  | { type: "session.removed"; payload: { session_id: string; workspace_id: string | null } }
  | { type: "terminal.changed"; payload: { terminal: TerminalInfo } }
  | { type: "terminal.removed"; payload: { terminal_id: string } }
  | { type: "workspace.pr_changed"; payload: { workspace_id: string } & PrEntry }
  | { type: "workspace.conflicts_changed"; payload: { workspace_id: string; conflicts: ConflictCheck | null } }
  | { type: "workspace.resolving_changed"; payload: { workspace_id: string; session_id: string | null } }
  | { type: "clone.changed"; payload: { clone: CloneJob } }
  | { type: "clone.removed"; payload: { clone_id: string } }
  | { type: "host.keep_awake_changed"; payload: KeepAwakeStatus }
  /** Revision 52: an adapter's setup or health changed. Re-read `agent.list`. */
  | { type: "agent.list_changed"; payload: Record<string, never> }
  /** `extensions.list` and `extensions.snippets` may be others now. */
  | { type: "extensions.changed"; payload: Record<string, never> }
  /** Capability `downloads`: one started or moved (at most every 250 ms each). */
  | { type: "download.changed"; payload: { download: HostDownload } }
  | { type: "download.removed"; payload: { download_id: string } }
  /**
   * Revision 48: a connector's tool call started or ended. Not in the
   * snapshot; list what was missed with `connector.executions`.
   */
  | { type: "connector.execution"; payload: { connector_id: string; execution: ConnectorExecution } }
  /**
   * Revision 60: a connector's status or error changed (a sign-in finished or
   * failed, a check, a revoke). Not in the snapshot; `connector.list` is the truth.
   */
  | { type: "connector.updated"; payload: { connector: Connector } }
  /**
   * Revision 67: a device asks to be trusted (new, or `reused` turned on).
   * Paired devices see the feed too, so it names only the request: the
   * Host's own clients read it with `device.pair_requests`. Not in the snapshot.
   */
  | { type: "device.pair_requested"; payload: { request_id: string } }
  /** Revision 67: a pairing request ended (answered, timed out or gone). */
  | { type: "device.pair_resolved"; payload: { request_id: string; allowed: boolean } }
  /**
   * Revision 62: Node or uv downloading for Zwiim (`connector.runtime.install`),
   * as it goes and when it ends (`ready`, `paused`, or `missing` with `error`).
   * When one becomes `ready`, list the connectors again. Not in the snapshot.
   */
  | { type: "connector.runtime.updated"; payload: { runtime: RuntimeName; state: RuntimeState } }
  /**
   * Revision 63: an agent call showed an MCP App in a session. Show it after
   * the turn it happened in, once that turn ends. Not in the snapshot;
   * `session.history` carries it as `connector_ui`.
   */
  | {
      type: "connector.ui";
      payload: {
        session_id: string;
        instance_id: string;
        connector_id: string;
        tool_name: string;
        title: string | null;
      };
    }
  /**
   * Revision 64: an agent showed, updated or deleted an Agent UI surface in a
   * session. Not in the snapshot; `session.history` carries the surfaces as
   * `agent_ui`.
   */
  | { type: "agent_ui"; payload: AgentUiEvent }
  /** Capability `playbooks`: an item parked on an outward approval (spec 8.5.1). */
  | { type: "run.approval_requested"; payload: PendingApproval }
  /** Capability `playbooks`: the approval no longer waits (answered, stopped, or its item moved on). */
  | { type: "run.approval_cleared"; payload: { approval_id: string; run_id: string } }
  /** Capability `playbooks`: a run's state or item counts changed (spec 11.4.1). Last one for a run that ended. */
  | { type: "run.changed"; payload: RunView }
  /** Capability `playbooks`: one item of a followed run changed state. */
  | { type: "run.item_changed"; payload: RunItemView }
  /** Capability `playbooks`: something needs the person; sent once per item or run and kind (spec 11.4.2-3). */
  | { type: "run.alert"; payload: RunAlert }
);

/** Something the Host is downloading: an agent's adapter, the browser engine, a Host update. */
export interface HostDownload {
  download_id: string;
  /** What it is, as the person knows it: "Claude Code", "Browser engine 157.0.8103.78", "Zwiim 0.6.0". */
  label: string;
  /** Bytes received so far. */
  received: number;
  /** Bytes in all; null when unknown (an install of many files). */
  total: number | null;
  /**
   * Queued behind another download: the Host downloads what it installs one
   * at a time. Absent from an older Host, which downloads them all at once.
   */
  waiting?: boolean;
}

/** The feed's baseline: what `workspace.list`, `session.list` and `terminal.list` return. */
export interface HostSnapshot {
  /** The host process generation; a new one means start over. */
  epoch: string;
  /** The last event already reflected here; the next event is `seq + 1`. */
  seq: number;
  workspaces: WorkspaceInfo[];
  /** How the workspaces are arranged (older Hosts omit it). */
  layout?: WorkspaceLayout;
  sessions: SessionSummary[];
  terminals: TerminalInfo[];
  /** Workspaces whose branch has a pull request (or whose PR lookup failed). */
  prs?: Record<string, PrEntry>;
  /** Workspaces with a base to compare with, and where they stand (older Hosts omit it). */
  conflicts?: Record<string, ConflictCheck>;
  /** Workspaces whose conflicts a session's turn is resolving, to that session (older Hosts omit it). */
  resolving?: Record<string, string>;
  /** GitHub clones in flight or recently finished (older Hosts omit it). */
  clones?: CloneJob[];
  /** What keeping the Mac awake is doing; null until the host first looked (older Hosts omit it). */
  keep_awake?: KeepAwakeStatus | null;
  /** What the Host is downloading, oldest first (older Hosts omit it). */
  downloads?: HostDownload[];
  /** Playbook approvals waiting for the person, oldest first (older Hosts omit it). */
  approvals?: PendingApproval[];
  /** Playbook runs not yet ended, oldest first (older Hosts omit it). */
  runs?: RunView[];
}

// ─── event socket ────────────────────────────────────────────────────────

export type ClientMessage =
  | {
      op: "session.subscribe";
      subscription_id: string;
      session_id: string;
      since_seq?: number;
      epoch?: string;
    }
  | { op: "session.detach"; subscription_id: string }
  | { op: "terminal.subscribe"; terminal_id: string }
  | { op: "terminal.unsubscribe"; terminal_id: string }
  | { op: "host.subscribe" }
  /** Capability `browser`; Host only for now. */
  | { op: "browser.subscribe" }
  | { op: "ping" };

export type DetachReason = "session_not_live" | "lagged" | "server_shutdown";

export type ServerFrame =
  | {
      type: "snapshot";
      subscription_id: string;
      session_id: string;
      epoch: string;
      snapshot: SessionSnapshot;
      event_seq: number;
    }
  | {
      type: "replay";
      subscription_id: string;
      session_id: string;
      epoch: string;
      events: SessionEvent[];
      high_water_seq: number;
    }
  | { type: "event"; subscription_id: string; event: SessionEvent }
  | { type: "detached"; subscription_id: string; reason: DetachReason }
  | { type: "terminal"; event: TerminalEvent }
  | ({ type: "host.snapshot" } & HostSnapshot)
  | { type: "host.event"; epoch: string; event: HostFeedEvent }
  | BrowserFrame
  | { type: "pong" }
  | { type: "error"; subscription_id: string | null; error: WireError };

// ─── host updates ────────────────────────────────────────────────────────

/** Why a Host cannot update itself. */
export type HostUpdateUnsupportedReason =
  | "unsigned_build"
  | "invalid_release_key"
  | "unsupported_platform"
  | "unsupervised"
  | (string & {});

export type HostUpdateActivity =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "downloading"; version: string }
  | { state: "failed"; reason: string; message: string };

/** How the last update ended. */
export interface HostUpdateResult {
  outcome: "applied" | "rolled_back";
  version: string;
  from: string;
  reason: string | null;
  at: string;
}

/** `host.update.status`: the Host's own account of its updates. */
export interface HostUpdateStatus {
  version: string;
  channel: "stable" | "beta";
  supported: boolean;
  unsupported_reason: HostUpdateUnsupportedReason | null;
  activity: HostUpdateActivity;
  /** A newer verified release. */
  available: { version: string; released_at: string; notes: string } | null;
  /** Verified and installed next to the running version; a restart applies it. */
  staged: { version: string; source: "download" | "bundle" } | null;
  restart_required: boolean;
  /** A restart was asked for and waits until the Host is idle. Absent from older Hosts. */
  restart_pending?: boolean;
  /** What keeps the Host from restarting now. Absent from Hosts before revision 27. */
  blockers?: HostUpdateApply["blockers"];
  /** The version on trial after an update, until it proves healthy. */
  trial: { version: string; from: string } | null;
  /** The version a failed update returns to. */
  previous: string | null;
  last_result: HostUpdateResult | null;
  last_checked: string | null;
  platform_signature: "enforced" | "not_enforced";
  /** The Host came with the Desktop app, whose update brings the next one. */
  bundled_with_desktop: boolean;
}

export type HostRestartMode = "when_idle" | "now";

/** The two texts a user can give their agents at one scope; null when unset. */
export interface InstructionTexts {
  /** Added to every session's instructions. */
  general: string | null;
  /** Added to the turn that asks an agent to resolve conflicts. */
  resolve_conflicts: string | null;
}

/** `host.instructions`: Host-wide texts, and texts per root workspace keyed by `workspace_id`. */
export interface UserInstructions {
  host: InstructionTexts;
  workspaces: Record<string, InstructionTexts>;
}

/** `host.instructions.set`: replaces both texts at one scope; absent or blank clears. At most 8 KiB each. */
export interface InstructionsChange {
  scope: "host" | "workspace";
  /** Required for `workspace`, and must name a root workspace; absent for `host`. */
  workspace_id?: string;
  general?: string | null;
  resolve_conflicts?: string | null;
}

/** `host.diagnostics`: facts for support. Never credentials, keys or paths. */
export interface HostDiagnostics {
  version: string;
  target: string | null;
  channel: "stable" | "beta";
  protocol: { major: number; revision: number; min_client_revision: number; capabilities: string[] };
  release_signing: { release_key: boolean | null; platform_signature: "enforced" | "not_enforced" };
  adapters: Record<
    string,
    {
      version: string | null;
      locked_version: string | null;
      installed: boolean;
      healthy: boolean | null;
      authenticated: boolean;
      setup: AdapterSetup;
      source: string | null;
    }
  >;
  update: Pick<
    HostUpdateStatus,
    | "supported"
    | "unsupported_reason"
    | "activity"
    | "staged"
    | "trial"
    | "previous"
    | "last_result"
    | "last_checked"
    | "bundled_with_desktop"
  > & { available: string | null };
  database: {
    schema: { state: "fresh" | "current" | "pending" | "newer"; migrations?: string[] };
    migrations_known: number;
    applied_at_start: number;
    snapshot_at_start: boolean;
    snapshots: number;
  };
}

/** `host.update.apply`: the switch happens on the restart it starts or schedules. */
export interface HostUpdateApply {
  version: string;
  state: "restarting" | "restart_pending";
  blockers: {
    live_turns: number;
    pending_requests: number;
    terminals: number;
    /** Sessions starting a prompt. Absent before revision 27. */
    starting?: number;
    session_ids: string[];
  };
}

/** How an agent is signed in on the Host. */
/** `free`: OpenCode with no sign-in, on its free models (revision 34). */
export type AgentAuthMethod = "account" | "api_key" | "cloud" | "free";

/** `agent.auth_status`: an agent's sign-in on the Host. Never a key or a path. */
export interface AgentAuthStatus {
  agent: AgentType;
  connected: boolean;
  /** `null` when not signed in. */
  method: AgentAuthMethod | null;
  /** An API key is saved on the Host; unused while an account is signed in. */
  saved_key: boolean;
  /** `running` while the provider's sign-in page is open on the Host's Mac. */
  sign_in: "idle" | "running" | "failed";
  /** The signed-in account's, when the method is `account`. */
  email: string | null;
  plan: string | null;
  /** OpenCode: the providers an API key is saved for; absent when none (revision 34). */
  saved_providers?: string[];
}

/**
 * The automation engine (revision 40, capability `playbooks`). All
 * operations are gated by the `playbooks.enabled` Labs setting and error in
 * the `HostErrorCode` vocabulary above (`run_active`, `run_start_requires_mac`,
 * ...). Ids are opaque strings. Wall-clock fields are RFC 3339.
 */
/** One fact input of a playbook (`playbook.inputs`): the person's info a step fills in. */
export interface PlaybookFact {
  input_name: string;
  value: string;
  /** The steps, by index, that use it. */
  used_by_steps: number[];
}

/** The text that shows a playbook's send worked (`playbook.inputs`). */
export interface PlaybookCheck {
  /** Null: the agent judges from the page. */
  text: string | null;
  /** False when its checks are more than one text or agent check: change them in its text. */
  editable: boolean;
}

/** One file input of a playbook (`playbook.inputs`). */
export interface PlaybookFile {
  input_name: string;
  /** The Host's copy; `null` for an older input that names a `path`. */
  file: string | null;
  path: string | null;
  size: number | null;
  sha256: string | null;
  /** When this copy first went into the playbook (RFC 3339). */
  added_at: string | null;
  /** The steps, by index, that use it. */
  used_by_steps: number[];
}

/** The copy `playbook.file.set` stored. */
export interface StoredPlaybookFile {
  input_name: string;
  file: string;
  size: number;
  sha256: string;
}

/**
 * A connector to an outside MCP server (revision 46). Named by
 * `connector_id`; keys never come back from the Host.
 */
export interface Connector {
  connector_id: string;
  /** The service's name, from its definition, e.g. `Linear`. */
  name: string;
  /** The user's name for this connector, e.g. `Work`. */
  label: string;
  /** The server name agents see, e.g. `linear_work`. */
  slug: string;
  url: string;
  /** How it signs in: no key, a pasted key or a browser sign-in. Absent from Hosts before revision 60. */
  auth?: "none" | "key" | "oauth";
  /** The sign-in server an `oauth` connector signed in with; `null` before it has. Absent before revision 60. */
  issuer?: string | null;
  status: "validating" | "active" | "needs_reauth" | "error" | "revoking" | "revoked";
  /** Why it is `error` or `needs_reauth` (its service refused the key), or what its revocation waits for. */
  error: string | null;
  last_validated_at: string | null;
  created_at: string;
  /** Where its key is kept; `file` is unencrypted on disk. `null` without a key. */
  credentials: "keychain" | "file" | null;
  /** The origins it may reach and whether its key goes to each. */
  endpoints: { origin: string; credentials: boolean }[];
  /** Tools its server listed at the last validation. */
  tool_count: number;
  /** The most its tools that are on may take of an agent's context, about (revision 50). */
  tool_budget: number;
  /** What its tools that are on take now, about (revision 50). */
  tools_used: number;
  /** The user's switch: off, agents are shown none of its tools (revision 51). */
  enabled: boolean;
  /** What only a local connector has; `null` for a remote one. Absent before revision 62. */
  local?: LocalConnector | null;
  /**
   * The sites its MCP Apps reach: each secure origin their pages declared, in
   * the order first shown. Absent before revision 63.
   */
  app_sites?: string[];
}

/** An npm or PyPI package, by exact version (revision 62). The Host holds its hashes; a client never sends one. */
export interface PackageRef {
  type: "npm" | "pypi";
  name: string;
  version: string;
}

/** A local connector (revision 62): a program from a package, run in Zwiim's sandbox on the Host's computer. */
export interface LocalConnector {
  package: PackageRef;
  /** The command it runs, when its definition names one. */
  bin: string | null;
  /** `session`: one child per Zwiim session. */
  state_scope: "session" | "connection";
  install: "none" | "installing" | "installed" | "failed";
  /** Why it is `failed`; validating again tries again from what was downloaded. */
  install_error: string | null;
  folders: LocalFolder[];
  /** The names of its keys (environment variables), never their values; send one as `field` to `connector.set_secret`. Absent on a Host from before this was added. */
  keys?: string[];
  /** Origins its server tried to reach and was refused, latest first: show them with Allow. */
  blocked_hosts: { origin: string; count: number; last_at: string }[];
  /** Origins the user allowed it to reach, each with Remove. */
  allowed_hosts: string[];
  /** Set while the Node or uv it runs on isn't ready. */
  runtime_needed: { runtime: RuntimeName; need: string; found: string | null } | null;
}

/** A folder a local server asks for. */
export interface LocalFolder {
  name: string;
  /** The approved folder; `null` until approved. */
  path: string | null;
  /** The user's choice once approved, else what the server asks for. */
  write: boolean;
  /** The server may write to it; when false there is no switch to offer. */
  can_write: boolean;
}

export type RuntimeName = "node" | "uv";

/** Node or uv as local connectors run on it (revision 62). */
export interface RuntimeState {
  /** `installing` is Zwiim downloading its own copy; `paused` stopped part way, install again to resume. */
  state: "ready" | "missing" | "installing" | "paused";
  version: string | null;
  /** `user` is the computer's own, `zwiim` the private copy; when `ready`. */
  source: "user" | "zwiim" | null;
  /** What it needs, e.g. `Node 22.21 or later`. */
  need: string | null;
  /** The user's version when it is too old. */
  found: string | null;
  /** Bytes downloaded, when `installing` or `paused`. */
  done: number | null;
  total: number | null;
  /** Why the last install failed, when `missing`. */
  error: string | null;
}

/** A folder for a slot, as the user approved it (revision 62). Without `path` the slot waits for approval. */
export interface FolderChoice {
  name: string;
  path?: string;
  /** Default true. */
  write?: boolean;
}

/** What `connector.create` takes for a local server from npm or PyPI (revision 62, capability `connector.stdio`); never beside the form's fields. */
export interface NewPackageConnector {
  /** Exact version, from `connector.package.resolve`; the Host looks the hashes up again. */
  package: PackageRef;
  /** Defaults to the package's name. */
  name?: string;
  label?: string;
  /** Which command of the package to run, when it has several. */
  bin?: string;
  /** Literal arguments; `{folder:<name>}` stands for a folder of `folders`. A literal path is refused. */
  args?: string[];
  /** Plain settings; keys go in `secrets`. */
  env?: { name: string; value: string }[];
  /** The folders it takes: they name its slots here. */
  folders?: FolderChoice[];
  /** Keys by the environment variable each is given as; they name its key fields here. Kept in the keychain. */
  secrets?: Record<string, string>;
}

/** What `connector.create` takes: a remote server added by URL. */
export interface NewConnector {
  name: string;
  url: string;
  auth: { kind: "none" } | { kind: "bearer" } | { kind: "header"; header: string } | { kind: "oauth" };
  /** `public` (default, https only) or `local`, a server on this machine or network. */
  network?: "public" | "local";
  label: string;
  /** The server's key, for `bearer` or `header` auth. */
  secret?: string;
}

/** What `connector.create` takes for a service from the built-in catalog (revision 61); never beside the form's fields. */
export interface NewCatalogConnector {
  catalog_id: string;
  /** Tells two accounts apart; `Default` when left out. */
  label?: string;
  /** The key, required for a `key` entry. */
  secret?: string;
  /** A local entry's folders, where the user approved them (revision 62). */
  folders?: FolderChoice[];
}

/** A service the Host knows by name (revision 61, capability `connector.catalog`). */
export interface CatalogEntry {
  /** What `connector.create` takes as `catalog_id`, e.g. `linear`. */
  catalog_id: string;
  name: string;
  /** One plain line on what an agent can do with it. */
  description: string;
  url: string;
  auth: "oauth" | "key" | "none";
  /** Where the key goes and where to get one; only for `key`. */
  key: { header: string; format: string; hint: string; hint_url: string | null } | null;
  /** A connector that isn't revoked was added from this entry. */
  added: boolean;
  /** A server that runs on the Host's computer (`url` is empty); needs capability `connector.stdio`. Absent before revision 62. */
  local?: { package: PackageRef; folders: { name: string; write: boolean }[] } | null;
}

/** What `connector.create` takes for a server from the MCP Registry (revision 61); never beside the form's fields or `catalog_id`. */
export interface NewRegistryConnector {
  /** A name and version `connector.registry.search` listed; the Host fetches that version again. */
  registry: { name: string; version: string };
  /** Tells two accounts apart; `Default` when left out. */
  label?: string;
  /** The key, required when the entry has a secret header. */
  secret?: string;
  /** For an entry that runs a package: its keys by variable name (`local.env`); revision 62. */
  secrets?: Record<string, string>;
  /** For an entry that runs a package: its folders (`local.folders`), where the user approved them; revision 62. */
  folders?: FolderChoice[];
}

/** A server in the official MCP Registry (revision 61, capability `connector.registry`). */
export interface RegistryEntry {
  /** The Registry's name, e.g. `ai.exa/exa`; with `version`, what `connector.create` takes as `registry`. */
  name: string;
  title: string | null;
  description: string;
  version: string;
  /** The address Zwiim would connect to, when the entry lists one. */
  url: string | null;
  website_url: string | null;
  /** What that address asks for; a `secret` one is the key. */
  headers: { name: string; required: boolean; secret: boolean }[];
  /** False when Zwiim can't add it yet; `reason` says why in plain words. */
  available: boolean;
  reason: string | null;
  /** The package it runs on the Host's computer, when it has no address (`url` is null). Absent before revision 62. */
  local?: {
    package: PackageRef;
    /** The settings to ask for; each is a key, sent in `secrets` by its name. */
    env: { name: string; required: boolean; secret: boolean }[];
    /** The folders it asks for (its required path arguments and variables): approve each, sent in `folders` by name. */
    folders?: { name: string; write: boolean }[];
    /** Settings of the entry Zwiim doesn't pass on. */
    note: string | null;
  } | null;
}

/** A server found in one of the Host user's agents' settings (revision 61, capability `connector.import`). No key is in it. */
export interface ImportCandidate {
  /** What `connector.import.apply` takes. Opaque: stable between scans until what it names changes, and then it names nothing (`not_found`), never another server. */
  key: string;
  /** The agents whose settings have it, as people know them (`Claude Code`). */
  agents: string[];
  name: string;
  /** Its address, without a query or a user name; null for a program. */
  url: string | null;
  transport: "http" | "sse" | "stdio";
  /** `key` is one literal key (kept in the keychain), `env` one read from an environment variable. */
  credential: "none" | "key" | "env" | "unsupported";
  importable: boolean;
  /** Why not, in plain words. */
  reason: string | null;
  /** The connector that already reaches this address. */
  added_as: string | null;
  /** What a program started with `npx` or `uvx` would be added as. Absent before revision 62. */
  local?: {
    /** `version` is null when the settings name none: look up the latest with `connector.package.resolve` and show it to confirm. */
    package: { type: "npm" | "pypi"; name: string; version: string | null };
    /** Its arguments, with `{folder:<name>}` for each folder. */
    args: string[];
    /** The folders it was given, `path` as the settings have it, to approve. */
    folders: { name: string; path: string; write: boolean }[];
    /** Environment settings, each kept as a key; without `has_value` the user types it in. */
    keys: { name: string; has_value: boolean }[];
  } | null;
}

/** One server to import by its scan `key` (revision 61). */
export interface ImportItem {
  key: string;
  label?: string;
  remove_from_agents?: boolean;
  /** For an `npx`/`uvx` server whose settings name no version: the one the user confirmed (revision 62). */
  version?: string;
  /** Where the user approved each of its `local.folders` (revision 62). */
  folders?: FolderChoice[];
  /** The keys the settings don't hold, by variable name (revision 62). */
  secrets?: Record<string, string>;
}

/** What importing one server came to (revision 61). */
export interface ImportResult {
  key: string;
  /** The connector made; null when the import failed. */
  connector_id: string | null;
  error: { code: string; message: string } | null;
  /** Why it couldn't connect at once; the connector is kept. */
  validation_error: { code: string; message: string } | null;
  /** The agents whose settings it was taken out of; null when not asked. */
  removed_from: string[] | null;
  /** Why taking it out of an agent's settings failed. The import stands. */
  removal_error: string | null;
}

/**
 * Which sessions may use a connector, and how each tool is treated there
 * (revision 47). `workspace_id` null is every workspace; `agent` null any.
 */
export interface ConnectorGrant {
  grant_id: number;
  workspace_id: string | null;
  agent: AgentType | null;
  /** For tools with no row. Never `allow`. */
  default_policy: "ask" | "deny";
  /** For tools first seen after the grant was made. Never `allow`. */
  new_tools: "ask" | "deny";
  created_at: string;
  tools: ConnectorToolPolicy[];
}

export interface ConnectorToolPolicy {
  name: string;
  policy: "allow" | "ask" | "deny";
  /** An `allow` given for an earlier version of the tool: it asks again. */
  changed: boolean;
}

/**
 * One tool call an agent made through a connector (revision 48). Its
 * arguments are never kept, only their top-level keys.
 */
export interface ConnectorExecution {
  execution_id: string;
  tool: string;
  state: ConnectorExecutionState;
  /**
   * Why it was rejected (`unavailable`, `not_exposed`, `not_sent`, `denied`, `paused` while the
   * service keeps failing),
   * why its approval was void (revision 49), or why its
   * outcome is unknown (`timeout`, `cancelled_after_dispatch`,
   * `connection_lost`, `host_shutdown`).
   */
  reason: string | null;
  /** What the agent was told, for a call that didn't succeed. */
  detail: string | null;
  arg_keys: string[];
  received_at: string;
  /** When it reached the service; null if it never did. */
  dispatched_at: string | null;
  finished_at: string | null;
  /** The service's round trip. */
  upstream_ms: number | null;
  /** The rest of the call's time in the Host. */
  overhead_ms: number | null;
}

/** The approval states are written from revision 49. */
export type ConnectorExecutionState =
  | "received"
  | "rejected"
  | "awaiting_approval"
  | "approval_denied"
  | "approval_expired"
  | "approval_void"
  | "cancelled_before_dispatch"
  | "dispatched"
  | "succeeded"
  | "tool_error"
  | "failed"
  | "outcome_unknown";

/** A tool a connector's server listed. */
export interface ConnectorTool {
  name: string;
  title: string | null;
  description: string | null;
  input_schema: unknown;
  output_schema: unknown | null;
  /** The server's own hints (`readOnlyHint`, ...), as it sent them. */
  annotations: Record<string, unknown> | null;
  /** Agents are shown it (revision 50). */
  enabled: boolean;
  /** About what it takes of an agent's context, in token-equivalents (revision 50). */
  estimate: number;
}

/** What a validation changed in a connector's tools, by name. */
export interface ConnectorToolChanges {
  added: string[];
  changed: string[];
  removed: string[];
}

export interface PlaybookSummary {
  playbook_id: string;
  name: string;
  /** The saved version; a run pins the one it started on. */
  version: number;
  /** Every outward action asks (locked on in 1a-i). */
  show_me: boolean;
  freeze_learning: boolean;
  /** The sites its text declares; empty while the text does not parse (revision 43). */
  sites?: PlaybookSite[];
}

/** A site a playbook declares, and whether the person accepted its risk (revision 43). */
export interface PlaybookSite {
  site: string;
  risk_accepted: boolean;
}

/** `playbook.get`: the playbook's summary and its current text. */
export interface PlaybookDetail {
  playbook: PlaybookSummary;
  source: string;
}

/** Run statuses (spec 6.5.1). `active`: discovering, running or paused. */
export type RunStatus = "discovering" | "running" | "paused" | "done" | "stopped" | "failed";

/** Why a run is paused (spec 6.5.2); there is no `sleep`. */
export type RunPauseReason =
  | "person"
  | "approval"
  | "site_paused"
  | "budget_hit"
  | "agent_rate_limited"
  | "discovery_needs_person";

export type RunTrigger = "mac" | "phone" | "schedule" | "agent";

/** How a finished run ended (spec 6.5.5). */
export type RunOutcome = "complete" | "needs_person" | "nothing_new";

/** A control the agent declared, as the approval sheet shows it. */
export interface PlaybookTarget {
  role: string;
  name: string;
  text?: string;
  attrs?: Record<string, string>;
}

export type DeclaredControl =
  | "text"
  | "text_area"
  | "content_editable"
  | "select"
  | "checkbox"
  | "radio"
  | "file"
  | "secret";

/** A secret field carries its handle (`{{secret:name}}`), never a value. */
export type DeclaredValue =
  | { value_kind: "text"; text: string }
  | { value_kind: "secret"; handle: string }
  | { value_kind: "input_file"; name: string };

export interface DeclaredField {
  target: PlaybookTarget;
  control: DeclaredControl;
  value: DeclaredValue;
  /** The page pre-filled it and the agent left it alone (revision 43). */
  prefilled?: boolean;
}

/** An outward action waiting for the person's Send, edit, or Skip (spec 8.5). */
export interface PendingApproval {
  approval_id: string;
  run_id: string;
  item_id: string;
  /** The playbook's name, the site the send goes out on, and the item's title and page there (revision 43). */
  playbook_name?: string;
  site?: string;
  item_title?: string | null;
  item_url?: string | null;
  kind: string;
  summary: string;
  fields: DeclaredField[];
  submit_target: PlaybookTarget;
  created_at: string;
}

/** A run as the Host feed carries it (`run.changed`, snapshot `runs`). */
export interface RunView {
  run_id: string;
  playbook_id: string;
  status: RunStatus;
  pause_reason: RunPauseReason | null;
  outcome: RunOutcome | null;
  /** Why a failed run failed, a reason code (revision 43). */
  error?: string | null;
  /** `failed` includes retries exhausted; `waiting` is approval plus person. */
  totals: { items: number; done: number; skipped: number; failed: number; deferred: number; waiting: number };
  created_at: string;
  ended_at: string | null;
}

/** A ping for the person, shown as a local notification (spec 11.4.2). */
export interface RunAlert {
  alert_id: string;
  kind: "run_done" | "item_waiting_person" | "item_retries_exhausted" | "approval_waiting";
  run_id: string;
  /** Null for a run-level alert (`run_done`). */
  item_id: string | null;
  text: string;
  created_at: string;
}

/** How the person settles an item waiting on them (`run.resolve`). */
export type RunResolveChoice = "sent" | "not_sent" | "skip";

/** An item as `run.item_changed` carries it. */
export interface RunItemView {
  run_id: string;
  item_id: string;
  title: string | null;
  status: ItemStatus;
  reason_code: string | null;
  /** As `run.items` shows them: the site it was found on and its page (revision 43). */
  site?: string;
  url?: string | null;
  /** The question it waits on the person for (revision 43). */
  question?: string | null;
  /** The browser tab it works in or is parked on (revision 43). */
  tab_id?: string | null;
  /** Its send may have gone out; the person settles it with `run.resolve` (revision 44). */
  may_have_sent?: boolean;
}

export interface RunSummary {
  run_id: string;
  playbook_id: string;
  playbook_version: number;
  trigger: RunTrigger;
  status: RunStatus;
  pause_reason: RunPauseReason | null;
  outcome: RunOutcome | null;
  items_total: number;
  items_done: number;
  /** Why a failed run failed, a reason code (revision 43). */
  error?: string | null;
  created_at: string;
  ended_at: string | null;
}

/** `run.list`: one page of past runs, newest first (revision 43). */
export interface RunPage {
  runs: RunSummary[];
  /** Pass as `cursor` for the next page; null at the end. */
  next_cursor: string | null;
}

/** Item statuses (spec 6.4). */
export type ItemStatus =
  | "queued"
  | "working"
  | "waiting_approval"
  | "waiting_person"
  | "done"
  | "skipped"
  | "failed"
  | "deferred"
  | "retries_exhausted"
  | "stopped";

/** Item reason codes (spec 11.2.1); mirrored from the Host enum. */
export type ItemReasonCode =
  | "login_expired"
  | "captcha"
  | "blocked_by_site"
  | "form_field_unanswerable"
  | "input_missing"
  | "daily_cap_hit"
  | "approval_rejected"
  | "undeclared_outward_action"
  | "action_kind_never"
  | "navigation_outside_playbook_sites"
  | "already_done"
  | "check_failed"
  | "page_unrecognised"
  | "agent_failed"
  | "agent_limit"
  | "agent_rate_limited"
  | "timeout"
  | "host_restarted"
  | "page_needs_person"
  | "skipped_by_rule";

export interface ItemSummary {
  item_id: string;
  site: string;
  account: string;
  key: string;
  title: string | null;
  url: string | null;
  status: ItemStatus;
  reason_code: ItemReasonCode | null;
  updated_at: string;
  /** The question the item waits on the person for; answer with `run.answer` (revision 42). */
  question?: string;
  /** The browser tab it works in or is parked on (revision 43). */
  tab_id?: string | null;
  /** Its send may have gone out; the person settles it with `run.resolve` (revision 44). */
  may_have_sent?: boolean;
}

/** `run.items`: one page of the run record, items by page (spec 11.1). */
export interface ItemPage {
  items: ItemSummary[];
  /** Pass as `cursor` for the next page; null at the end. */
  next_cursor: string | null;
}

/** Why a site is paused (spec 10.2.3). */
export type SitePauseCause = "captcha" | "blocked" | "login";

/** A site the Host knows for an account, from run history and site knowledge. */
export interface SiteSummary {
  site: string;
  account: string;
  /** Null when not paused. */
  paused_cause: SitePauseCause | null;
  /** The person accepted the site's automation risk (spec 14.5). */
  risk_accepted: boolean;
}

/** `site.usage`: today's cap use on one (site, account). */
export interface SiteUsage {
  /** `YYYY-MM-DD` in the Host's local zone. */
  day: string;
  used: { action_kind: string; used: number }[];
}

/** How the Host's `gh` is signed in to GitHub. `unavailable`: gh is not installed. */
export type GithubAuthState = "signed_out" | "signing_in" | "signed_in" | "unavailable";

/** `github.auth_status`: the Host's GitHub sign-in through gh's device flow. Never a token. */
export interface GithubAuth {
  state: GithubAuthState;
  /** The signed-in account, when `signed_in`. */
  login?: string;
  /** The one-time code to enter, while `signing_in`. */
  code?: string;
  /** Where to enter it (always `https://github.com/...`), while `signing_in`. */
  url?: string;
  /** Why the last attempt failed, reported once. */
  error?: string;
}

// ─── operations ──────────────────────────────────────────────────────────

/** Request/response shape of every V1 operation the SDK exposes. */
export interface Operations {
  "host.hello": [HostHelloParams, HostHello];
  /** `null` while the host's LAN access is off. */
  "host.lan_endpoint": [Record<string, never>, { endpoint: HostLanEndpoint | null }];
  "host.claim": [{ user_id: string; email?: string }, { owner: HostOwner }];
  "host.update.status": [Record<string, never>, HostUpdateStatus];
  /** Look for a newer release now; a Host that can update also downloads and stages it. */
  "host.update.check": [Record<string, never>, HostUpdateStatus];
  /** `update_unavailable` when nothing is staged or the Host cannot switch versions. */
  "host.update.apply": [{ mode?: HostRestartMode }, HostUpdateApply];
  /**
   * Which releases the Host follows from its next check; beta takes stable
   * releases too. Local host authority only. Idempotent. Offered with the
   * `host.update.channel` capability.
   */
  "host.update.set_channel": [{ channel: HostUpdateStatus["channel"] }, HostUpdateStatus];
  "host.diagnostics": [Record<string, never>, HostDiagnostics];
  /** Where the Host keeps its data, worktrees and clones. Capability `host.folders`. */
  "host.folders": [Record<string, never>, HostFolders];
  "agent.list": [Record<string, never>, AgentSummary[]];
  /** Install or repair a host-managed adapter in the background (local authority). */
  "agent.setup": [{ agent: AgentType }, AdapterStatus];
  /**
   * Stop a running `agent.setup` download; what it fetched is discarded and an
   * installed version stays (local authority). Capability `agent.manage_download`.
   */
  "agent.cancel_setup": [{ agent: AgentType }, AdapterStatus];
  /**
   * Delete Zwiim's copy of a host-managed adapter. Its sessions end; chats and
   * sign-in stay. `invalid_request` while it downloads (local authority).
   * Capability `agent.manage_download`.
   */
  "agent.remove_download": [{ agent: AgentType }, AdapterStatus];
  /** Claude Code's and Codex's sign-ins on the Host, read fresh. */
  "agent.auth_status": [Record<string, never>, AgentAuthStatus[]];
  /** Open the provider's sign-in page on the Host's Mac; asking again starts over (local authority). */
  "agent.sign_in": [{ agent: AgentType }, AgentAuthStatus];
  /** Keep an API key in the Host's Keychain; never returned (local authority). */
  /** `provider` (a models.dev id) is required for `open_code` and refused for the others. */
  "agent.save_key": [{ agent: AgentType; key: string; provider?: string }, AgentAuthStatus];
  "agent.remove_key": [{ agent: AgentType; provider?: string }, AgentAuthStatus];
  /** Delete the saved key, sign the account out, end the agent's running sessions (local authority). */
  "agent.sign_out": [{ agent: AgentType }, AgentAuthStatus];
  /**
   * The ACP registry as the Host fetched it, without the agents Zwiim ships
   * (local authority). Capability `agent.custom`.
   */
  "agent.registry": [{ refresh?: boolean }, RegistryList];
  /** Add a registry agent (local authority). Capability `agent.custom`. */
  "agent.add_from_registry": [{ registry_id: string }, { agent: AgentType }];
  /** Add or change an added agent (local authority). Capability `agent.custom`. */
  "agent.save_custom": [SaveCustomAgent, { agent: AgentType }];
  /** Remove an added agent and its keychain values; its chats stay (local authority). */
  "agent.remove_custom": [{ id: string }, Record<string, never>];
  /**
   * Folders the Host's agents worked in lately, that still exist, newest
   * first (local authority; never over the relay). Capability `host.recent_projects`.
   */
  "host.recent_projects": [Record<string, never>, { projects: RecentProject[] }];
  "workspace.list": [Record<string, never>, WorkspaceInfo[]];
  /** `path` needs local host authority; paired devices use `home_path` (folder names under home). */
  "workspace.add": [
    ({ path: string } | { home_path: string[] } | { workspace_id: string }) & {
      allow_large?: boolean;
      publish?: PublishTarget;
    },
    WorkspaceInfo,
  ];
  /** What a folder is before adding it: Git state, first-commit size, GitHub owners. Touches nothing. */
  "workspace.inspect": [{ path: string } | { home_path: string[] } | { workspace_id: string }, WorkspaceInspection];
  /** Whether `owner/name` is free on GitHub for the Host's signed-in account. */
  "github.repo_available": [PublishTarget, { available: boolean }];
  /** One page (from 1) of the Host account's GitHub repositories. */
  "github.repos": [{ page?: number; refresh?: boolean }, GithubRepoPage];
  /** How the Host's gh is signed in to GitHub; the code while a sign-in runs. Capability `github.auth`. */
  "github.auth_status": [Record<string, never>, GithubAuth];
  /** Start signing the Host's gh in (or return the sign-in running); waits briefly for the code. */
  "github.sign_in": [Record<string, never>, GithubAuth];
  /** End the sign-in in progress, if any. */
  "github.cancel_sign_in": [Record<string, never>, GithubAuth];
  /** Clone `owner/name` into a new workspace, or the root already opened on it. */
  "workspace.clone": [PublishTarget, CloneStart];
  "workspace.clone_cancel": [{ clone_id: string }, { cancelled: boolean }];
  "workspace.browse": [{ path: string[] }, BrowseListing];
  /** Make one folder `name` inside the folder `path` (folder names under home); `already_exists` if taken. */
  "workspace.create_folder": [{ path: string[]; name: string }, BrowseEntry];
  "workspace.open": [{ workspace_id: string }, WorkspaceDetail];
  /**
   * A folder's entries. Ignored files and dotfiles are left out unless
   * `include_ignored` / `include_hidden` (Hosts with `workspace.tree_filter`;
   * older ones refuse the fields and list everything).
   */
  "workspace.tree": [
    { workspace_id: string; path?: string; max_depth?: number; include_ignored?: boolean; include_hidden?: boolean },
    FileTreeNode[],
  ];
  /** Files by name or path, ignoring case (Hosts with `files.find`). */
  "files.find": [{ workspace_id: string; query: string } & FileQueryScope, FoundFiles];
  /**
   * Lines in text files that match (Hosts with `files.search`); links, binary
   * files and files over 1 MB are skipped. A bad regex is `invalid_input`.
   */
  "files.search": [
    { workspace_id: string; query: string; regex?: boolean; case_sensitive?: boolean; whole_word?: boolean } & FileQueryScope,
    SearchResults,
  ];
  /** A new empty file or folder `name` in the folder `path` (`""`, the top); a taken name is `already_exists`. */
  "files.create": [{ workspace_id: string; path: string; name: string; kind: "file" | "dir" }, { path: string }];
  /** Rename in the same folder (Hosts with `files.rename`); a taken name is `already_exists`. */
  "files.rename": [{ workspace_id: string; path: string; new_name: string }, { path: string }];
  /** Delete a file, or a folder and what it holds (Hosts with `files.delete`). A link goes, not its target. */
  "files.delete": [{ workspace_id: string; path: string }, Record<string, never>];
  "files.read": [{ workspace_id: string; path: string }, FileContent];
  /**
   * Replace a text file's content (Hosts with `files.write`). With `etag` from
   * the last read, a file changed since is refused with `file_changed`.
   */
  "files.write": [{ workspace_id: string; path: string; content: string; etag?: string }, FileSaveResult];
  /**
   * A workspace file as base64. Whole (up to 10 MB, `file_too_large` past it),
   * or with `offset`/`length` a range of at most 8 MiB (Hosts with
   * `file_ranges`). Over the Cloud relay files past 10 MB are refused with
   * `file_too_large_for_remote`.
   */
  "files.download": [{ workspace_id: string; path: string; offset?: number; length?: number; guard_hidden?: boolean }, FileDownload];
  /**
   * Store a file (base64, up to 10 MB) in the workspace for an `attachment` prompt block, or,
   * with `session_id`, in that session's own folder (a free session has no workspace), or in a
   * draft for a free session's first message: `draft: true` starts one and the answer's
   * `draft_id` names it, `draft_id` adds to it (capability `session.free`). Exactly one of
   * `workspace_id`, `session_id`, `draft` and `draft_id`.
   */
  "attachments.upload": [
    {
      workspace_id?: string;
      session_id?: string;
      draft?: true;
      draft_id?: string;
      name: string;
      data: string;
    },
    UploadedAttachment,
  ];
  "git.status": [{ workspace_id: string; show_all_untracked?: boolean }, GitStatusEntry[]];
  "git.log": [
    {
      workspace_id: string;
      limit?: number;
      skip?: number;
      /** Every branch, remote branch and tag; the current branch when absent. */
      all_branches?: boolean;
      /** `false` leaves each row's `files` empty. */
      with_files?: boolean;
    },
    GitLogResult,
  ];
  "git.commit": [
    { workspace_id: string; message: string; files: string[] },
    { committed_files: number },
  ];
  "git.diff": [{ workspace_id: string; file?: string } & DiffRequest, WorkspaceDiff];
  /**
   * Throw away one file's uncommitted changes, staged and unstaged (Hosts with
   * `git.discard`): it goes back to HEAD, and a file added since is removed.
   * `discarded` is false when it had none. A folder is `invalid_input`.
   */
  "git.discard": [{ workspace_id: string; file: string }, { discarded: boolean }];
  /**
   * What agents changed in a Git workspace and the person has not kept or undone (Hosts with `workspace.review`),
   * whichever tool or agent wrote it. What clients write, and what changes while no agent works, is not in it.
   */
  "review.list": [{ workspace_id: string }, { list_id: string; files: ReviewFile[]; truncated: boolean }];
  "review.file": [{ workspace_id: string; file: string }, ReviewDetail];
  /** `put_back` names the decision to `review.put_back`, while it is the last. */
  "review.keep": [{ workspace_id: string } & ReviewTarget, { put_back: string }];
  /** `left`: files not written, still to review. Undoing everything is `workspace_busy` while an agent works. */
  "review.undo": [{ workspace_id: string } & ReviewTarget, { put_back: string; left: string[] }];
  "review.put_back": [{ workspace_id: string; put_back: string }, Record<string, never>];
  /** The extensions of the Editor a person can add (Hosts with `extensions`). `extensions.changed` says to read them again. */
  "extensions.list": [Record<string, never>, { extensions: EditorExtension[] }];
  /** Downloads one of the list, or brings it to the list's version. `extension_offline`, `extension_changed` or `extension_failed` when it could not. */
  "extensions.add": [{ extension_id: string }, { extensions: EditorExtension[] }];
  "extensions.remove": [{ extension_id: string }, { extensions: EditorExtension[] }];
  "extensions.set": [{ extension_id: string; on: boolean }, { extensions: EditorExtension[] }];
  /** The snippets of those that are on. */
  "extensions.snippets": [Record<string, never>, { packs: SnippetPack[] }];
  /**
   * `text`, the file at `path` as it is typed, formatted and handed back; nothing is written (`extensions.format`).
   * `language` is VS Code's id; `range` takes only that part, in the string's own offsets. `no_formatter`,
   * `runtime_missing` (Node), `unsupported` or `extension_stopped` when none did.
   */
  "extensions.format": [{ workspace_id: string; path: string; language: string; text: string; range?: [number, number] }, FormatResult];
  "git.branches": [{ workspace_id: string }, WorktreeBases];
  /** Open pull requests, most recently updated first (`workspace.worktree_options`). */
  "git.prs": [{ workspace_id: string }, { pull_requests: OpenPullRequest[] }];
  /** Push the branch to its remote, never forced (`workspace.worktree_options`). */
  "git.push": [{ workspace_id: string }, { remote: string; branch: string }];
  /** The Host's view of the branch's pull request; `refresh` asks GitHub now. */
  "git.pr": [{ workspace_id: string; refresh?: boolean }, PrEntry];
  /**
   * Merge now, pinned to `head_sha`: `pr_changed` if the PR moved,
   * `not_mergeable` (details.reason) if GitHub would not merge it now.
   */
  "git.pr_merge": [
    {
      workspace_id: string;
      number: number;
      head_sha: string;
      method?: MergeMethod;
      /** Past required checks or review with the user's admin rights; send only where `merge.can_bypass`. Revision 55+. */
      admin?: boolean;
    },
    PrMerged,
  ];
  /**
   * Turn GitHub's auto-merge on (pinned to `head_sha`) or off. `merged` when
   * GitHub would merge it now; `not_mergeable` when behind, conflicted or a
   * draft; `auto_merge_disabled` when the repository does not allow it.
   * Revision 22+ (`git.pr_auto_merge`).
   */
  "git.pr_auto_merge": [
    { workspace_id: string; number: number; enabled: boolean; head_sha?: string; method?: MergeMethod },
    PrAutoMerged,
  ];
  /**
   * `base`: a branch from `git.branches`; the root's HEAD when absent.
   * `from_pr` (never with `base`): an open pull request's number, to start
   * from its branch. `run_setup: false` skips the setup script. Both
   * `workspace.worktree_options`.
   */
  "workspace.create_worktree": [
    { workspace_id: string; base?: string; from_pr?: number; run_setup?: boolean },
    WorktreeCreated,
  ];
  /**
   * Its terminals and idle agents are stopped; an agent at work (mid-turn or waiting on the person)
   * refuses it with `workspace_busy`, naming its sessions.
   * `delete_branch` overrides `git.delete_branch_on_remove` for this call. `discard` (with `force`): the
   * uncommitted files the person saw; any other change is refused with `workspace_dirty`. Both
   * `workspace.worktree_options`. `keep_checkout` (revision 72) overrides
   * `git.archive_deletes_checkout`: true hides the worktree and keeps its checkout (uncommitted
   * changes never refuse it), false deletes it, a hidden one too.
   */
  "workspace.remove_worktree": [
    { workspace_id: string; force?: boolean; delete_branch?: boolean; discard?: string[]; keep_checkout?: boolean },
    WorktreeRemoved,
  ];
  /**
   * Bring a hidden worktree (`checkout_kept`) back as a live one: the same folder and `workspace_id`,
   * its sessions resumable. Refused with `invalid_input` when it isn't archived, when its repository
   * was removed (add it again first), or when its folder is gone (delete it instead). Revision 73
   * (`workspace.restore_worktree`).
   */
  "workspace.restore_worktree": [{ workspace_id: string }, WorkspaceInfo];
  /**
   * Remove a repository and archive its worktrees. Its terminals and idle agents are stopped; an agent
   * at work in it or a worktree refuses it with `workspace_busy`, naming its sessions.
   * `keep_checkout` (revision 74) overrides `git.archive_deletes_checkout`: true hides the worktrees
   * and keeps their checkouts, false deletes them, the hidden ones too. Absent, the setting decides
   * for the live ones and hidden ones stay. The repository's own folder is never touched.
   */
  "workspace.remove": [{ workspace_id: string; force?: boolean; keep_checkout?: boolean }, WorkspaceRemoved];
  "workspace.group_create": [{ name: string }, WorkspaceGroup];
  "workspace.group_rename": [{ group_id: string; name: string }, WorkspaceGroup];
  "workspace.group_delete": [{ group_id: string }, Record<string, never>];
  "workspace.layout_set": [{ entries: LayoutEntryInput[] }, Record<string, never>];
  /**
   * After its pull request `number` merged, move the worktree in place to a
   * new branch from the PR's base (capability `workspace.continue`).
   */
  "workspace.continue": [{ workspace_id: string; number: number }, WorkspaceInfo];
  /**
   * Send session `session_id` the Host's own turn asking its agent to resolve
   * the worktree's conflicts with its base (capability
   * `workspace.resolve_conflicts`). Answers with the conflicts it was sent for.
   */
  "workspace.resolve_conflicts": [
    { workspace_id: string; session_id: string; strategy?: ResolveStrategy },
    ResolveStarted,
  ];
  /**
   * `agent` runs that agent's CLI in place of a shell (Claude Code and Codex;
   * capability `terminal.agent`). `command`, a slash command, runs in it;
   * one the CLI does not show back (it is asking something first) is not
   * entered.
   */
  "terminal.spawn": [
    { workspace_id: string; shell?: string; agent?: AgentType; command?: string },
    { terminal_id: string },
  ];
  "terminal.write": [{ terminal_id: string; data: string }, Record<string, never>];
  "terminal.resize": [{ terminal_id: string; cols: number; rows: number }, Record<string, never>];
  "terminal.kill": [{ terminal_id: string }, Record<string, never>];
  /**
   * A new title, trimmed, 1 to 64 characters on one line (capability
   * `terminal.rename`). A script's terminal (`Setup`, `Run`) keeps its title,
   * and no other takes one of those.
   */
  "terminal.rename": [{ terminal_id: string; title: string }, { title: string }];
  "terminal.list": [Record<string, never>, TerminalInfo[]];
  "terminal.snapshot": [{ terminal_id: string }, TerminalSnapshot];
  "session.start": [
    {
      /** Absent: a free session with no workspace (capability `session.free`). */
      workspace_id?: string;
      agent: AgentType;
      blocks: PromptBlock[];
      client_message_id?: string;
      options?: OptionsRequest;
      /**
       * A free session only: the draft its first message's attachments were uploaded to. The
       * session runs in that draft's folder; `invalid_input` with a `workspace_id`.
       */
      draft_id?: string;
    },
    { session_id: string },
  ];
  "session.send": [
    { session_id: string; blocks: PromptBlock[]; client_message_id?: string },
    { session_id: string },
  ];
  "session.cancel": [{ session_id: string }, Record<string, never>];
  "session.stop": [{ session_id: string }, Record<string, never>];
  "session.delete": [{ session_id: string }, Record<string, never>];
  "session.options": [{ session_id: string }, { session_id: string; options: SessionOptions }];
  "session.set_options": [
    { session_id: string } & OptionsRequest,
    { session_id: string; options: SessionOptions },
  ];
  "session.respond": [
    { session_id: string; request_id: string } & RequestAnswer,
    /** `session_id`: the new session a plan was handed off to. */
    { session_id?: string },
  ];
  "session.list": [{ workspace_id: string }, SessionSummary[]];
  "session.history": [{ session_id: string }, SessionHistory];
  /**
   * Run the turn that could not reach its server again in the same chat.
   * Capability `session.retry`. `nothing_to_retry` when no such turn is saved.
   */
  "session.retry": [{ session_id: string }, { session_id: string }];
  /**
   * Retry in a new chat that starts with a summary of the earlier one.
   * `session_id` is the NEW session. Capability `session.retry`.
   */
  "session.retry_in_new_chat": [{ session_id: string }, { session_id: string }];
  /**
   * Start a new session, with `agent` (the session's own when absent), that
   * finishes this session's newest plan. `session_id` is the NEW session.
   * Capability `session.continue_plan`. `nothing_to_continue` when there is
   * no plan to carry on.
   */
  "session.continue_plan": [{ session_id: string; agent?: AgentType }, { session_id: string; plan_id: string }];
  /**
   * Start a new session from a turn with `fork_targets`, leaving this session
   * as it was. `session_id` is the NEW session. Capability `session.fork`.
   * `fork_unavailable` when the turn can't be forked to `target` now.
   * `workspace_id` names the worktree of target `worktree` (a free session's
   * last exchange; capability `session.free`) and is given for no other
   * target.
   */
  "session.fork": [
    { session_id: string; turn_id: string; target: ForkTarget; workspace_id?: string },
    { session_id: string; workspace_id: string },
  ];
  /**
   * Take a fork's waiting transcript back: the session starts without it.
   * Capability `session.transcript_remove`.
   */
  "session.transcript_remove": [{ session_id: string }, Record<string, never>];
  /**
   * Move a fork to another agent before its first message, with `options` as
   * `session.start` takes them. Capability `session.set_agent`. `agent_fixed`
   * once the session's agent has started, or for a session that is not a fork.
   */
  "session.set_agent": [
    { session_id: string; agent: AgentType; options?: OptionsRequest },
    { session_id: string; options: SessionOptions },
  ];
  /**
   * Send now when the agent is idle and nothing is queued, else queue behind
   * what is. The Host sends the next one when a turn ends normally; a stopped
   * or failed turn holds the queue. Capability `session.follow_ups`.
   *
   * `steer` puts it into the running turn instead when the agent can take a
   * message mid-turn; otherwise it goes the usual way. Capability
   * `session.steer`.
   */
  "session.follow_up": [
    { session_id: string; blocks: PromptBlock[]; client_message_id?: string; steer?: boolean },
    { outcome: FollowUpOutcome },
  ];
  /** Replace a queued follow-up's text. `not_found` once it has gone out. */
  "session.follow_up_edit": [{ session_id: string; follow_up_id: string; text: string }, Record<string, never>];
  /** Drop a queued follow-up; one already gone is not an error. */
  "session.follow_up_remove": [{ session_id: string; follow_up_id: string }, Record<string, never>];
  /** Send a queued follow-up now when idle (resuming a held queue), else move it first. */
  "session.follow_up_send": [{ session_id: string; follow_up_id: string }, { outcome: FollowUpOutcome }];
  /** Connectors to outside MCP servers, oldest first (revision 46). */
  "connector.list": [Record<string, never>, { connectors: Connector[] }];
  /**
   * Add a remote server, keep its key in the keychain, and connect at once.
   * A first validation that fails keeps the connector as `error`, with
   * `validation_error`. Only on the Host itself (`permission_denied`). With
   * `catalog_id` or `registry` (revision 61) the Host fills in the address and
   * sign-in itself; any of the form's fields beside either is `invalid_input`.
   */
  "connector.create": [
    NewConnector | NewCatalogConnector | NewRegistryConnector | NewPackageConnector,
    { connector: Connector; validation_error: { code: string; message: string } | null },
  ];
  /**
   * Look a package up in npm or PyPI (revision 62, capability
   * `connector.stdio`): the exact version a form would add (the latest when
   * none is named) and the commands it offers. Hashes stay in the Host.
   * `not_found`, `package_unsupported` or `package_unavailable` when it can't.
   */
  "connector.package.resolve": [
    { type: "npm" | "pypi"; name: string; version?: string },
    { package: PackageRef; bins: string[]; description: string | null },
  ];
  /**
   * Replace a local connector's approved folders (revision 62): a slot left
   * out, or sent with no `path`, is no longer approved. A folder that holds
   * keys or system files, or is the home folder, is `invalid_input` with the
   * reason. Validate the connector afterwards to start it. Only on the Host itself.
   */
  "connector.folders.set": [{ connector_id: string; folders: FolderChoice[] }, { connector: Connector }];
  /**
   * Let a local connector's server reach `origin` (a `blocked_hosts` row),
   * from its next connection on (revision 62). Only on the Host itself.
   */
  "connector.endpoint.allow": [{ connector_id: string; origin: string }, { connector: Connector }];
  /** Take back an origin `connector.endpoint.allow` allowed (revision 62). Only on the Host itself. */
  "connector.endpoint.remove": [{ connector_id: string; origin: string }, { connector: Connector }];
  /** Node and uv as local connectors run on them (revision 62). Paired devices may ask. */
  "connector.runtime.status": [
    Record<string, never>,
    { supported: boolean; reason: string | null; node: RuntimeState; uv: RuntimeState },
  ];
  /**
   * Download Zwiim's own pinned Node or uv, or continue a `paused` download
   * (revision 62). Answers at once; progress and the end are
   * `connector.runtime.updated` events. Only on the Host itself.
   */
  "connector.runtime.install": [{ runtime: RuntimeName }, { runtime: RuntimeName; state: RuntimeState }];
  /** The built-in services, in the order to show them (revision 61, capability `connector.catalog`). */
  "connector.catalog.list": [Record<string, never>, { entries: CatalogEntry[] }];
  /**
   * Search the official MCP Registry from the Host (revision 61, capability
   * `connector.registry`): the latest version of each match, `next_cursor` for
   * more. A Registry that can't be reached or answers badly is
   * `registry_unavailable`. Paired devices may search.
   */
  "connector.registry.search": [
    { query: string; cursor?: string },
    { entries: RegistryEntry[]; next_cursor: string | null },
  ];
  /**
   * The MCP servers in the Host user's agents' settings, and why each that
   * can't be imported can't (revision 61, capability `connector.import`).
   * `warnings` name an agent whose settings couldn't be read. Only on the
   * Host itself (`permission_denied`).
   */
  "connector.import.scan": [
    Record<string, never>,
    { servers: ImportCandidate[]; warnings: { agent: string; message: string }[] },
  ];
  /**
   * Add the servers `connector.import.scan` found, by `key` (revision 61). Each
   * is independent: one that fails has `error` and the rest go on. With
   * `remove_from_agents` the server is then taken out of the settings of each
   * agent that had it. Only on the Host itself (`permission_denied`).
   */
  "connector.import.apply": [
    { imports: ImportItem[] },
    { results: ImportResult[] },
  ];
  /** Connect afresh and list the server's tools. */
  "connector.validate": [{ connector_id: string }, { connector: Connector; changes: ConnectorToolChanges }];
  /**
   * Replace a wrong, expired or rotated key on the same connector and
   * connect again; answers like `connector.create`. `field` names one of a
   * local connector's `local.keys` to replace and leave the others; without
   * it, the connector's one key. Only on the Host itself.
   */
  "connector.set_secret": [
    { connector_id: string; secret: string; field?: string },
    { connector: Connector; validation_error: { code: string; message: string } | null },
  ];
  /** Unusable at once; still `revoking` while the keychain is locked, and calling again retries. */
  "connector.revoke": [{ connector_id: string }, { connector: Connector }];
  /** What the server listed at the last validation, by name. */
  "connector.tools": [{ connector_id: string }, { tools: ConnectorTool[] }];
  /** The connector's grants (revision 47). */
  "connector.grant.list": [{ connector_id: string }, { grants: ConnectorGrant[] }];
  /**
   * Grant the connector to a scope, or change that scope's grant (its rows
   * kept). A workspace must be a root workspace. Only on the Host itself.
   */
  "connector.grant.set": [
    {
      connector_id: string;
      workspace_id?: string;
      agent?: AgentType;
      default_policy: "ask" | "deny";
      new_tools: "ask" | "deny";
    },
    { grant: ConnectorGrant },
  ];
  "connector.grant.remove": [{ grant_id: number }, Record<string, never>];
  /** Set one tool's row; `null` removes it. `allow` holds for the tool as listed now. */
  "connector.tool_policy.set": [
    { grant_id: number; tool: string; policy: "allow" | "ask" | "deny" | null },
    { grant: ConnectorGrant },
  ];
  /** Allow every tool listed now, each as it is now; denied tools stay denied. */
  "connector.grant.allow_all": [{ grant_id: number }, { grant: ConnectorGrant }];
  "connector.executions": [
    { connector_id: string; cursor?: string; limit?: number },
    { executions: ConnectorExecution[]; next_cursor: string | null },
  ];
  /** An MCP App shown in a chat, to draw again (revision 63); `not_found` once it is gone. */
  "connector.ui.open": [{ instance_id: string }, ConnectorUiOpened];
  /** An Agent UI surface, as the agent last set it (revision 64); `not_found` once it is gone. */
  "agent_ui.open": [{ session_id: string; surface_id: string }, AgentUiOpened];
  /** A click on a surface's button, sent to the session's agent as a message (revision 64). */
  "agent_ui.action": [
    {
      session_id: string;
      surface_id: string;
      name: string;
      context: Record<string, unknown>;
      user_message?: string;
    },
    Record<string, never>,
  ];
  /**
   * An MCP App's `tools/call` or `resources/read` to its own connector (revision 63); `result` is
   * MCP's answer. A tool call is decided as agents' calls are, by the chat's running session
   * (`session_not_live` without one), and only for tools shared with apps.
   */
  "connector.ui.call": [
    { instance_id: string; method: "tools/call" | "resources/read"; params: Record<string, unknown> },
    { result: Record<string, unknown> },
  ];
  /**
   * Turn one tool on or off for agents (revision 50). Turning one on that
   * doesn't fit in what the limit leaves is `over_budget`. Only on the Host itself.
   */
  "connector.tool.set_enabled": [
    { connector_id: string; tool: string; enabled: boolean },
    { connector: Connector; tools: ConnectorTool[] },
  ];
  /**
   * Set a connector's tool limit, 1,000 to 10,000 (revision 50); below what
   * is on is `over_budget`. Only on the Host itself.
   */
  "connector.tool_budget.set": [{ connector_id: string; tool_budget: number }, { connector: Connector }];
  /**
   * Turn a whole connector on or off for agents (revision 51). Off keeps its
   * key, tools and grants. Only on the Host itself.
   */
  "connector.set_enabled": [{ connector_id: string; enabled: boolean }, { connector: Connector }];
  /**
   * Start a connector's browser sign-in (revision 60, capability
   * `connector.sign_in`): show `origins`, then open `authorize_url` on the
   * Host's computer. The connector goes `active`, or its `error` says why
   * not (watch `connector.updated`). `client` is for `oauth_client_needed`.
   * A connector with `auth: "none"` and status `needs_reauth` (its service
   * asked for a sign-in) signs in too, and becomes an `oauth` connector when
   * the browser has answered, keeping its id, grants and tool policies; a
   * connector that takes a key is `invalid_input`. Starting again ends the
   * earlier sign-in. Only on the Host itself.
   */
  "connector.sign_in.start": [
    { connector_id: string; client?: { client_id: string; client_secret?: string } },
    { authorize_url: string; issuer: string; origins: string[]; expires_at: string },
  ];
  /** End the sign-in waiting for a browser. Only on the Host itself. */
  "connector.sign_in.cancel": [{ connector_id: string }, Record<string, never>];
  /**
   * The Host's playbooks (revision 40, capability `playbooks`). Off unless
   * `playbooks.enabled` is on in Settings > Labs; then `playbooks_disabled`.
   */
  "playbook.list": [Record<string, never>, PlaybookSummary[]];
  /** One playbook's summary and current text. `not_found` when gone. */
  "playbook.get": [{ playbook_id: string }, PlaybookDetail];
  /**
   * A new playbook from valid text, named by its `name:`, at version 1
   * (revision 41). `playbook_invalid` (line-anchored details) when invalid.
   */
  "playbook.create": [{ source: string }, { playbook: PlaybookSummary }];
  /** Replace the text: one new version. A running run keeps the one it pinned. */
  "playbook.save": [{ playbook_id: string; source: string }, { playbook: PlaybookSummary }];
  /** The playbook's file inputs: stored copies and older `path:` ones (revision 45). */
  "playbook.inputs": [{ playbook_id: string }, { files: PlaybookFile[]; facts: PlaybookFact[]; check: PlaybookCheck }];
  /** Set the text that shows a send worked; null for the agent to judge. A new version. */
  "playbook.check.set": [{ playbook_id: string; text: string | null }, { playbook: PlaybookSummary }];
  /** Add or change a fact input: a new version. `invalid_input` for a file input's name. */
  "playbook.input.set_fact": [
    { playbook_id: string; input_name: string; value: string },
    { playbook: PlaybookSummary },
  ];
  /**
   * Copy a file on the Host's computer in as input `input_name`, adding or
   * replacing it: a new version. `file_too_large` over 50 MB, `file_not_found`.
   */
  "playbook.file.set": [
    { playbook_id: string; input_name: string; path: string },
    { playbook: PlaybookSummary; file: StoredPlaybookFile },
  ];
  /** Drop a file input: a new version. `input_in_use` while a step names it. */
  "playbook.file.remove": [{ playbook_id: string; input_name: string }, { playbook: PlaybookSummary }];
  /**
   * A new playbook from a reviewed recording draft; its files are copied in.
   * `invalid_input` ("Choose which step sends.", "Pick the file for X."),
   * `file_too_large`, `file_not_found` (revision 45).
   */
  "playbook.create_from_draft": [{ draft: PlaybookDraft }, { playbook: PlaybookSummary }];
  /**
   * Start a run. In 1a-i `trigger` is `mac` (or absent); `phone` and
   * `schedule` are `run_start_requires_mac`. `item_limit: 1` is "Try on one
   * item". `run_active` (details `{ run_id }`) while one is active;
   * `site_risk_not_accepted` (details `{ sites }`) until `site.risk_accept`
   * for each of the playbook's sites.
   */
  "run.start": [
    { playbook_id: string; trigger?: RunTrigger; item_limit?: number },
    { run_id: string },
  ];
  /**
   * "Try on one item": a run with item limit 1, show-me on, under all the
   * normal rules; the ledger is touched only if the item goes out.
   */
  "run.try": [{ playbook_id: string }, { run_id: string }];
  "run.get": [{ run_id: string }, RunSummary];
  /** One page of the run's items, oldest first; follow `next_cursor`. */
  "run.items": [{ run_id: string; cursor?: string; limit?: number }, ItemPage];
  "run.list": [{ playbook_id?: string; cursor?: string; limit?: number }, RunPage];
  /** Idempotent: pausing a paused run returns it unchanged. */
  "run.pause": [{ run_id: string }, RunSummary];
  /** Idempotent like pause: a running run answers as it is. `run_not_paused` for a run neither paused nor running. */
  "run.resume": [{ run_id: string }, RunSummary];
  /** Cancel parked approvals; their items end `stopped`. Idempotent once stopped. */
  "run.stop": [{ run_id: string }, RunSummary];
  /** Approve (Send) a pending approval; first answer wins. `approval_not_pending` + `details.state` otherwise. `edits` (edit then send) replaces declared text fields; the approval binds to the edited content. An edit to an undeclared or non-text field is `invalid_input`. */
  "run.approve": [
    { approval_id: string; edits?: { role: string; name: string; text: string }[] },
    { approval_id: string; state: string },
  ];
  /** Skip a pending item; it ends `skipped` (`approval_rejected`). */
  "run.reject": [{ approval_id: string }, { approval_id: string; state: string }];
  /** Answer the question an item waits on; saved for the site, and the item is requeued. `no_open_question` when it waits on none (revision 42). */
  "run.answer": [{ item_id: string; answer: string }, { item_id: string; requeued: boolean }];
  /** Settle an item waiting on the person (spec 8.9): `sent` ends it done, `not_sent` requeues it (keys released), `skip` skips it. `sent` for an item nothing went out for is `invalid_input`; `item_not_waiting` once settled (revision 44). */
  "run.resolve": [{ item_id: string; choice: RunResolveChoice }, { item_id: string; status: ItemStatus }];
  /** Every site the Host knows for `account` (default `main`). */
  "site.list": [{ account?: string }, SiteSummary[]];
  /** Pause a (site, account) for every playbook, with a cause. */
  "site.pause": [{ site: string; account?: string; cause: SitePauseCause }, { paused: true }];
  /** Clear a pause. `site_not_paused` when it was not paused. */
  "site.resume": [{ site: string; account?: string }, { resumed: true }];
  /** Record the person's acceptance of the site's automation risk (spec 14.5). */
  "site.risk_accept": [{ site: string; account?: string }, { accepted: true }];
  /** Today's cap use per action kind for one (site, account). */
  "site.usage": [{ site: string; account?: string; day?: string }, SiteUsage];
  /** The Host's settings. Capability `settings`. */
  "settings.get": [Record<string, never>, HostSettings];
  /**
   * Set settings (a value) or clear them (null); others are left alone.
   * `invalid_input` for an unknown key or a value it cannot hold, and then
   * nothing is written. Capability `settings`.
   */
  "settings.update": [HostSettings, HostSettings];
  /**
   * The settings of a workspace's repository: its own for a repository, the
   * one it was made from for a worktree. Capability `repository.settings`.
   */
  "repository.settings.get": [{ workspace_id: string }, RepositorySettings];
  /**
   * Set (a value) or clear (null) settings of a workspace's repository, as
   * `settings.update` does. Capability `repository.settings`.
   */
  "repository.settings.update": [{ workspace_id: string } & RepositorySettings, RepositorySettings];
  /**
   * Fill the repository's unset scripts from its Conductor settings. `imported`
   * is the keys it set; `not_found` when it has none. Capability
   * `repository.settings_import`.
   */
  "repository.settings.import": [
    { workspace_id: string },
    RepositorySettings & { imported: RepositorySettingKey[] },
  ];
  /**
   * Run a worktree's repository script now, in a new terminal titled `Setup`
   * or `Run` that replaces its live one of that title. `script_not_set` when
   * the repository has none; `root_workspace` in a repository folder.
   * Capability `workspace.run_script`.
   */
  "workspace.run_script": [{ workspace_id: string; script: RepositoryScript }, { terminal_id: string }];
  /**
   * Where to open a worktree's servers, the default first: the repository's
   * `preview.urls` with the worktree's ports in them, else the servers its
   * terminals printed that still answer, newest first. URLs are the Host's
   * own (`localhost`), for a client on its machine. `root_workspace` in a
   * repository folder. Capability `workspace.previews`.
   */
  "workspace.previews": [{ workspace_id: string }, { previews: Preview[] }];
  /**
   * Take a session back to before user turn `turn_id`. `files` restores the
   * workspace files and staged changes the turn started with (HEAD and
   * ignored files are never touched). `chat` takes the conversation back to
   * the agent reply before the turn, keeping the `session_id` (capability
   * `session.revert.chat`; a first turn has no reply before it and is
   * `checkpoint_unavailable`). With both, files are restored first. Capability
   * `session.revert`.
   */
  "session.revert": [
    { session_id: string; turn_id: string; files: boolean; chat: boolean },
    SessionRevertResult,
  ];
  /** Local host authority only, like `device.list` / `device.revoke` and `host.claim`. */
  "device.pair_invite": [Record<string, never>, KeyPairingInvitation];
  /** Unauthenticated: the one-time `code` authorizes it. */
  "device.pair": [
    { code: string; device_id: string; device_name?: string; device_pubkey: string },
    { host_id: string; device_id: string },
  ];
  "device.list": [Record<string, never>, { devices: DeviceInfo[] }];
  "device.revoke": [{ device_id: string }, Record<string, never>];
  /** Revision 67, host only: devices waiting for the owner's Allow, oldest first. */
  "device.pair_requests": [Record<string, never>, { requests: PairRequest[] }];
  /** Revision 67, host only: Allow or Deny a waiting device. */
  "device.pair_answer": [{ request_id: string; allow: boolean }, Record<string, never>];
  /** Local host authority only: what a trusted device may do with the Host browser. */
  "device.update": [{ device_id: string; browser_access: BrowserAccess }, Record<string, never>];
  /** Local host authority only: enroll this host with a Zwiim Cloud. */
  "cloud.enroll": [
    { cloud_url: string; enrollment_token: string; name?: string },
    CloudStatus,
  ];
  /** Local host authority only. */
  "cloud.status": [Record<string, never>, CloudStatus];
  /** Local host authority only. */
  "lan.status": [Record<string, never>, LanStatus];
  /** Local host authority only. Idempotent: sets, never toggles. */
  "lan.set": [{ enabled: boolean }, LanStatus];
  /** Local host authority only. */
  "host.keep_awake.status": [Record<string, never>, KeepAwakeStatus];
  /** Local host authority only. Idempotent: sets, never toggles. */
  "host.keep_awake.set": [Partial<{ mode: KeepAwakeMode; on_battery: boolean; lid_closed: boolean }>, KeepAwakeStatus];
  /** The user's instructions for their agents. Applies to new sessions, and to open ones after a few idle minutes. */
  "host.instructions": [Record<string, never>, UserInstructions];
  /** Idempotent: sets one scope's texts, never appends. */
  "host.instructions.set": [InstructionsChange, UserInstructions];
  /** Tabs in each owner's order, only `session_id`'s when given (capability `browser`, local authority). */
  "browser.tabs.list": [{ session_id?: string }, { tabs: BrowserTab[]; engine: BrowserEngine }];
  /** Open a tab, blank without `url`. Starts the engine; `not_found` for a session that is gone. */
  "browser.tab.open": [{ owner: BrowserTabOwner; url?: string }, BrowserTab];
  "browser.tab.close": [{ tab_id: string }, Record<string, never>];
  /** Go to `url`, or `back`, `forward`, `reload` or `stop`. A discarded tab loads again. */
  "browser.tab.navigate": [
    { tab_id: string } & ({ url: string } | { action: "back" | "forward" | "reload" | "stop" }),
    BrowserTab,
  ];
  /**
   * Highlight `query` (up to 200 characters, any case) and go to its next
   * match, or the one before; an empty query clears it. `current` counts from
   * 1, 0 with no match. `page_not_ready` while the page loads.
   */
  "browser.tab.find": [
    { tab_id: string; query: string; backwards?: boolean },
    { matches: number; current: number },
  ];
  /** Save the page as a PDF in the tab's downloads folder; the file's name. */
  "browser.tab.print": [{ tab_id: string }, { name: string }];
  /** The finished files in the tab's downloads folder, newest first (revision 68). `tab_not_found`. */
  "browser.downloads.list": [{ tab_id: string }, BrowserDownloads];
  /** Clear the browser profile the tab uses (revision 68); the Mac only. `tab_not_found`, `permission_denied`. */
  "browser.profile.clear": [{ tab_id: string; scope: BrowserClearScope }, BrowserCleared];
  /**
   * Open a clean window to sign in to the tab's site, for the shared profile (revision 68); the Mac only. It opens in
   * the person's Chromium browser when they have one (else Chrome for Testing), on a profile of its own.
   * It finishes by itself once the site's login cookie appears (or on Done, or quitting it), moves its cookies into
   * the shared profile and reloads the tab; the browser carries on meanwhile. Called off after 15 minutes.
   * `no_site` for a tab on no site, `signin_unsupported` for a workspace's own profile.
   */
  "browser.signin.open": [{ tab_id: string }, Record<string, never>];
  /** The person signed in: quit the sign-in window and bring its sign-in in (revision 68); the Mac only. */
  "browser.signin.done": [Record<string, never>, Record<string, never>];
  /** Close the sign-in window, taking nothing from it (revision 68); the Mac only. */
  "browser.signin.cancel": [Record<string, never>, Record<string, never>];
  /** Reload a session's tab whenever files in its worktree change, or stop; the tab. */
  "browser.tab.reload_on_save": [{ tab_id: string; on: boolean }, BrowserTab];
  "browser.tab.preview": [{ tab_id: string; preview: BrowserPreviewId | null }, BrowserTab];
  /** Let the person point at an element; the outcome arrives as `browser.tab.picked`. */
  "browser.tab.pick": [{ tab_id: string }, Record<string, never>];
  /** Call the tab's pick off; it ends with a `browser.tab.picked` without a pick. */
  "browser.tab.pick_cancel": [{ tab_id: string }, Record<string, never>];
  /**
   * Record what the person does in a tab of their own (revision 45); each
   * step arrives as `browser.tab.recorded`. `not_personal`, `already_recording`.
   */
  "browser.record.start": [{ tab_id: string }, Record<string, never>];
  /** End the tab's recording and return it. `not_recording`. */
  "browser.record.stop": [{ tab_id: string }, { recording: Recording; draft: PlaybookDraft }];
  /**
   * Drop files on the page at `(x, y)` in its CSS pixels, as the person
   * dragging them there: workspace files by relative path, or files uploaded
   * with `attachments.upload` by id. A session's tab takes files from its
   * own workspace only.
   */
  "browser.tab.drop": [
    {
      tab_id: string;
      x: number;
      y: number;
      workspace_id: string;
      paths?: string[];
      attachment_ids?: string[];
    },
    Record<string, never>,
  ];
  /** Clear an engine failure, `crash_loop` too, so the next tab starts it again. */
  "browser.engine.reset": [Record<string, never>, { engine: BrowserEngine }];
  /**
   * A stream of the tab at `viewport`, for one viewer to open at
   * `/zwiim/v1/browser/stream/<stream_id>` within 30 s. Loads a discarded tab.
   */
  "browser.view.open": [{ tab_id: string; viewport: BrowserViewport }, { stream_id: string }];
  /** End the stream and its socket. */
  "browser.view.close": [{ stream_id: string }, Record<string, never>];
  /** Answer what a tab waits on; a later answer is `request_not_found`. */
  "browser.ui.answer": [{ request_id: string; answer: BrowserUiAnswer }, Record<string, never>];
  /**
   * Where browser downloads go: null is the default, each session's
   * `<worktree>/.zwiim/browser/<id>/` (removed with the session); a chosen
   * `root` holds `<root>/zwiim/<repo>/downloads/`. The person's tabs save to `~/Downloads`.
   */
  "browser.downloads.location": [Record<string, never>, { root: string | null }];
  /** Choose the root folder (an existing absolute folder on the Host), or null for the default. */
  "browser.downloads.set_location": [{ root: string | null }, { root: string | null }];
  /** The session's strict site list; empty for none. */
  "browser.sites.get": [{ session_id: string }, { sites: string[] }];
  /**
   * Keep the session's agent to these sites (`example.com`, `*.example.com`,
   * `localhost:3000`, or pasted addresses; at most 100) and its own dev
   * servers; empty lets it open any. Returns them as kept; a bad one is `invalid_site`.
   */
  "browser.sites.set": [{ session_id: string; sites: string[] }, { sites: string[] }];
  /**
   * The sites the session's browser holds cookies for or has open now, and
   * those its workspace's saved login keeps. Cookies and storage never leave the Host.
   */
  "browser.login.get": [{ session_id: string }, BrowserLoginSites];
  /**
   * Keep the session's cookies and `localStorage` for these sites (1 to 100)
   * as its workspace's login, which the workspace's new sessions start from;
   * `nothing_to_save` when it holds neither for them. Returns the sites kept.
   */
  "browser.login.save": [{ session_id: string; sites: string[] }, { saved: string[] }];
  /** Drop these sites from the workspace's login, or all of it without `sites`. Returns the sites kept. */
  "browser.login.forget": [{ session_id: string; sites?: string[] }, { saved: string[] }];
  /** What the session's agent did in its browser, newest first: at most `limit` (50; 200 at most), older than step `before`. */
  "browser.timeline.list": [{ session_id: string; before?: number; limit?: number }, { steps: BrowserStep[] }];
  /** Step `seq`'s picture as base64 JPEG; `not_found` once trimmed. */
  "browser.timeline.image": [{ session_id: string; seq: number }, { jpeg: string }];
}

/** One recorded step of an agent in its browser. */
export interface BrowserStep {
  /** From 1, per session, never reused. */
  seq: number;
  /** Unix milliseconds. */
  at: number;
  tab_id: string;
  /** What the agent did: "Clicked", "Opened https://…". Typed text is never kept. */
  action: string;
  /** The page the step left the tab on. */
  url: string;
  bytes: number;
}

/** A finished file in a browser tab's downloads folder. */
export interface BrowserDownload {
  name: string;
  /** Bytes. */
  size: number;
  /** Last changed, in ms since the epoch. */
  modified_ms: number;
}

/** What `browser.profile.clear` clears: Google's cookies only, or every cookie, the cache and the open sites' storage. */
export type BrowserClearScope = "all" | "google";

/** `browser.profile.clear` (revision 68). */
export interface BrowserCleared {
  /** Cookies removed. */
  cookies: number;
  /** The shared profile (every workspace's and the person's), not a workspace's own. */
  shared: boolean;
}

/** `browser.downloads.list` (revision 68). */
export interface BrowserDownloads {
  /** The folder's path on the Host; empty for a paired device, or a tab with nowhere to save. */
  folder: string;
  /** Newest first, at most 100. */
  files: BrowserDownload[];
}

/** `browser.login.get`: sites by name, such as `app.example.com`. */
export interface BrowserLoginSites {
  available: string[];
  saved: string[];
}

export type OpName = keyof Operations;
export type OpParams<O extends OpName> = Operations[O][0];
export type OpResult<O extends OpName> = Operations[O][1];

/**
 * Operations whose effect is not safe to repeat. A dropped connection during
 * one of these leaves the outcome unknown; the SDK never retries them.
 */
export const MUTATING_OPS: ReadonlySet<OpName> = new Set<OpName>([
  "host.claim",
  "host.update.apply",
  "git.commit",
  "git.discard",
  "review.keep",
  "review.undo",
  "review.put_back",
  "git.pr_merge",
  "git.pr_auto_merge",
  "git.push",
  "session.set_options",
  "workspace.add",
  "workspace.create_folder",
  "workspace.create_worktree",
  "attachments.upload",
  "files.write",
  "files.create",
  "files.rename",
  "files.delete",
  "workspace.remove_worktree",
  "workspace.restore_worktree",
  "workspace.remove",
  "workspace.group_create",
  "workspace.group_rename",
  "workspace.group_delete",
  "workspace.layout_set",
  "workspace.continue",
  "workspace.resolve_conflicts",
  "terminal.spawn",
  "workspace.run_script",
  "terminal.write",
  "terminal.resize",
  "terminal.kill",
  "terminal.rename",
  "browser.tab.open",
  "browser.tab.close",
  "browser.tab.navigate",
  "browser.tab.find",
  "browser.tab.print",
  "browser.profile.clear",
  "browser.signin.open",
  "browser.signin.done",
  "browser.signin.cancel",
  "browser.tab.drop",
  "browser.record.start",
  "browser.record.stop",
  "browser.engine.reset",
  "browser.view.open",
  "browser.ui.answer",
  "browser.downloads.set_location",
  "browser.sites.set",
  "browser.login.save",
  "browser.login.forget",
  "session.start",
  "session.send",
  "session.cancel",
  "session.stop",
  "session.delete",
  "session.revert",
  "session.retry",
  "session.retry_in_new_chat",
  "session.continue_plan",
  "session.fork",
  "session.transcript_remove",
  "session.set_agent",
  "session.follow_up",
  "session.follow_up_send",
  "session.respond",
  "device.pair",
  "device.revoke",
  "device.pair_answer",
  "cloud.enroll",
  "workspace.clone",
  "workspace.clone_cancel",
  "github.sign_in",
  "github.cancel_sign_in",
  "connector.create",
  "connector.validate",
  "connector.set_secret",
  "connector.revoke",
  "connector.grant.set",
  "connector.grant.remove",
  "connector.tool_policy.set",
  "connector.grant.allow_all",
  "connector.tool.set_enabled",
  "connector.tool_budget.set",
  "connector.folders.set",
  "connector.endpoint.allow",
  "connector.endpoint.remove",
  "connector.runtime.install",
  "connector.set_enabled",
  "connector.sign_in.start",
  "connector.sign_in.cancel",
  "connector.import.apply",
  "agent.add_from_registry",
  "agent.save_custom",
  "agent.remove_custom",
  "agent.remove_download",
  "playbook.create",
  "playbook.save",
  "playbook.file.set",
  "playbook.file.remove",
  "playbook.input.set_fact",
  "playbook.check.set",
  "playbook.create_from_draft",
  "run.start",
  "run.try",
  "run.pause",
  "run.resume",
  "run.stop",
  "run.approve",
  "run.reject",
  "run.answer",
  "run.resolve",
  "site.pause",
  "site.resume",
  "site.risk_accept",
]);
