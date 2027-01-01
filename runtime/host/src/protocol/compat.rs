//! Client ↔ Host compatibility, carried by `host.hello`.
//!
//! Compatibility is never "same version". The Host speaks protocol
//! `zwiim/<major>` at an integer **revision**, bumped by every additive,
//! client-visible change, and serves clients down to `MIN_CLIENT_REVISION`.
//! Optional features are named **capabilities**: a client that misses one
//! is limited, not broken. The SDK makes the final call (`compat.ts`); the
//! Host's own verdict here only covers what it alone knows, its minimum.
//!
//! The hello body is the one request the Host reads leniently: a future
//! client must always be able to introduce itself, so unknown or malformed
//! fields never fail the handshake.

use serde::{Deserialize, Serialize};

/// Protocol revision this Host speaks. Bump on every additive change a
/// client can observe (new operation, event, field or capability).
///
/// Revision 2 (`session.revert`): the `session.revert` operation puts a
/// session's workspace files and staged changes back to what a user turn
/// started with (`files`; HEAD and ignored files are never touched). It is
/// refused with `turn_in_progress`, `workspace_busy` or
/// `checkpoint_unavailable`, and its result reports `files_restored`,
/// `chat_rewound` and `head_moved`. User turns in `session.history` carry
/// `revertible`. Older clients never call the operation and ignore the field.
///
/// Revision 3 (`session.revert.chat`): `session.revert` with `chat` also takes
/// the conversation back to the agent reply before the turn, keeping the
/// `session_id`; `chat_rewound` says whether it did. `session.options` replies
/// carry `can_rewind_chat` so a client knows in advance whether the agent can.
/// A first turn has no reply before it and is `checkpoint_unavailable`.
///
/// Revision 4 (`agent.subagents`): sub-agent work. A sub-agent's tool calls
/// carry `parent_id` (the tool call that launched it); its text and thinking
/// stream as `agent.subagent_message_delta` / `agent.subagent_thought_delta`
/// and sit in a snapshot's `live_message.subagents`, never in the reply's
/// own content, so an older client that ignores them shows the reply alone.
/// The launching tool call carries `subagent` (description, model, prompt,
/// duration), and on reload `subagent.blocks` holds what the sub-agent did.
///
/// Revision 5 (`session.background`): `session.background` events and a
/// snapshot `background` field report outstanding background tasks and when
/// the session started waiting on them; snapshots and `session.history`
/// carry `history_generation` so a client re-reads history only when it
/// changed. Older clients ignore the new event and fields.
///
/// Revision 6 (background outcome): in `session.history`, the result of a
/// launch that ran in the background carries `background`, how the task
/// ended (`completed`, `failed`, `stopped`, or null while the transcript does
/// not say), and its `output_preview` is the sub-agent's report. Older
/// clients ignore the field.
///
/// Revision 7 (sub-agent totals): a launch's `subagent` carries `tokens` and
/// `tool_uses`, what the sub-agent spent and how many tools it called, once
/// its result says so, live and in `session.history`. Older clients ignore
/// the fields.
///
/// Revision 8 (keep-awake feed): the Host feed publishes
/// `host.keep_awake_changed` with the `host.keep_awake.status` result
/// whenever it changes, and `host.snapshot` carries the latest as
/// `keep_awake`. Older clients ignore both.
///
/// Revision 9 (`github.auth`): `github.auth_status`, `github.sign_in` and
/// `github.cancel_sign_in` sign the Host's `gh` in to GitHub through GitHub's
/// device flow. Each returns the sign-in state (`signed_out`, `signing_in`
/// with the one-time `code` and the `url` to enter it at, `signed_in` with
/// the `login`, or `unavailable` when gh is missing) and, once after a failed
/// attempt, a Zwiim `error` sentence. Paired devices may call them. Older
/// clients never call the operations and keep telling the user to run
/// `gh auth login`.
///
/// Revision 10 (`subagent.started_at`): a launch's `subagent` carries
/// `started_at`, when the sub-agent started (RFC 3339, UTC): the Host's clock
/// when it first saw the launch, live, or the first entry of the sub-agent's
/// transcript in `session.history`. It is absent when the Host cannot tell.
/// A client ticks a running sub-agent's elapsed time from it. Older clients
/// ignore the field.
///
/// Revision 11 (`background.tokens`): a background task in
/// `session.background` carries `tokens` while it is a sub-agent the Host can
/// read: its context tokens so far, counted like the launch's finished
/// `subagent.tokens`. It is absent until the first reading, and the task
/// leaves the list when it finishes, so the finished total is never
/// overwritten. Older clients ignore the field.
///
/// Revision 12 (`workspace.conflicts`): the Host feed publishes
/// `workspace.conflicts_changed` with where a workspace's branch stands
/// against its base (`clean`, `conflicts` with the files a merge would
/// conflict in, or `in_progress` with the merge or rebase stopped on them),
/// or null when there is nothing to compare with; `host.snapshot` carries
/// the latest per workspace as `conflicts`. Older clients ignore both.
///
/// Revision 13 (`workspace.resolve_conflicts`): the op sends a session the
/// Host's own text asking its agent to resolve a worktree's conflicts with
/// its base (fetched first), and returns `{base, files}`. It refuses with
/// `root_workspace`, `not_found`, `turn_in_progress` or `no_conflicts`. While
/// that turn runs, `workspace.resolving_changed` names the session (null once
/// the turn ends) and `host.snapshot` carries the pairs as `resolving`.
/// Older clients ignore both.
///
/// Revision 14 (`session.retry`): a turn that failed because the agent
/// couldn't reach its server ends with `agent.error` code
/// `agent_unreachable`, and `session.history` carries it as
/// `last_error {message, code}` until another prompt goes out. While the
/// agent is retrying its connection, `session.reconnecting` reports
/// `{reconnecting}` and the session snapshot carries `reconnecting`.
/// `session.retry` sends the failed message again in the same session;
/// `session.retry_in_new_chat` sends it as the first prompt of a new session
/// in the same workspace, with the same agent and options and an
/// `earlier-chat-summary.md` attachment, and returns the new `session_id`.
/// Both refuse with `not_found`, `turn_in_progress` or `nothing_to_retry`;
/// the new-chat op also with `root_workspace`. Older clients ignore the
/// fields and show the plain error line.
///
/// Revision 15 (`host.instructions`): the user's own instructions for their
/// agents, one text for every session and one for resolving conflicts, each
/// Host-wide and per root workspace. `host.instructions` returns
/// `{host, workspaces}`; `host.instructions.set {scope: "host" | "workspace",
/// workspace_id?, general?, resolve_conflicts?}` replaces one scope's texts
/// and returns the same shape. It refuses with `too_large` (a text over
/// 8 KiB), `not_found` (no such root workspace) or `invalid_input`. A
/// worktree uses its root's texts. New and resumed sessions get them; older
/// clients simply don't offer the editor.
///
/// Revision 16 (`settings`): `settings.get` returns the Host's settings as
/// `{values}` (every key, `null` when unset); `settings.update` takes
/// `{values}` (a value sets a key, `null` clears it), refuses an unknown key
/// or a wrong value with `invalid_input`, and returns what `settings.get`
/// does. The keys are `defaults.agent`, `defaults.mode` and
/// `defaults.<agent>.model` / `.effort` for Claude Code and Codex
/// (revision 71: `defaults.mode` is replaced by `defaults.<agent>.mode`). Each
/// `agent.list` entry gains `default` (it is the default agent) and
/// `defaults {model, effort, mode}` (the defaults it offers), and its
/// `options` and `effort_by_model` show them current. `session.start` starts
/// with them wherever its `options` leave a field out. Older clients ignore
/// the fields and get the defaults on start all the same.
///
/// Revision 17 (`settings.git`): `settings` gains `git.branch_prefix`
/// (`github` or `custom`), `git.branch_prefix_custom` and
/// `git.delete_branch_on_remove` (a boolean). With a prefix, new worktree and
/// Continue branches are named `<prefix>/<name>`; the folder stays `<name>`.
/// `workspace.remove_worktree` returns `branch` (the branch the worktree had,
/// or `null`), `branch_deleted`, and `branch_kept_reason` when deleting was
/// asked for but its commits weren't safely on the remote. Older clients
/// ignore the fields.
///
/// Revision 18 (`settings.prompts`): `settings` gains `prompts.pull_request`
/// and `prompts.branch_name`, the user's own instructions to agents for
/// opening pull requests and naming branches (text up to 8000 bytes). They
/// join the session instructions of agent connections opened after they
/// change, in a checkout with Git. The user's general and conflict-resolving
/// instructions are `host.instructions`.
///
/// Revision 19 (`repository.settings`): `repository.settings.get` and
/// `repository.settings.update` read and change one repository's own
/// settings, by any of its workspaces: `scripts.setup`, run in a `Setup`
/// terminal when a worktree of it is created, `scripts.run`, run on asking,
/// and `scripts.archive`, run before one is removed (shell scripts up to
/// 16000 bytes); `files.copy`, the patterns of ignored files a new worktree
/// gets copies of; and `env`, variables for its worktrees' scripts,
/// terminals and agents (kept in the Host's keychain).
/// `workspace.remove_worktree` replies with `archive_script`, how it ended.
/// `workspace.run_script {workspace_id, script: "setup" | "run"}` (capability
/// `workspace.run_script`) starts a worktree's script in a terminal titled
/// `Setup` or `Run`, replacing its live one of that title, and replies
/// `{terminal_id}`; `script_not_set` when the repository has none. Clients
/// know these terminals by those titles. Each worktree gets its own block of
/// ten ports from `ZWIIM_PORT`, beside `ZWIIM_WORKSPACE_NAME`,
/// `ZWIIM_WORKSPACE_PATH`, `ZWIIM_ROOT_PATH` and `ZWIIM_BASE_BRANCH`.
/// `workspace.previews {workspace_id}` (capability `workspace.previews`)
/// replies `{previews: [{name, url}]}`, where to open a worktree's servers,
/// the default first: the repository's `preview.urls` (up to ten
/// `{url, name?}`, http(s)) with `$ZWIIM_PORT` and `$((ZWIIM_PORT + n))`
/// made the worktree's ports, or, unset, the loopback servers its terminals
/// printed that still answer, newest first.
///
/// Revision 20 (`settings.advanced`): `settings` gains `terminal.scrollback`,
/// the bytes of output each terminal keeps for `terminal.snapshot` (64 KiB to
/// 16 MiB; unset keeps 1 MiB), and `git.push_sets_upstream` (a boolean; unset
/// is on), whether a plain `git push` in a worktree's terminals, scripts and
/// agents sets the branch's upstream. `host.folders` (capability
/// `host.folders`) replies `{data, worktrees, repositories}`, the folders the
/// Host keeps its data, worktrees and clones in.
///
/// Revision 21 (`session.follow_ups`): `session.follow_up {session_id, blocks,
/// client_message_id?}` sends a prompt now when the agent is idle and nothing
/// is queued, else queues it, replying `{outcome: "sent" | "queued"}`. The
/// Host sends the first queued follow-up when a turn ends normally; a stopped
/// or failed turn holds the queue. `session.follow_up_edit {session_id,
/// follow_up_id, text}`, `session.follow_up_remove {session_id,
/// follow_up_id}` and `session.follow_up_send {session_id, follow_up_id}`
/// (send it now when idle, which resumes a held queue, else move it first;
/// replies `{outcome}`) act on one queued follow-up. Sessions gain
/// `follow_ups: [{follow_up_id, text, attachments}]`, absent when nothing is
/// queued.
///
/// Revision 22 (`session.steer`): `session.follow_up` takes `steer: true`, to
/// put the message into the agent's running turn rather than after it, and
/// can reply `{outcome: "steered"}`. An agent that cannot take a message
/// mid-turn, or one that is idle, gets it as without `steer`. A steered
/// message arrives as `agent.steered {message_id, blocks}`, shaped like
/// `agent.user_message`, while the turn it joined runs.
///
/// Revision 23 (`git.pr_auto_merge`): `git.pr_auto_merge {workspace_id,
/// number, enabled, head_sha?, method?}` turns GitHub's auto-merge on
/// (`head_sha` required; a pull request that moved since is `pr_changed`) or
/// off, replying `{number, outcome: "on" | "merged" | "off", method}`. One
/// GitHub would merge now is merged instead (`"merged"`); one behind its
/// base, conflicted or a draft is `not_mergeable`; a repository with
/// auto-merge off on GitHub is `auto_merge_disabled`. A pull request's
/// `merge` gains `auto: {method} | null`, the queued auto-merge, and
/// `auto_available`, true while it is open and waits only on required checks
/// or review.
///
/// Revision 24 (`workspace.remove`): `workspace.remove {workspace_id,
/// force?}` takes a repository off the Host: each of its worktrees is
/// archived as by `workspace.remove_worktree`, then the repository is
/// `workspace.removed`, its own folder untouched. It refuses before archiving
/// anything, with `workspace_busy` (agents running in the repository or any
/// worktree), `invalid_input` (a to-do task working in one) or, without
/// `force`, `workspace_dirty` (the worktrees' uncommitted changes added up).
/// Replies `{workspace_id, archived_worktrees}`. `workspace.add` with the
/// same folder brings it back under the same `workspace_id`, with its
/// sessions and archived worktrees.
///
/// Revision 25 (`workspace.resolve_conflicts.github`):
/// `workspace.resolve_conflicts` also starts a turn when the branch merges
/// cleanly here but GitHub reports its open pull request conflicting (an
/// unpushed resolution): the agent brings the base in and pushes. It replies
/// `{base, files: []}`.
///
/// Revision 26 (`agent.progress`): the steps an agent is working through.
/// `agent.progress {steps: [{title, status}], total, completed}`, `status`
/// one of `pending | in_progress | completed`, carries the whole list each
/// time and replaces the previous one. It comes from the agent's own plan or
/// from Zwiim's `update_progress` tool, the same shape either way. The
/// session snapshot gains `progress`, the running turn's latest list or
/// `null`. `session.history` gains `progress`, the session's newest saved
/// plan or `null`: the same shape plus `plan_id`, `agent` and `state`, one
/// of `running | completed | interrupted | cancelled`. A plan that is not
/// running never changes again.
/// `session.continue_plan {session_id, agent?}` (capability
/// `session.continue_plan`) starts a new session in the same workspace, with
/// `agent` or the session's own, to finish the session's newest plan, and
/// returns `{session_id, plan_id}`: the new session and the plan it carries
/// on. It refuses with `not_found`, `turn_in_progress`, `nothing_to_continue`
/// (no plan, every step done, or a new session already took it over) or
/// `root_workspace`. A plan is continued once: the new session's
/// `session.history` carries `continues {session_id, plan_id, agent,
/// completed, total, title}`, else `null`, and the old session's carries
/// `continued_in {session_id}`, else `null`, until the new session is
/// deleted. `progress.resumable` says whether a client may offer Continue:
/// the plan stopped short with steps left, the chat has not moved on and no
/// new session took it over. Continuing attaches the plan as `tasks.md` and
/// the old chat as `previous-session.md` to the new session's first prompt,
/// titles that session `<old title> (continued)` and announces the old
/// session in `session.changed`. `session.retry` and
/// `session.retry_in_new_chat` carry on an unfinished plan the same way
/// (a step note on the resent message, or a hand-over to the new session),
/// unless the user has written since the plan stopped.
///
/// Revision 27 (`host.update.status` blockers): the status gains `blockers`,
/// what keeps the Host from restarting now (`live_turns`, `pending_requests`,
/// `terminals`, `starting`, `session_ids`), and blockers gain `starting`, the
/// sessions the Host is busy with outside a turn: starting a prompt or a new
/// session, or changing, stopping or reverting one. A `when_idle` restart
/// no longer waits for terminals; the restart closes them.
///
/// Revision 28 (`workspace.layout`): groups organize workspaces, one level
/// deep. `workspace.group_create {name}` and `workspace.group_rename
/// {group_id, name}` return `{group_id, name}`, `workspace.group_delete
/// {group_id}` leaves the group's workspaces in its place, and
/// `workspace.layout_set {entries}` saves the order of groups, repositories
/// and worktrees. It reconciles rather than refuses: ids that are gone drop
/// out, rows it does not name go to the end of their container, and only a
/// structural mistake is an error. `workspace.list` keeps its order.
///
/// Revision 29 (`session.fork`): `session.fork {session_id, turn_id, target}`
/// starts a new session from a finished exchange, in the same worktree
/// (`current`) or in a new one holding the files as they were at that turn
/// (`new_worktree`), and returns `{session_id, workspace_id}`. The original
/// session is left as it was. `session.history` gains `fork_targets` on the
/// turns that can be forked and `forked_from {session_id, title}`; a refused
/// fork is `fork_unavailable`. `session.send` to a fork whose transcript file
/// is gone is refused once with `transcript_missing`.
///
/// 30: every fork opens idle holding a transcript of the chat up to its turn.
/// `session.history` gains `pending_transcript`, the `attachment` block its
/// next message will carry, and `forked_from.worktree {repository, name, branch,
/// files}` on a fork to a new worktree. `session.transcript_remove` takes the
/// transcript back out, for every device, and `session.send` takes no blocks
/// while a session holds one.
///
/// 31 (`files.guard_hidden`): `files.download` takes `guard_hidden`, which
/// refuses a symlink that resolves to a hidden file the path did not name. An
/// HTML preview page's requests carry it. Older Hosts refuse the field, so a
/// client sends it only to a Host that offers this.
///
/// 32 (`repository.settings_import`): `repository.settings.import
/// {workspace_id}` fills the repository's unset scripts from its Conductor
/// settings and returns `{values, imported}`, the keys it set. `not_found`
/// when the repository has none.
///
/// 33 (`browser`): the Host browser's tabs. `browser.tabs.list {session_id?}`
/// returns `{tabs, engine}`; `browser.tab.open {owner, url?}`,
/// `browser.tab.navigate {tab_id, url | action}` (`back`, `forward`,
/// `reload`, `stop`) and `browser.tab.close {tab_id}` act on one tab, and
/// `browser.engine.reset` clears an engine failure. A tab is `{tab_id,
/// owner, url, title, position, loading, discarded, crashed}`, its owner
/// `{kind: "session", session_id}` or `{kind: "personal"}`; the engine is
/// `{state}` (`stopped`, `starting`, `running` with `version`, `failed` with
/// `code` and `message`). On the socket, `browser.subscribe` answers with a
/// `browser.snapshot {tabs, engine}`, then `browser.tab.state {tab}`,
/// `browser.tab.removed {tab_id, owner}` and `browser.engine.state {engine}`,
/// or a `browser.error {error}`. Refused with `tab_not_found`,
/// `unsupported_url` or an engine setup code (`download_offline`,
/// `checksum_mismatch`, `disk_full`, `unsupported_platform`, `crash_loop`,
/// `setup_failed`, `engine_error`). `browser.view.open {tab_id, viewport}`
/// (`{width, height, scale?}` in CSS pixels) returns `{stream_id}`, and one
/// viewer opens `/zwiim/v1/browser/stream/<stream_id>` (subprotocol
/// `zwiim-browser-stream`) for the tab's frames as binary messages, a
/// 34-byte little-endian header then the JPEG, and sends its input as JSON
/// text; `browser.view.close {stream_id}` ends it (`stream_not_found`,
/// `stream_attached`, `invalid_viewport`). A tab that waits on a person (a
/// JavaScript `alert`, `confirm`, `prompt` or `beforeunload` dialog) sends
/// `browser.ui.request {request}`, a request `{request_id, tab_id, owner,
/// kind: "dialog", dialog, message, default_text?, url}`, and
/// `browser.ui.done {request_id, tab_id}` once it is answered, dismissed
/// after 60 s unanswered, or its tab goes; the snapshot carries the open ones
/// as `ui_requests`. `browser.ui.answer {request_id, answer}` with `answer`
/// `{kind: "dialog", accept, text?}` answers one; the first answer wins and
/// a later one is refused with `request_not_found`. A site or proxy asking
/// to sign in is a request `{kind: "auth", origin, scheme, realm, proxy,
/// url}`, answered `{kind: "auth", accept, username, password}` and
/// cancelled after 5 minutes unanswered; an answer of the wrong kind is
/// `invalid_answer`. A page's file input is a request `{kind:
/// "file_chooser", multiple, url}`, answered `{kind: "file_chooser", accept,
/// workspace_id, paths}` with up to 100 files inside that workspace (a
/// session's tab: its session's workspace only, else `permission_denied`;
/// a path outside it or a missing file is `not_found`). A page's download
/// is one of the Host's downloads (capability `downloads`) while it runs.
/// Just before an agent acts on a tab, `browser.agent.action {action}` says
/// where: `{tab_id, kind, x, y, box?}`, `kind` one of `click`, `hover`,
/// `type`, `press` and `select`, the point and the element's box (`{x, y,
/// width, height}`) in the page's CSS pixels. A right-click the page leaves
/// to the browser sends `browser.ui.menu {menu}`, `{tab_id, x, y, link_url?,
/// image_url?, selection?, editable}`, for the client to draw its own menu
/// at that point (CSS pixels); the addresses are http(s) only. A `<select>`
/// opening is a request `{kind: "select", options, x, y, width, height}`,
/// each option `{index, label, disabled, selected, group?}`, answered
/// `{kind: "select", accept, index?}`; a date or time input's picker button
/// is `{kind: "date", input_type, value, min?, max?, x, y, width, height}`
/// (`input_type` one of `date`, `time`, `datetime-local`, `month`, `week`),
/// answered `{kind: "date", accept, value}` in the input's own format. Both
/// end with their document and after 5 minutes. `browser.tab.find {tab_id,
/// query, backwards?}` highlights `query` (up to 200 characters, case
/// insensitive) on the page and goes to its next match, or the one before;
/// it returns `{matches, current}` (`current` from 1, 0 with none), an empty
/// query clears it, and a page still loading is `page_not_ready`. `settings` gains
/// `browser.agent_passwords` (a boolean; unset is off): whether agents may
/// type into password fields on any site rather than only on loopback dev
/// servers.
/// `settings` also gains `browser.agent_ask_sites` (a boolean; unset is
/// off): whether a site an agent's tab loads for the first time in a session
/// waits for a person. It is then asked as `{kind: "site", site, url,
/// local}` (`site` is `host:port`, `local` true for this machine or the
/// local network) and answered `{kind: "site", allow, always?}`: allowed for
/// the session, or for every session with `always`; refused for the session
/// otherwise, and after 5 minutes unanswered.
/// `browser.tab.print {tab_id}` saves the page as a PDF in the tab's
/// downloads folder and returns `{name}` (`page_too_large` over 200 MB), and
/// `browser.tab.drop {tab_id, x, y, workspace_id, paths?, attachment_ids?}`
/// drops files on the page at `(x, y)` in its CSS pixels: workspace files by
/// relative path, or uploaded ones by attachment id, from the session's own
/// workspace for a session's tab.
/// `settings` also gains `browser.open_dev_servers` (a boolean; unset is
/// on): whether a dev server a session starts opens in that session's tab,
/// which then arrives as an ordinary `browser.tab.state`.
/// `browser.sites.get {session_id}` returns the session's strict site list,
/// `{sites}` (empty for none), and `browser.sites.set {session_id, sites}`
/// replaces it, returning it as kept: site patterns (`example.com`,
/// `*.example.com`, `localhost:3000`) or pasted addresses, at most 100; a
/// bad entry is `invalid_site`. With a list, the session's agent opens only
/// those sites and its own dev servers; the person's navigations are not
/// limited. Host only for now.
/// `browser.login.get {session_id}` returns `{available, saved}`: the sites
/// the session's browser holds cookies for or has open now, and those its
/// workspace's saved login keeps. `browser.login.save {session_id, sites}`
/// keeps the session's cookies and `localStorage` for those sites (1 to 100)
/// as the workspace's login, sealed on the Host, and returns `{saved}`; it is
/// `nothing_to_save` when the session holds neither for them. `browser.login.forget {session_id,
/// sites?}` drops those sites, or the whole login, and returns `{saved}`.
/// Every new session in the workspace starts its browser from that login.
/// `login_unavailable` when the Host keeps no logins. Host only for now.
/// `browser.timeline.list {session_id, before?, limit?}` returns `{steps}`,
/// what the session's agent did in its browser, newest first: each
/// `{seq, at, tab_id, action, url, bytes}` (`at` in Unix milliseconds,
/// `limit` 50 unless given and 200 at most, `before` a `seq`), and
/// `browser.timeline.image {session_id, seq}` returns that step's picture
/// as `{jpeg}` in base64, `not_found` once trimmed. `settings` also gains
/// `browser.timeline_mb` (1 to 1000; unset is 50) and
/// `browser.timeline_days` (1 to 90; unset is 7): how much of each
/// session's recording the Host keeps. Host only for now.
/// `browser.tab.open` is refused with `too_many_tabs` past its owner's tab
/// cap (a session's, or 30 for the person's own tabs; never a count of every
/// session's tabs), and with `browser_memory_full` (its message says
/// which sessions hold the most) while the browser is at its memory budget.
/// `settings` also gains `browser.session_tabs` (an integer from 1 to 30;
/// unset is 20): the most tabs one session holds, those its pages open
/// included. A window a page opens past it is closed and never becomes a tab.
/// The Host may also put tabs nobody uses to sleep: they come back
/// `discarded` and load again when used.
/// A session's tab saves to `<worktree>/.zwiim/browser/<id>/`, removed with
/// the session, unless `browser.downloads.set_location {root}` chose a
/// folder (`root` an existing absolute folder, null for the default): then
/// to `<root>/zwiim/<repo>/downloads/`. The person's tabs save to
/// `~/Downloads`. `browser.downloads.location` returns `{root}`. Host only for now:
/// paired devices are refused with `permission_denied`.
/// `browser.tab.pick {tab_id}` lets the person point at an element of the
/// page: it returns once the picker is armed (`page_not_ready` before the
/// page is), the element under the pointer is highlighted in the page, and
/// the click that chooses it does not press it. The socket then sends
/// `browser.tab.picked {tab_id, owner, pick}`, `pick` `{label, text, url}`
/// (`text` a markdown block marked as page content, `url` with
/// secret-looking query values left out) or null when the person pressed
/// Escape, `browser.tab.pick_cancel {tab_id}` called it off, the page went,
/// or nobody picked in 2 minutes. A new pick replaces the tab's earlier one,
/// which ends without an event.
/// `browser.tab.reload_on_save {tab_id, on}` returns the tab: a session's
/// tab then loads again 300 ms after files in its worktree stop changing
/// (Git's, `.zwiim` and `node_modules` aside), and a tab carries
/// `reload_on_save`. It is not kept across a Host restart; the person's tabs
/// are refused with `session_tab_only`.
/// `browser.tab.preview {tab_id, preview}` returns the tab, shown as a phone
/// or tablet shows it (`preview` `iphone`, `android` or `ipad`: its screen,
/// pixel ratio, touch and user agent) or, with null, as a desktop page again;
/// another name is `unknown_preview`. A previewed tab carries `preview` and
/// keeps the device's size whatever size its viewers ask for, so its frames
/// come at that size. It is not kept across a Host restart.
/// A paired device reaches its sessions' tabs by its browser access, which
/// `device.list` reports as `browser_access` (`none`, `view` or `control`;
/// a newly paired device has `view`) and `device.update {device_id,
/// browser_access}` (Host only; `not_found` for no trusted device) sets.
/// With `view` it may call `browser.tabs.list`; with `control` also
/// `browser.tab.open`, `browser.tab.navigate`, `browser.tab.close`,
/// `browser.tab.find`, `browser.tab.print`, `browser.tab.drop`,
/// `browser.tab.pick`, `browser.tab.pick_cancel`,
/// `browser.tab.reload_on_save`, `browser.tab.preview` and
/// `browser.ui.answer`.
/// Below that it is refused with `permission_denied`.
/// It never sees the person's tabs: they are left out of its list, opening
/// one is `permission_denied`, and acting on one is `tab_not_found` (its
/// requests `request_not_found`). The engine, site lists, downloads,
/// `browser.view.*`, the stream socket and `browser.subscribe` stay Host
/// only.
///
/// 33 (`downloads`): what the Host is downloading (an agent's adapter, the
/// browser engine, a Host update). The host snapshot carries `downloads`, a
/// list of `{download_id, label, received, total}` (bytes; `total` null when
/// unknown), and the feed sends `download.changed {download}` as one starts
/// or moves (at most every 250 ms each) and `download.removed
/// {download_id}` when it ends. What the Host installs downloads one at a
/// time: an agent's adapter first, then a Zwiim update, then the browser
/// engine, in the order asked within each. A download carries `waiting`,
/// true while it is queued; waiting ones come last in `downloads`, in the
/// order they will go. A file a page downloads in the browser never waits.
///
/// 33 (live Zwiim tool input): a live call of one of Zwiim's own tools other
/// than Git (`agent.tool_call`, `agent.tool_call_update`, a snapshot's
/// `tool_calls`) carries `input`, its arguments as JSON text (at most 2,000
/// characters), so a running call can say what it acts on. Other tools carry
/// none. Older clients ignore the field.
///
/// 34 (OpenCode): `open_code` is host-managed and `supported` like Claude
/// Code and Codex: `agent.list` carries its `adapter`, `agent.setup` installs
/// it, and `agent.auth_status` lists it third. Its keys are per provider:
/// `agent.save_key` and `agent.remove_key` take `provider` (a models.dev
/// provider id that takes an API key) for `open_code`, and refuse it for
/// the others with `invalid_request`; an unknown provider is
/// `invalid_input`. Its status always reads `connected` (OpenCode's free
/// models need no sign-in), with method `free` when nothing else applies,
/// and carries `saved_providers`, the providers a key is saved for (left out
/// when none). `agent.sign_in` is `invalid_request` for it.
///
/// 35 (`browser.agent.working`): whenever a session's agent uses one of its
/// tabs through its browser tools (reading, capturing, loading or acting on
/// it), `browser.subscribe` sends `browser.agent.working {tab_id}`, so a
/// client can show the tab the agent works in. Older clients ignore it.
///
/// 36 (`browser.search_engine`): `settings` gains `browser.search_engine`,
/// where the browser's address bar sends a search: `google`, `duckduckgo` or
/// `brave` (unset is Google). Older clients never see or set it.
///
/// 37 (`session.fast`): session options carry `fast`, whether the agent's
/// fast mode is on (`null` where the model offers none), and
/// `session.set_options` and `session.start`'s `options` take `fast`
/// (a boolean). A new session starts with it off unless `fast` is `true`;
/// `true` where the model offers none is `option_unavailable`, `false` is a
/// no-op. Each `agent.list` entry gains `fast_by_model`, whether each model
/// that has run here offers it. Older clients never see or set it.
///
/// 38 (`session.set_agent`): `session.set_agent {session_id, agent, options}`
/// moves a fork to another agent before its first message, with `options` as
/// `session.start` takes them, and replies with the session's options. It is
/// refused with `agent_fixed` for a session that is not a fork or whose agent
/// has started. Older clients never call it.
///
/// 39 (`git.discard`): `git.discard {workspace_id, file}` throws away one
/// file's uncommitted changes, staged and unstaged: a changed or deleted file
/// is restored from HEAD, a file added since is removed. Commits are never
/// touched. It answers `discarded`, false when the file had no uncommitted
/// changes; a folder is `invalid_input`. Older clients never call it.
///
/// 40 (`playbook.*`, `run.*`, `site.*`): the automation engine's operations
/// (automation-engine spec 18.2). `playbook.list` / `playbook.get` /
/// `playbook.save`; `run.start` (Mac only in 1a-i) / `run.try` / `run.get` /
/// `run.items` (paginated) / `run.pause` / `run.resume` / `run.stop`;
/// `run.approve` (with optional `edits`, edit then send) / `run.reject`;
/// `site.list` / `site.pause` / `site.resume` / `site.risk_accept` /
/// `site.usage`. All but Pause and Stop are behind the `playbooks.enabled`
/// Labs setting. Errors use the spec 11.2 vocabulary (`run_active`,
/// `run_start_requires_mac`, `run_not_paused`, `run_not_running`,
/// `site_not_paused`, `approval_not_pending`, `playbook_invalid`,
/// `playbooks_disabled`, `site_risk_not_accepted`). The Host feed publishes
/// `run.approval_requested` / `run.approval_cleared`, `run.changed` (a run's
/// state and item totals), `run.item_changed` and `run.alert` (sent once per
/// item or run and kind), and its snapshot carries
/// `approvals` and the active `runs`. Older clients never see or call them.
///
/// 41 (`playbook.create`): `playbook.create {source}` makes a new playbook
/// from valid text, named by its `name:`, at version 1, and answers
/// `{playbook}` like `playbook.save`. Invalid text is `playbook_invalid` with
/// line-anchored details; off under `playbooks_disabled`. Older clients never
/// call it.
///
/// 42 (`run.answer`): `run.answer {item_id, answer}` answers the question an
/// item waits on the person for: the answer is kept for every later item on
/// that site and the item goes back to the queue (`{item_id, requeued}`). An
/// item waiting on none is `no_open_question`; a blank answer is
/// `invalid_input`. `run.items` entries carry `question` while one is open.
/// Older clients never see or call them.
///
/// 43 (automations canvas): `run.list {playbook_id?, cursor?, limit?}` pages
/// past runs newest first. Runs (`run.get`, `run.list`, `run.changed`) carry
/// `error` and count their items live. Items carry `tab_id` (`run.items`), and
/// `run.item_changed` adds `site`, `url`, `question` and `tab_id`. Pending
/// approvals carry `playbook_name`, `site`, `item_title`, `item_url`, and
/// fields the page pre-filled are marked `prefilled`. Playbooks carry `sites`
/// with `risk_accepted`; `playbook.save` takes the name from the text. Older
/// clients ignore the new fields and never call `run.list`.
///
/// 44 (`run.resolve`): `run.resolve {item_id, choice}` settles an item waiting
/// on the person (spec 8.9): `sent` ends it `done` with its keys done,
/// `not_sent` puts it back in the queue with its keys and cap slot released,
/// `skip` ends it `skipped` on the skip list (`{item_id, status}`). `sent`
/// for an item nothing went out for is `invalid_input`; an item not waiting is
/// `item_not_waiting`. Items (`run.items`, `run.item_changed`) carry
/// `may_have_sent`. Older clients ignore the field and never call it.
///
/// 45 (playbook recording): a file input may be a copy the Host keeps
/// (`file` and `sha256`) instead of a `path`. `playbook.inputs {playbook_id}`
/// lists a playbook's `files`, `facts` and `check {text, editable}`;
/// `playbook.check.set {playbook_id, text}` sets the text that shows a send
/// worked, or none for the agent to judge; `playbook.input.set_fact
/// {playbook_id, input_name, value}` adds or changes a fact; `playbook.file.set {playbook_id,
/// input_name, path}` copies a file in (at most 50 MB, `file_too_large`;
/// `file_not_found`) and adds or replaces that input; `playbook.file.remove
/// {playbook_id, input_name}` drops it unless a step uses it
/// (`input_in_use`). Each change is a new playbook version. Playbooks may
/// carry `steps:`. `browser.record.start {tab_id}` records what the person
/// does in a tab of their own (`not_personal` otherwise, `already_recording`),
/// one `browser.tab.recorded {tab_id, owner, count, last: {action, name}}` per
/// step; `browser.record.stop {tab_id}` returns `{recording: {tab_id,
/// start_url, steps}, draft}` (`not_recording`), `draft` a playbook drafted from
/// it; `playbook.create_from_draft {draft}` saves a reviewed draft as a new
/// playbook, its files copied in (`invalid_input` without a send step or a
/// file). A typed value never reaches an
/// event, and one typed into a protected field never reaches a recording.
/// Older clients never call the new operations.
///
/// 46 (`connector.*`): connectors to outside MCP servers (connector design
/// r3, phase 1), each named by `connector_id`. `connector.create
/// {name, url, auth, network?, label, secret?}` adds a remote server by URL
/// (`auth` `{kind: "none" | "bearer"}` or `{kind: "header", header}`,
/// `network` `public` (default, https only) or `local`), keeps `secret` in
/// the keychain, connects and lists its tools at once, and returns
/// `{connector, validation_error}`: a connector whose first validation
/// failed is kept as `error`, with `validation_error {code, message}`.
/// `connector.set_secret {connector_id, secret}` replaces a wrong,
/// expired or rotated key on the same connector and connects again,
/// answering like `connector.create`. Only the Host itself may create one
/// or set its key (`permission_denied`). `connector.list {}` returns
/// `{connectors}`, `connector.validate {connector_id}` connects
/// afresh and returns `{connector, changes: {added, changed, removed}}`,
/// `connector.revoke {connector_id}` makes it unusable at once and
/// deletes its key, returning `{connector}` (still `revoking`, with
/// `error`, while the keychain is locked; revoking again retries), and
/// `connector.tools {connector_id}` returns `{tools}`, each
/// `{name, title, description, input_schema, output_schema, annotations}`.
/// A connector is `{connector_id, name, label, slug, url, status,
/// error, last_validated_at, created_at, credentials, endpoints,
/// tool_count}`: `status` one of `validating`, `active`, `needs_reauth`,
/// `error`, `revoking` and `revoked`, `credentials` `keychain`, `file`
/// (stored unencrypted on a headless Host) or null for a server without a
/// key, and `endpoints` `[{origin, credentials}]`. Refused with
/// `connection_failed`, `connector_unavailable`, `definition_changed`,
/// `keychain_unavailable`, `invalid_input` or `not_found`. Older clients
/// never call them.
///
/// 47 (`connector.grant.*`): grants say which sessions may use a
/// connector and how each tool is treated there (connector design r3
/// §5.1). A grant is `{grant_id, workspace_id, agent, default_policy,
/// new_tools, created_at, tools}`: for every workspace (`workspace_id`
/// null) or one root workspace and its worktrees, any agent (`agent` null)
/// or one; `default_policy` (tools with no row) and `new_tools` (tools
/// first seen after the grant was made) are `ask` or `deny`, never
/// `allow`. Each tool row is `{name, policy, changed}`: `allow`, `ask` or
/// `deny`, and `changed` when an `allow` was given for an earlier version
/// of the tool, which then asks again. `connector.grant.list
/// {connector_id}` returns `{grants}`. `connector.grant.set
/// {connector_id, workspace_id?, agent?, default_policy,
/// new_tools}` grants the connector to that scope or changes the scope's
/// grant, keeping its rows, and returns `{grant}` (a worktree is
/// `invalid_input`). `connector.grant.remove {grant_id}` returns `{}`.
/// `connector.tool_policy.set {grant_id, tool, policy}` sets one tool's
/// row (null removes it; `allow` holds for the tool as listed now), and
/// `connector.grant.allow_all {grant_id}` allows every tool listed now,
/// keeping denied ones; both return `{grant}`. Only the Host itself may
/// change grants (`permission_denied`). Unknown grants and tools are
/// `not_found`. Older clients never call them.
///
/// 48 (`connector.executions`): the audit trail of a connector's tool
/// calls (connector design r3 §4.3). An execution is `{execution_id, tool,
/// state, reason, detail, arg_keys, received_at, dispatched_at,
/// finished_at, upstream_ms, overhead_ms}`. `state` is `received`,
/// `rejected`, `cancelled_before_dispatch`, `dispatched`, `succeeded`,
/// `tool_error`, `failed` or `outcome_unknown` (the approval states are
/// reserved); `reason` says why a call was rejected (`unavailable`,
/// `not_exposed`, `not_sent`, and from the circuit breaker on `paused`: the
/// service kept failing, so the call was held back) or why its outcome is
/// unknown (`timeout`,
/// `cancelled_after_dispatch`, `connection_lost`, `host_shutdown`).
/// `dispatched_at` is set only for a call that reached the service.
/// Arguments are never kept: only their top-level keys. `upstream_ms` is
/// the service's round trip and `overhead_ms` the rest of the Host's time.
/// `connector.executions {connector_id, cursor?, limit?}` returns
/// `{executions, next_cursor}`, newest first, 50 a page by default and 200
/// at most; an unknown cursor is `invalid_input`. The host feed publishes
/// `connector.execution {connector_id, execution}` as each call
/// starts and as it ends; it is not in the snapshot. Older clients never
/// call the operation and ignore the event.
///
/// 49 (connector approvals): a call through a connector that policy says
/// to ask about waits for the user (connector design r3 §5.1, §5.2). It is
/// an `agent.request` of kind `connector_approval` on the session: `{request_id,
/// binding_hash, connector {label, slug}, tool {name, title}, risk,
/// preview, expires_at, answers}`, on the snapshot's `pending_request` too,
/// one per session at a time (the next shows when this one comes down with
/// `agent.request_resolved`). `risk` is what the tool says of itself and
/// only shortens the expiry (5 minutes for `destructive`, else 10).
/// `session.respond` answers with kind `connector_approval` and `answer
/// {decision, binding_hash}`: `once`, `session` (this tool until the
/// session ends), `always` (an allow rule), `deny` or `always_deny` (a deny
/// rule). Only the Host itself may give `always` or `always_deny`
/// (`permission_denied`). New error codes: `approval_mismatch` (the answer
/// names another call), `already_resolved` (with `details.status` and
/// `details.decided_by`, `host` or `device`) and `approval_expired`.
/// Executions gain the approval states and the reject reason `denied`.
/// Older clients don't know the request kind and leave it unanswered; the
/// call then expires with nothing sent.
///
/// 50 (connector tool switches): agents are shown only a connector's tools
/// that are on (connector design r3 §8.2, as the user chooses it). Each
/// `connector.tools` entry gains `enabled` and `estimate` (about what it
/// takes of an agent's context, in token-equivalents); each connector gains
/// `tool_budget` (1,000 to 100,000, 4,000 to start) and `tools_used`. A
/// connector's first listing turns tools on, lightest first, while they fit;
/// a tool the service adds later starts off. `connector.tool.set_enabled
/// {connector_id, tool, enabled}` returns `{connector, tools}` and
/// `connector.tool_budget.set {connector_id, tool_budget}` returns
/// `{connector}`; only the Host itself may call them (`permission_denied`).
/// New error code `over_budget` (409): a tool that doesn't fit in what the
/// limit leaves (`details {needs, left, tool_budget}`), or a limit below what
/// is on (`details {used}`). A call to a tool that is off is refused with
/// nothing sent. Older clients see the new fields as unknown and can't turn
/// tools on or off.
///
/// 51 (connector switch): each connector gains `enabled`, on to start.
/// `connector.set_enabled {connector_id, enabled}` returns `{connector}`;
/// only the Host itself may call it (`permission_denied`). One that is off
/// keeps its key, tools and grants, but agents are shown none of its tools
/// and its calls are refused with nothing sent. Older clients see the field
/// as unknown and can't turn a connector off.
///
/// 52 (agent list feed): the Host feed publishes `agent.list_changed`
/// (payload `{}`) whenever a host-managed adapter's setup or health changes;
/// clients re-read `agent.list`. Older clients ignore it.
///
/// 53 (Files panel): `workspace.tree` takes `include_ignored` and
/// `include_hidden` (`workspace.tree_filter`). `false` leaves out what
/// `.gitignore` (or `.ignore`, `.git/info/exclude`) names, or dotfiles; `true`
/// lists them, ignored entries marked `ignored: true`. A flag that is absent
/// lists them as before, and with neither nothing is marked, so older callers
/// see every entry. `files.find {workspace_id, query, path?,
/// include_ignored?, include_hidden?, limit?, query_id?}` returns `{files
/// [{name, path}], truncated}`, files whose name or path holds the query.
/// `files.search {workspace_id, query, path?, regex?, case_sensitive?,
/// whole_word?, include_ignored?, include_hidden?, limit?, query_id?}` returns
/// `{matches [{path, line, text, start, end}], truncated}`, `start`/`end` in
/// UTF-16 units of `text`. Both are capped (200 results unless `limit` asks,
/// 1,000 at most) and stop after 3 seconds; search skips links, binary files
/// and files over 1 MB. A newer call with the same `query_id` stops the older,
/// which returns what it had with `truncated`. `files.rename {workspace_id,
/// path, new_name}` returns `{path}`; `files.delete {workspace_id, path}`
/// returns `{}`. Neither follows a link out of the workspace nor touches
/// `.git` (in any letter case), and a rename never replaces an entry. A `path` outside the workspace is refused by all four. Older Hosts
/// refuse the tree's new fields, so a client sends them only to a Host that
/// offers `workspace.tree_filter`.
///
/// 54 (Diff review): `git.diff` takes `scope` (`base`, the default and the
/// diff as it was; `uncommitted`, the working tree against `HEAD`;
/// `last_commit`, `HEAD` against its parent, with `commit {sha, subject}` in
/// the answer), `renames` (a move is one file, `change: "renamed"` with
/// `old_path`), `ignore_whitespace`, and with `file`, `whole_file` (the patch
/// holds every line; `whole_file: true` in the answer when it fit) and
/// `images` (an image's `images {before, after}`, base64, null where a side
/// is missing or over 8 MB). The client still never names a commit or a ref.
/// Older Hosts refuse the new fields, so a client sends them only to a Host
/// that offers `git.diff_scopes`; without `renames` nothing is `renamed`.
///
/// 55 (Git graph): `git.log` rows carry `parents` (full hashes, first parent
/// first) and `refs` (`{name, kind}`, `kind` one of `head` for the checked-out
/// branch or a detached `HEAD`, `local`, `remote`, `tag`), and `git.log`
/// takes `all_branches` (every branch, remote branch and tag, never Zwiim's
/// own refs; the current branch when absent, as before) and `with_files`
/// (`false` leaves each row's `files` empty). A detached head's commits read
/// `pushed` against every remote branch. `git.log_graph`. Also: the pull
/// request's `merge.can_bypass`, true only while it waits on nothing but
/// required checks or review and GitHub says the user may bypass every rule
/// on its base (admin or maintainer, protection not enforced on admins, each
/// ruleset bypassable); false when unknown. `git.pr_merge` takes `admin`,
/// which merges such a pull request with `gh pr merge --admin`; a client
/// sends it only where `can_bypass` is true, so older Hosts never see it.
/// And `git.diff` takes `scope: "commit"` with `commit`, a full hash
/// `git.log` listed (40 or 64 hex digits, never a short hash or a ref): what
/// that commit changed against its first parent, with `commit {sha, subject}`
/// in the answer.
///
/// 56 (Terminal dock): `terminal.exit` carries `exit_code`, the code the
/// terminal's process exited with, or null when a signal ended it (a kill) or
/// the code is unknown; older Hosts send `{}`. `terminal.rename
/// {terminal_id, title}` returns `{title}`, the title trimmed, 1 to 64
/// characters on one line; a script's terminal (`Setup`, `Run`) keeps its
/// title and no other takes one of those (`invalid_input`). The new title
/// reaches clients as `terminal.changed`. `terminal.rename`.
///
/// 57 (Worktrees): `workspace.create_worktree` takes `run_setup` (false skips
/// the repository's setup script; on when absent) and `from_pr`, an open pull
/// request's number to start from its branch (`origin/<head>`, fetched first;
/// never with `base`). A merged, closed or fork pull request is refused with
/// `invalid_input` and a sentence that says which. The reply carries `fetch`
/// beside the workspace: `{status: "fetched", branch}`, `{status: "failed",
/// branch, message}` (the worktree started from the local copy) or
/// `{status: "skipped"}`. `git.branches` carries `committed_at`, each listed
/// branch's last commit time. `git.prs {workspace_id}` returns
/// `{pull_requests: [{number, title, head, author, draft, fork, updated_at}]}`,
/// the open ones, most recently updated first. `git.push {workspace_id}`
/// pushes the branch (never forced) and returns `{remote, branch}`.
/// `workspace.remove_worktree` takes `delete_branch`, over the setting, and
/// `discard`: with `force`, the uncommitted files the person saw; any other
/// change is refused with `workspace_dirty` instead of discarded. A
/// session summary carries `attention`, `needs_you` or `failed`, while its
/// live agent waits on the person or its last turn failed; absent otherwise.
/// `workspace.worktree_options`.
///
/// 58 (Agents library): `agent.list` rows carry `custom` (added on this Host
/// rather than shipped), `source` (`registry` or `manual` for an added agent,
/// else null) and `definition` (an added agent's `{description, command,
/// args, env, supports_mcp}`, `env` its variables' names only; else null);
/// added agents are listed after the shipped ones. `agent.registry
/// {refresh?}` returns `{agents: [{registry_id, name, description, version,
/// authors, website, repository, license, added, runs_here}], fetched_at,
/// stale}`: the ACP registry as the Host fetched it (kept 10 minutes; the
/// client never fetches it), without the agents Zwiim ships; when a fetch
/// fails the last list kept answers with `stale` saying why, and with none
/// kept it is `registry_unavailable`. `agent.add_from_registry
/// {registry_id}`, `agent.save_custom {id?, name, command?, args?, env?,
/// supports_mcp?}` and `agent.remove_custom {id}` add, change and remove
/// them; the first two return `{agent}`. `save_custom` without `id` adds an
/// agent (its id starting `my-`, never a registry id) that runs `command` (a
/// name on PATH or a full path) with `args`;
/// `env` names every variable the agent keeps, each with its new value or
/// null to keep the stored one, values going to the keychain and never
/// coming back (`keychain_unavailable` when it won't open); a registry
/// agent's `command` and `args` are the registry's (`invalid_input`). Removal
/// deletes the values and ends the agent's running sessions; its chats stay.
/// The host feed's `agent.list_changed` follows each change.
/// `host.recent_projects` returns `{projects: [{path, name, last_used_at,
/// agents}]}`: folders Claude Code and Codex worked in, from their own
/// history, that still exist, newest first, at most 20. All five need local
/// authority (`permission_denied` for a paired device), so the paths never
/// leave the Mac. `agent.custom`, `host.recent_projects`.
///
/// 59 (agent downloads): `agent.cancel_setup {agent}` stops a running
/// `agent.setup` download, discarding what it fetched and keeping any
/// installed version; `agent.remove_download {agent}` deletes Zwiim's copy
/// of a host-managed adapter and ends its running sessions, its chats and
/// sign-in kept (`invalid_request` while it downloads). Both answer with the
/// adapter's state, like `agent.setup`, and need local authority. A paired
/// device's `agent.list` carries no added agent's `definition` (null).
/// `agent.manage_download`.
///
/// 60 (connector sign-in): a connector can sign in with OAuth in a browser on
/// the Host's computer (connector design r3 §5.7). `connector.create` takes
/// `auth {kind: "oauth"}` (no `secret`) and keeps the connector as
/// `needs_reauth`, `error` "Sign in to finish adding", until it is signed in.
/// `connector.sign_in.start {connector_id, client?: {client_id,
/// client_secret?}}` finds the service's sign-in server and returns
/// `{authorize_url, issuer, origins, expires_at}`: the client shows `origins`
/// (every address the sign-in contacts), then opens `authorize_url` on the
/// Host's computer. Zwiim waits for the browser's answer for 10 minutes
/// (`expires_at`), then the connector becomes `active` with its tools listed,
/// or keeps its status with `error` saying why (denied, not finished in time,
/// refused by the server). `client` is for a sign-in server that registers no
/// client by itself, after `oauth_client_needed`. Starting again ends the
/// earlier sign-in; `connector.sign_in.cancel {connector_id}` returns `{}` and
/// ends the one waiting. Both only on the Host itself (`permission_denied`),
/// since the browser's answer comes back to the Host's loopback. Each
/// connector gains `auth` (`none`, `key` or `oauth`) and `issuer` (the sign-in
/// server it signed in with, else null). The host feed publishes
/// `connector.updated {connector}` whenever a connector's status or error
/// changes; it is not in the snapshot. A token that stops working makes the
/// connector `needs_reauth`, "Sign in again". Revoking asks the sign-in
/// server to revoke the tokens (best effort) before deleting them. A
/// connector added with `auth {kind: "none"}` whose service answers with a
/// sign-in challenge becomes `needs_reauth` ("The service needs a sign-in");
/// `connector.sign_in.start` takes it too (a connector that takes a key is
/// `invalid_input`), and once the browser has answered, the same connector
/// (id, slug, grants, tool policies) becomes an `oauth` one; a sign-in that is
/// abandoned or fails leaves it as it was. A keyless connector whose service
/// refuses it with no sign-in on offer is `error`, not `needs_reauth`. New error
/// codes: `oauth_no_s256`, `oauth_state`, `oauth_issuer`, `oauth_denied`,
/// `oauth_timeout`, `oauth_client_needed`, `oauth_token` and
/// `oauth_discovery`. Older clients never send `oauth` and ignore the new
/// fields and event. `connector.sign_in`.
///
/// 61 (connector catalog): `connector.catalog.list {}` returns `{entries:
/// [{catalog_id, name, description, url, auth, key, added}]}`, the services Zwiim
/// knows by name, in the order to show them. `auth` is `oauth`, `key` or
/// `none`; `key` is `{header, format, hint, hint_url}` for a `key` entry (where
/// the key goes and where to get one) and null otherwise; `added` says a
/// connector that isn't revoked was added from the entry. Paired devices may
/// list it. `connector.create {catalog_id, label?, secret?}` adds one: the
/// Host fills in the address and sign-in from its own list, so any of `name`,
/// `url`, `auth` or `network` beside `catalog_id` is `invalid_input`, an
/// unknown id is `not_found`, and a `key` entry needs `secret`. `label` is
/// `Default` when left out. An `oauth` entry waits for its sign-in like any
/// other (`needs_reauth`, "Sign in to finish adding"). Without `catalog_id`,
/// `name`, `url`, `auth` and `label` are required as before. `connector.catalog`.
///
/// The same revision adds the MCP Registry: `connector.registry.search {query,
/// cursor?}` returns `{entries: [{name, title, description, version, url,
/// website_url, headers: [{name, required, secret}], available, reason}],
/// next_cursor}`, the latest version of each server in the official Registry
/// that matches `query` (1 to 100 characters), and `invalid_input` otherwise.
/// The Host asks the Registry, so `registry_unavailable` (502) says it can't be
/// reached or answered badly. `available` is false, with a plain `reason`, for a
/// server Zwiim can't add yet: it only speaks SSE, only runs a program, has an
/// address with a part to fill in, a header that isn't a single key, or an
/// address that isn't a public https one. A paired device may search.
/// `connector.create {registry: {name, version}, label?, secret?}` adds one: the
/// Host fetches exactly that version again and builds the definition from it
/// (`trust: registry`, public network, only its address as an endpoint), so any
/// of `name`, `url`, `auth`, `network` or `catalog_id` beside `registry` is
/// `invalid_input`. An entry that isn't available is `invalid_input` with its
/// reason, an unknown server or version is `not_found`, and `secret` is needed
/// exactly when the entry asks for one key (one header marked secret); a server
/// that asks for none is added as one that may need a sign-in.
/// `connector.registry`.
///
/// The same revision adds importing the servers already set up in the Host
/// user's agents (Claude Code, Codex, Gemini, OpenCode and the others Zwiim
/// reads). `connector.import.scan {}` returns `{servers: [{key, agents, name,
/// url, transport, credential, importable, reason, added_as}], warnings:
/// [{agent, message}]}`. `key` names the server in the agents' files (with `#2`
/// when two agents use one name for different servers); `agents` are the
/// agents that have it; `url` has no query, fragment or user name; `transport`
/// is `http`, `sse` or `stdio`; `credential` is `none`, `key` (one literal key
/// in a header), `env` (a key read from an environment variable) or
/// `unsupported` (several settings, or a fixed one that isn't a key). Only a
/// Streamable HTTP server at a public https address, with no key or one literal
/// key, is `importable`; any other has a plain `reason`. `added_as` is the name
/// of a connector that isn't revoked and already reaches the address (not
/// importable again). A key is never in the answer. A `warning` says an agent's
/// settings couldn't be read, so its servers aren't listed. `connector.import.apply
/// {imports: [{key, label?, remove_from_agents?}]}` returns `{results: [{key,
/// connector_id, error, validation_error, removed_from, removal_error}]}`. The
/// Host reads the files again and finds each `key`, so a client never sends an
/// address or a key; each is added as a connector like one added by address
/// (`trust: user`, source `agent:<agent>`, label `Default` when left out, no
/// grant), a literal key going to the keychain. Imports are independent: one
/// that fails has `error` (`not_found`, `not_importable` or the code
/// `connector.create` would give) and the others go on. With
/// `remove_from_agents` the server is then taken out of the settings of each
/// agent that had it, and only that server (`removed_from` lists them; `removal_error`
/// says why one failed, and the connector stays). Both operations are only for
/// the Host itself (`permission_denied` for a paired device), as they read and
/// may change its user's files. `connector.import`.
///
/// 62 (local connectors, capability `connector.stdio`): connectors that run a
/// program from npm or PyPI on the Host's computer, inside a sandbox that
/// reaches the network only through the Host's own proxy. The capability is
/// advertised only where that sandbox exists (macOS with `sandbox-exec`);
/// elsewhere the operations below answer `stdio_requires_sandbox` (409), and
/// the others' local rows say "Local connectors need macOS". Each connector
/// gains `local` (null for a remote one): `{package: {type, name, version},
/// bin, state_scope, install, install_error, folders: [{name, path, write,
/// can_write}], keys: [name], blocked_hosts: [{origin, count, last_at}], allowed_hosts,
/// runtime_needed: {runtime, need, found} | null}`. `install` is `none`,
/// `installing`, `installed` or `failed` (then `install_error` says why;
/// validating again tries again from what was downloaded); a `path` is null
/// until approved; `runtime_needed` is set while the Node or uv it runs on
/// isn't `ready`. Hashes never leave the Host, and a client never sends one.
/// A local connector whose server can't start is kept as `error`, and the
/// code of `validation_error` (a 409 `connector.validate` answers the same
/// codes) says what to do: `runtime_missing`, `folders_needed`,
/// `credential_missing`, `install_failed`, `stdio_requires_sandbox`.
///
/// `connector.package.resolve {type: "npm" | "pypi", name, version?}` returns
/// `{package: {type, name, version}, bins, description}` (the latest version
/// when none is named); `not_found`, `package_unsupported` (a PyPI package
/// with no wheel) and `package_unavailable` (502) are its refusals.
/// `connector.create {package: {type, name, version}, name?, label?, bin?,
/// args?, env?: [{name, value}], folders?: [{name, path?, write?}], secrets?:
/// {VARIABLE: value}}` adds one: the Host looks the exact version up again and
/// pins it, `folders` name the folders `{folder:<name>}` in `args` and `env`
/// values stand for (a literal path is `invalid_input`) and `secrets` are
/// keys given to the server as those environment variables, kept in the
/// keychain. `folders` (with a `path` for each the user approved) and
/// `secrets` also go with `catalog_id` and `registry` for a local entry.
/// `connector.set_secret` takes an optional `field`, one of `local.keys`, to
/// replace that key and leave the others (a connector with several keys needs
/// it; one without keeps working as before, so the revision stays 62).
/// `connector.folders.set {connector_id, folders}` replaces the approved
/// folders and returns `{connector}`; a folder that holds keys, system files
/// or Zwiim's data, or is the home folder or the disk, is `invalid_input`.
/// `connector.endpoint.allow {connector_id, origin}` and
/// `connector.endpoint.remove {connector_id, origin}` let a local connector's
/// server reach an origin it was refused (a `blocked_hosts` row), or take it
/// back, and return `{connector}`. These three, and `connector.runtime.install`,
/// are only for the Host itself (`permission_denied`).
/// `connector.runtime.status {}` returns `{supported, reason, node, uv}`,
/// each `{state: ready | missing | installing | paused, version, source: user |
/// zwiim, need, found, done, total, error}`. `connector.runtime.install
/// {runtime: "node" | "uv"}` starts downloading Zwiim's own pinned copy (or
/// continues a `paused` one) and returns `{runtime, state}` at once; the host
/// feed publishes `connector.runtime.updated {runtime, state}` as it goes and
/// when it ends, and a client lists the connectors again when a runtime
/// becomes `ready`.
///
/// Catalog entries gain `local: {package, folders: [{name, write}]} | null`
/// (their `url` is empty): `filesystem`, `fetch` and `memory`. Registry
/// entries that run an npm or PyPI package gain `local: {package, env:
/// [{name, required, secret}], folders: [{name, write}], note}` (`folders`
/// are the required `filepath` arguments and variables, to approve) (their `url` is null) and are
/// `available` where local connectors are. An import candidate that runs
/// `npx` or `uvx` is importable with `local: {package: {type, name,
/// version | null}, args, folders: [{name, path, write}], keys: [{name,
/// has_value}]}`: `connector.import.apply` items take `version` (when the
/// settings name none), `folders` and `secrets` (the keys the settings don't
/// hold). `connector.stdio`.
///
/// 63 (MCP Apps, capability `connector.apps`): a connector tool can show an
/// app (`ui://` HTML) in the chat. When an agent call of such a tool
/// succeeds in a session, the Host keeps the app with the call's input and
/// result, and the host feed publishes `connector.ui {session_id,
/// instance_id, connector_id, tool_name, title}`; a client shows it after
/// the turn it happened in, once that turn ends. `session.history` gains
/// `connector_ui: [{instance_id, connector_id, tool_name, title,
/// after_turn}]`: each app with the turn it goes after (`null`: before every
/// turn). `connector.ui.open {instance_id}` returns `{instance_id,
/// session_id, connector_id, tool_name, resource_uri, html, input, result,
/// csp}` (`not_found` once the app or its session is gone): `csp` is
/// `{connect_domains, resource_domains, frame_domains, base_uri_domains}`,
/// the secure (`https`, `wss`) origins the app's page declared
/// (`_meta.ui.csp`); the app reaches no others.
/// `connector.ui.call {instance_id, method, params}` returns `{result}`: the
/// app's `tools/call` or `resources/read` to its own connector, answered as
/// MCP answers it; a tool call is decided as the agent's are, through the
/// chat's running session (`session_not_live` without one), and only for
/// tools the server shares with apps; a paired device is refused. A
/// connector's view gains `app_sites`: the secure origins its apps' pages
/// declared, which they reach. Apps go with their
/// session and their connector. The capability is advertised on macOS, the
/// only desktop that can show them yet.
///
/// 64 (Agent UI, capability `agent_ui`): an agent shows working tools in a
/// chat as A2UI 1.0 surfaces through zwiim-mcp's `show_ui`. The host feed
/// publishes `agent_ui {session_id, surface_id, title, version, change:
/// shown|updated|deleted, messages?}` (`messages`: an update's A2UI
/// messages, to apply on top of the person's values). `session.history`
/// gains `agent_ui: [{surface_id, title, version, after_turn, shown_at}]`,
/// and its `connector_ui` items gain `shown_at`, so both kinds keep the
/// order they were shown in. `agent_ui.open {session_id, surface_id}`
/// returns `{surface_id, title, version, components, data_model}`
/// (`not_found` once it is gone); `agent_ui.action {session_id,
/// surface_id, name, context, user_message?}` returns `{}` and sends the
/// session's agent the click as a message. Neither to a paired device. The
/// capability is advertised on macOS, as `connector.apps` is.
///
/// 65 (delegation switch, capability `settings.delegation`): `settings`
/// gains `delegation.enabled`, whether an agent may hand a task to another
/// agent on this computer through zwiim-mcp's `delegate_to_agent` (unset is
/// off, and `settings.get` reports `false`; `null` turns it off). Agents
/// launched after it turns on get the delegation tools; open chats keep the
/// tools they launched with. Turned off, a new delegation is refused at
/// once. Older clients never send the key.
///
/// 66 (session delegation): a session snapshot carries `delegation`, whether
/// its agent launched with the delegation tools. It is fixed for the life of
/// the connection, so a chat open before `delegation.enabled` turned on stays
/// without them; a client offers agent mentions by it. It is null while the
/// agent is still launching, and a `session.delegation` event says once the
/// launch decides. Older clients ignore the field and the event.
///
/// 67 (device pairing approval): pairing a device waits for the owner's
/// Allow. `device.pair_requests` lists waiting devices and
/// `device.pair_answer {request_id, allow}` answers one; `device.pair_requested
/// {request_id}` (new, or `reused` turned on) and `device.pair_resolved
/// {request_id, allowed}` arrive on the host feed, which paired devices see
/// too, so they carry nothing else. A request carries the four digits the
/// device shows (`match_code`). An enrolled host's pairing QR is version 3:
/// it adds `cloud`, the origin of the Cloud the host is enrolled with.
///
/// 68 (browser downloads list): `browser.downloads.list {tab_id}` returns
/// `{folder, files: [{name, size, modified_ms}]}`, the finished files
/// directly in the tab's downloads folder, newest first, at most 100 (no
/// dot-files, folders or downloads still being written). `folder` is the
/// folder's path for the Mac and empty for a paired device, which needs
/// `view` browser access and sees only its sessions' tabs
/// (`tab_not_found` otherwise); a tab with nowhere to save is `{folder: "",
/// files: []}`. The repository setting `browser.profile` (`"shared"`, the
/// default when unset, or `"own"`) says whether the chats of a repository's
/// worktrees use the Host browser's one shared profile or their own;
/// `repository.settings.get` lists it. `browser.profile.clear {tab_id, scope:
/// "all" | "google"}` → `{cookies, shared}` clears the profile the tab uses
/// (Google's cookies only, or every cookie, the cache and its open sites'
/// storage), on the Mac only (`permission_denied` for a paired device).
/// `browser.signin.open {tab_id}` opens a clean sign-in window at the
/// tab's site, in the person's Chromium browser when they have one, for the
/// shared profile (`no_site` for a tab on none,
/// `signin_unsupported` for a workspace's own), which finishes by itself
/// once a known site's login cookie appears (other sites on Done) and then
/// reloads the tab;
/// `browser.signin.done` quits it gracefully and brings its sign-in in,
/// `browser.signin.cancel` kills it and takes nothing, all three the Mac
/// only; when the window exits its cookies move into the shared profile,
/// and the browser carries on meanwhile. The browser feed's snapshot carries
/// `signin` (bool), `signin_site`, `signin_browser` and `signin_auto`, and
/// `browser.signin.state {open, site?, browser?, auto?, note?, error?}`
/// says when it changes (while open: `browser` the window's browser and
/// `auto` whether it finishes by itself; on closing: `note` what came of
/// it): `site` the one signed in to (while
/// open) or now signed in (on closing), `error` when it could not be.
///
/// 69 (free sessions): a session can run with no workspace. `session.start`
/// without `workspace_id` makes a free session: the Host runs the agent in a
/// scratch folder of its own (`workspace_id` absent or null alike). The
/// session has no workspace, so files, Git and terminals, which are addressed
/// by `workspace_id`, cannot reach it; plan hand-off, retry, continue and
/// revert refuse it with `free_session`. Its messages, history, options,
/// stop and delete work as for any session, and `session.send` resumes it.
/// `attachments.upload` takes `session_id` instead of `workspace_id` and
/// stores into that session's folder. A first message's attachments go to a
/// draft, a scratch folder made before the session: `draft: true` makes one
/// and the answer carries its `draft_id`, `draft_id` adds to it, and
/// `session.start` without `workspace_id` takes `draft_id` and runs in that
/// folder, resolving the message's `attachment` blocks there. Exactly one of
/// `workspace_id`, `session_id`, `draft` and `draft_id` is given to
/// `attachments.upload` (`invalid_request` otherwise). A `draft_id` is the
/// draft's `<date>/<uuid>`, never a path: anything else is `invalid_input`, a
/// missing draft `not_found`, and a draft a session already runs in
/// `invalid_input`. `session.start` with both `draft_id` and `workspace_id` is
/// `invalid_input`. A start that fails leaves its draft for a retry. Drafts
/// are not limited in number: an unsent draft is reclaimed at the next Host
/// start, and not before. A free session is on the host feed like any other,
/// in `session.changed` and the snapshot with `workspace_id: null`, and
/// `session.removed` carries `workspace_id: null` for it. Older clients drop
/// sessions with no workspace.
///
/// A free session moves into a worktree by `session.fork` with target
/// `worktree` and `workspace_id` naming an existing worktree (`invalid_input`
/// when missing, or given with another target; `root_workspace` for a root,
/// `not_found` for an unknown one, `workspace_removed` for a removed one).
/// Only the last exchange of a free session can go, and only a free session
/// can use `worktree` (`fork_unavailable` otherwise); the other targets
/// refuse a free session with `free_session`. A chat moves once: while the
/// session it went to lives, `worktree` is refused with `fork_unavailable`
/// and left out of `fork_targets`. The new session is as any fork's (idle,
/// holding the transcript, agent changeable until its first message) but
/// keeps the source's title (with none, it is left to be titled as any new
/// session is) and the worktree's files as they are. The free session stays,
/// idle, its agent released. A free session's `fork_targets` is `["worktree"]`
/// on its last exchange. Its summary (`session.changed`, the snapshot) and
/// its `session.history` gain `moved_to {session_id, workspace_id, title}`,
/// naming the newest live session forked from it into a live worktree; absent
/// from the summary, `null` in the history, while it has not moved.
///
/// 70 (refused `/clear`): Claude Code refuses a typed `/clear`, `/reset` or
/// `/new`, whose new conversation a reopened chat can't follow. The turn ends
/// with the error code `turn_failed_clear_unsupported`, the session kept, so a
/// client can offer a new chat. Older clients show its message. A prompt
/// refused for a reached usage or spend limit ends the turn the same way,
/// with `turn_failed_usage_limit` and the agent's own message.
///
/// 71 (native modes): `SessionOptions.modes` lists the agent's own modes
/// (`value`, `label`, `description`, `kind` = the agent's `_meta.kind` or
/// null) and replaces `mode`; `modes.ask_first` names the mode that asks
/// before acting (where "Ask first again" and leaving plan go), null without
/// one. `SessionOptions.plan` is Codex's plan switch.
/// `OptionsRequest.mode_id` / `plan` set them. The old `mode` field is refused
/// as an unknown field. `agent.list` defaults carry `mode_id`. Settings
/// `defaults.claude_code.mode` / `defaults.codex.mode` replace
/// `defaults.mode`. Capability `session.native_modes`. `SessionOptions.speed`
/// is the agent's own speed choice for the current model (a choice like
/// `effort`, under the agent's names; `null` when the model offers none), set
/// with `OptionsRequest.speed`; `agent.list` entries carry `speed_by_model`,
/// whose `current` (and a new session's) is the speed it starts at. A
/// Host before this sends no `speed`, so clients show it only when present.
///
/// 72 (archive keeps the checkout): `settings` gains
/// `git.archive_deletes_checkout` (a boolean; unset is on). Off, archiving a
/// worktree hides it: the same refusals but no `workspace_dirty` (nothing is
/// lost), the archive script still runs, and its checkout stays on disk,
/// locked in git, with its branch and checkpoints. `workspace.remove_worktree`
/// takes `keep_checkout`, over the setting, and replies `checkout_kept`; with
/// `keep_checkout: false` it also deletes a hidden worktree for good (its
/// uncommitted changes refused as before, the archive script not run again),
/// and hiding one again is `invalid_input`. A workspace carries
/// `checkout_kept`, true for a hidden worktree, which `workspace.list` and the
/// host feed keep listing (`removed: true`) even without sessions.
/// `workspace.remove` archives its worktrees as the setting says; hiding
/// them, their changes never refuse it. Older clients ignore the fields.
///
/// 73 (restore a worktree): `workspace.restore_worktree {workspace_id}`
/// brings a hidden worktree back as a live one: the same folder and
/// `workspace_id`, its sessions resumable, unlocked in git; it replies with
/// the workspace. `invalid_input` when it isn't archived, when its repository
/// was removed (add it again first), or when its folder is gone or git no
/// longer registers it after `git worktree repair` (delete it instead). Tabs
/// and to-do task links stay gone, the setup script doesn't run again, and its
/// port may change. Capability `workspace.restore_worktree`.
///
/// 74 (remove a repository, deleting its folders): `workspace.remove` takes
/// `keep_checkout`, over the `git.archive_deletes_checkout` setting. Only
/// `false` deletes its hidden worktrees for good too, after the live ones,
/// their uncommitted changes added to `workspace_dirty` without `force` and
/// their agents to `workspace_busy`, all checked before anything changes;
/// absent, the setting decides for the live ones and hidden ones stay. The
/// reply gains `deleted_worktrees`, their ids. A hidden worktree git doesn't
/// register for the repository (after `git worktree repair`) is left, and so
/// is the repository's own folder and any worktree row at or inside it.
/// Older clients ignore the field.
///
/// 75 (review what agents changed): the Host remembers, per Git workspace,
/// the files as the person last kept them. What differs on disk is to
/// review, whichever tool or agent wrote it; what a client writes, and what
/// changes while no agent works, is not. `review.list {workspace_id}` names
/// the files, `review.file {workspace_id, file}` one file's changes with the
/// ids of both sides. `review.keep` and `review.undo {workspace_id, file?,
/// change?, seen?, list_id?}` decide on everything, a file or one change, and answer
/// with a `put_back` that `review.put_back` takes while it is the last.
/// `review_moved` when a side is not the one `seen` names, or the list not
/// the one `list_id` does; undoing everything
/// is `workspace_busy` while an agent works. Each decision sends
/// `workspace.diff_changed`. It starts with a workspace's next turn. Capability
/// `workspace.review`.
/// `agent.writing {tool_call_id, path, start, old_text, append}` carries the
/// text of an edit while the agent still writes it, where the agent sends it
/// (Claude Code): `start` begins it, `old_text` is what it replaces, null for
/// a whole file. A preview only: it is in no snapshot, and a client that
/// missed the start skips the rest. Older clients ignore it.
///
/// 76 (why an agent changed it): with the setting `review.explain_changes` on
/// (unset is off), agents say what each of their changes does and why, once at
/// the end of a turn that changed files. `review.file` gains `reasons`, one
/// for each of `changes` or null, and empty while the setting is off: `{agent, what, why,
/// instead_of, look_at, edited}`, the last true when the change was edited
/// after. They are the agent's words and decide nothing. New ones send
/// `workspace.diff_changed`. The call that brings them is in no session event,
/// snapshot or history. Capability `workspace.review_reasons`.
///
/// 77 (extensions for the Editor): `extensions.list` names the extensions a
/// person can add, from a list inside the Host, and how each stands:
/// `available`, `on` or `off`, and `busy` while it is downloaded. `extensions.add {extension_id}`,
/// `extensions.remove {extension_id}` and `extensions.set {extension_id, on}`
/// answer with the list after them; `extensions.snippets` gives the snippets of those that
/// are on. `extension_offline`, `extension_changed` (the store serves
/// another file than the pinned one) and `extension_failed` say why one was
/// not added. Any move sends `extensions.changed`. Capability `extensions`.
///
/// 78 (formatters): an extension can be of the kind `formatter`, with the
/// `languages` it takes, those it takes some lines of (`line_languages`) and
/// `unsupported`, why it can't run on the Host's computer. `extensions.format
/// {workspace_id, path, language, text, range?}` hands `text` back set out by
/// the one that is on for `language`: `outcome` is `formatted` (`text`),
/// `ignored` or `failed` (`why`, `line`), and `by` tells which version did it
/// and whether it is the project's own. `no_formatter`, `runtime_missing`
/// (Node), `unsupported` and `extension_stopped` are its errors. Nothing is
/// written. Capability `extensions.format`.
pub const PROTOCOL_REVISION: u32 = 78;

/// Oldest client revision this Host serves. Raise only after a release that
/// reported `client_deprecated`-era clients (see the R9 design, §5.5).
pub const MIN_CLIENT_REVISION: u32 = 1;

/// Optional features this Host serves, in Zwiim vocabulary. Clients ignore
/// names they do not know and degrade to "limited" for names they need but
/// do not find. [`capabilities`] adds the ones that depend on the computer.
pub const CAPABILITIES: &[&str] = &[
    "workspace.browse",
    "workspace.worktrees",
    "workspace.continue",
    "files.write",
    "git",
    "git.pr",
    "terminal",
    "terminal.agent",
    "session.options",
    "session.effort_by_model",
    "session.usage",
    "session.commands",
    "host.lan_endpoint",
    "agent.setup",
    "host.update",
    "host.update.channel",
    "host.diagnostics",
    "agent.auth",
    "workspace.publish",
    "workspace.clone",
    "attachments",
    "file_ranges",
    "files.guard_hidden",
    "session.plan_hand_off",
    "session.revert",
    "session.revert.chat",
    "agent.subagents",
    "session.background",
    "github.auth",
    "subagent.started_at",
    "background.tokens",
    "workspace.conflicts",
    "workspace.resolve_conflicts",
    "session.retry",
    "host.instructions",
    "settings",
    "settings.git",
    "settings.prompts",
    "repository.settings",
    "workspace.run_script",
    "workspace.previews",
    "settings.advanced",
    "host.folders",
    "session.follow_ups",
    "session.steer",
    "git.pr_auto_merge",
    "workspace.remove",
    "workspace.resolve_conflicts.github",
    "agent.progress",
    "session.continue_plan",
    "workspace.layout",
    "session.fork",
    "session.transcript_remove",
    "session.set_agent",
    "repository.settings_import",
    "browser",
    "downloads",
    "session.fast",
    "git.discard",
    "playbooks",
    "workspace.tree_filter",
    "files.find",
    "files.search",
    "files.rename",
    "files.delete",
    "git.diff_scopes",
    "git.log_graph",
    "terminal.rename",
    "workspace.worktree_options",
    "agent.custom",
    "host.recent_projects",
    "agent.manage_download",
    "connector.sign_in",
    "connector.catalog",
    "connector.registry",
    "connector.import",
    "settings.delegation",
    "device.pair_approval",
    "session.free",
    "session.native_modes",
    "workspace.restore_worktree",
    "workspace.review",
    "workspace.review_reasons",
    "extensions",
    "extensions.format",
];

/// What this Host serves: [`CAPABILITIES`], `connector.stdio` where local
/// connectors can be sandboxed, and `connector.apps` and `agent_ui` where a
/// desktop on this computer can show MCP Apps and Agent UI.
pub fn capabilities() -> Vec<&'static str> {
    let mut all = CAPABILITIES.to_vec();
    if crate::connectors::local::seatbelt::supported().is_ok() {
        all.push("connector.stdio");
    }
    if cfg!(target_os = "macos") {
        all.push("connector.apps");
        all.push("agent_ui");
    }
    all
}

/// What a client says about itself. Every field is optional so a partial or
/// newer introduction still parses.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct ClientInfo {
    /// `desktop` | `mobile` | anything a future client calls itself.
    #[serde(default)]
    pub app: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub build: Option<String>,
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub revision: Option<u32>,
    #[serde(default)]
    pub capabilities: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
struct HelloParams {
    #[serde(default)]
    client: Option<ClientInfo>,
}

/// Parse a hello body without ever failing: empty, `{}`, malformed or
/// unknown-shaped bodies all mean "the client did not say".
pub fn parse_hello_client(body: &[u8]) -> Option<ClientInfo> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return None;
    }
    serde_json::from_slice::<HelloParams>(body)
        .ok()
        .and_then(|p| p.client)
}

/// The Host's verdict for a declared client. `None` when the client did not
/// declare a revision (an older client): the SDK then decides on its own.
pub fn client_verdict(client: Option<&ClientInfo>) -> Option<&'static str> {
    let revision = client?.revision?;
    Some(if revision < MIN_CLIENT_REVISION {
        "update_required"
    } else {
        "compatible"
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_body_is_lenient() {
        assert_eq!(parse_hello_client(b""), None);
        assert_eq!(parse_hello_client(b"  \n"), None);
        assert_eq!(parse_hello_client(b"{}"), None);
        assert_eq!(parse_hello_client(b"not json"), None);
        assert_eq!(parse_hello_client(br#"{"client": 5}"#), None);
        let c = parse_hello_client(
            br#"{"client":{"app":"mobile","version":"0.2.0","revision":1,
                "capabilities":["session.usage","from.the.future"],"new_field":true},
                "also_new":1}"#,
        )
        .unwrap();
        assert_eq!(c.app.as_deref(), Some("mobile"));
        assert_eq!(c.revision, Some(1));
        assert_eq!(c.capabilities.len(), 2);
    }

    #[test]
    fn verdict_follows_minimum_revision_only() {
        assert_eq!(client_verdict(None), None);
        let undeclared = ClientInfo::default();
        assert_eq!(client_verdict(Some(&undeclared)), None);
        let at_min = ClientInfo {
            revision: Some(MIN_CLIENT_REVISION),
            ..Default::default()
        };
        assert_eq!(client_verdict(Some(&at_min)), Some("compatible"));
        let newer = ClientInfo {
            revision: Some(PROTOCOL_REVISION + 5),
            ..Default::default()
        };
        assert_eq!(client_verdict(Some(&newer)), Some("compatible"));
        if MIN_CLIENT_REVISION > 0 {
            let old = ClientInfo {
                revision: Some(MIN_CLIENT_REVISION - 1),
                ..Default::default()
            };
            assert_eq!(client_verdict(Some(&old)), Some("update_required"));
        }
    }

    #[test]
    fn plan_hand_off_is_served() {
        assert!(CAPABILITIES.contains(&"session.plan_hand_off"));
    }

    #[test]
    fn revert_is_served() {
        assert!(CAPABILITIES.contains(&"session.revert"));
    }

    #[test]
    fn revert_chat_is_served() {
        assert!(CAPABILITIES.contains(&"session.revert.chat"));
    }

    #[test]
    fn subagents_are_served() {
        assert!(CAPABILITIES.contains(&"agent.subagents"));
        // Sub-agent events and fields are a revision bump.
        const _: () = assert!(PROTOCOL_REVISION >= 4);
    }

    #[test]
    fn background_is_served() {
        assert!(CAPABILITIES.contains(&"session.background"));
        const _: () = assert!(PROTOCOL_REVISION >= 5);
        // How a background launch ended is a field of revision 6.
        const _: () = assert!(PROTOCOL_REVISION >= 6);
    }

    #[test]
    fn subagent_totals_are_a_revision() {
        // A launch's `subagent.tokens` and `subagent.tool_uses`.
        const _: () = assert!(PROTOCOL_REVISION >= 7);
    }

    #[test]
    fn the_keep_awake_feed_is_a_revision() {
        // `host.keep_awake_changed` and the snapshot's `keep_awake`.
        const _: () = assert!(PROTOCOL_REVISION >= 8);
    }

    #[test]
    fn github_sign_in_is_served() {
        assert!(CAPABILITIES.contains(&"github.auth"));
        const _: () = assert!(PROTOCOL_REVISION >= 9);
    }

    #[test]
    fn hidden_file_guard_is_served() {
        assert!(CAPABILITIES.contains(&"files.guard_hidden"));
        const _: () = assert!(PROTOCOL_REVISION >= 31);
    }

    #[test]
    fn repository_settings_import_is_served() {
        assert!(CAPABILITIES.contains(&"repository.settings_import"));
        const _: () = assert!(PROTOCOL_REVISION >= 32);
    }

    #[test]
    fn the_browser_is_served() {
        assert!(CAPABILITIES.contains(&"browser"));
        const _: () = assert!(PROTOCOL_REVISION >= 33);
    }

    #[test]
    fn opencode_is_revision_34() {
        const _: () = assert!(PROTOCOL_REVISION >= 34);
    }

    #[test]
    fn the_agents_tab_is_told_from_revision_35() {
        const _: () = assert!(PROTOCOL_REVISION >= 35);
    }

    #[test]
    fn search_engines_are_revision_36() {
        const _: () = assert!(PROTOCOL_REVISION >= 36);
    }

    #[test]
    fn fast_mode_is_revision_37() {
        const _: () = assert!(PROTOCOL_REVISION >= 37);
        assert!(CAPABILITIES.contains(&"session.fast"));
    }

    #[test]
    fn fork_agent_change_is_revision_38() {
        const _: () = assert!(PROTOCOL_REVISION >= 38);
        assert!(CAPABILITIES.contains(&"session.set_agent"));
    }

    #[test]
    fn discarding_a_file_is_revision_39() {
        assert!(CAPABILITIES.contains(&"git.discard"));
        assert!(PROTOCOL_REVISION >= 39);
    }

    #[test]
    fn playbooks_are_revision_40() {
        assert!(PROTOCOL_REVISION >= 40);
        assert!(CAPABILITIES.contains(&"playbooks"));
    }

    #[test]
    fn creating_a_playbook_is_revision_41() {
        assert!(PROTOCOL_REVISION >= 41);
    }

    #[test]
    fn answering_an_items_question_is_revision_42() {
        assert!(PROTOCOL_REVISION >= 42);
    }

    #[test]
    fn the_automations_canvas_fields_are_revision_43() {
        assert!(PROTOCOL_REVISION >= 43);
    }

    #[test]
    fn settling_an_item_waiting_on_the_person_is_revision_44() {
        assert!(PROTOCOL_REVISION >= 44);
    }

    #[test]
    fn playbook_files_are_revision_45() {
        assert!(PROTOCOL_REVISION >= 45);
    }

    #[test]
    fn connectors_are_revision_46() {
        assert!(PROTOCOL_REVISION >= 46);
    }

    #[test]
    fn the_agents_library_is_revision_58() {
        assert!(PROTOCOL_REVISION >= 58);
        assert!(CAPABILITIES.contains(&"agent.custom"));
        assert!(CAPABILITIES.contains(&"host.recent_projects"));
    }

    #[test]
    fn local_connectors_are_revision_62_and_a_capability_only_where_sandboxed() {
        const _: () = assert!(PROTOCOL_REVISION >= 62);
        // Not in the fixed list: it depends on this computer.
        assert!(!CAPABILITIES.contains(&"connector.stdio"));
        assert_eq!(
            capabilities().contains(&"connector.stdio"),
            crate::connectors::local::seatbelt::supported().is_ok()
        );
    }

    #[test]
    fn connector_apps_are_revision_63_and_a_capability_on_macos() {
        const _: () = assert!(PROTOCOL_REVISION >= 63);
        // Not in the fixed list: only a macOS desktop can show them yet.
        assert!(!CAPABILITIES.contains(&"connector.apps"));
        assert_eq!(
            capabilities().contains(&"connector.apps"),
            cfg!(target_os = "macos")
        );
    }

    #[test]
    fn agent_ui_is_revision_64_and_a_capability_on_macos() {
        const _: () = assert!(PROTOCOL_REVISION >= 64);
        // Not in the fixed list: only a macOS desktop draws it yet.
        assert!(!CAPABILITIES.contains(&"agent_ui"));
        assert_eq!(
            capabilities().contains(&"agent_ui"),
            cfg!(target_os = "macos")
        );
    }

    #[test]
    fn connector_catalog_is_revision_61() {
        assert!(PROTOCOL_REVISION >= 61);
        assert!(CAPABILITIES.contains(&"connector.catalog"));
    }

    #[test]
    fn connector_registry_is_a_capability_of_revision_61() {
        assert!(PROTOCOL_REVISION >= 61);
        assert!(CAPABILITIES.contains(&"connector.registry"));
    }

    #[test]
    fn connector_import_is_a_capability_of_revision_61() {
        assert!(PROTOCOL_REVISION >= 61);
        assert!(CAPABILITIES.contains(&"connector.import"));
    }

    #[test]
    fn connector_sign_in_is_revision_60() {
        assert!(PROTOCOL_REVISION >= 60);
        assert!(CAPABILITIES.contains(&"connector.sign_in"));
    }

    #[test]
    fn agent_download_control_is_revision_59() {
        assert!(PROTOCOL_REVISION >= 59);
        assert!(CAPABILITIES.contains(&"agent.manage_download"));
    }

    #[test]
    fn worktree_options_are_revision_57() {
        assert!(PROTOCOL_REVISION >= 57);
        assert!(CAPABILITIES.contains(&"workspace.worktree_options"));
    }

    #[test]
    fn terminal_exit_codes_and_rename_are_revision_56() {
        assert!(PROTOCOL_REVISION >= 56);
        assert!(CAPABILITIES.contains(&"terminal.rename"));
    }

    #[test]
    fn the_log_graph_is_revision_55() {
        assert!(PROTOCOL_REVISION >= 55);
        assert!(CAPABILITIES.contains(&"git.log_graph"));
    }

    #[test]
    fn diff_scopes_are_revision_54() {
        assert!(PROTOCOL_REVISION >= 54);
        assert!(CAPABILITIES.contains(&"git.diff_scopes"));
    }

    #[test]
    fn the_files_panel_ops_are_revision_53() {
        assert!(PROTOCOL_REVISION >= 53);
        for cap in [
            "workspace.tree_filter",
            "files.find",
            "files.search",
            "files.rename",
            "files.delete",
        ] {
            assert!(CAPABILITIES.contains(&cap), "{cap}");
        }
    }

    #[test]
    fn grants_are_revision_47() {
        assert!(PROTOCOL_REVISION >= 47);
    }

    #[test]
    fn executions_are_revision_48() {
        assert!(PROTOCOL_REVISION >= 48);
    }

    #[test]
    fn connector_approvals_are_revision_49() {
        assert!(PROTOCOL_REVISION >= 49);
    }

    #[test]
    fn connector_tool_switches_are_revision_50() {
        assert!(PROTOCOL_REVISION >= 50);
    }

    #[test]
    fn connector_switches_are_revision_51() {
        assert!(PROTOCOL_REVISION >= 51);
    }

    #[test]
    fn the_agent_list_feed_is_a_revision() {
        // `agent.list_changed`.
        const _: () = assert!(PROTOCOL_REVISION >= 52);
    }

    #[test]
    fn deleting_a_repositorys_folders_is_revision_74() {
        // `workspace.remove`'s `keep_checkout` and `deleted_worktrees`.
        const _: () = assert!(PROTOCOL_REVISION >= 74);
    }

    #[test]
    fn restoring_a_worktree_is_revision_73() {
        assert!(CAPABILITIES.contains(&"workspace.restore_worktree"));
        const _: () = assert!(PROTOCOL_REVISION >= 73);
    }

    #[test]
    fn keeping_the_checkout_is_revision_72() {
        // `git.archive_deletes_checkout`, `keep_checkout` and `checkout_kept`.
        const _: () = assert!(PROTOCOL_REVISION >= 72);
    }

    #[test]
    fn free_sessions_are_revision_69() {
        assert!(CAPABILITIES.contains(&"session.free"));
        const _: () = assert!(PROTOCOL_REVISION >= 69);
    }

    #[test]
    fn the_browser_downloads_list_is_revision_68() {
        // `browser.downloads.list`.
        const _: () = assert!(PROTOCOL_REVISION >= 68);
    }

    #[test]
    fn native_modes_are_revision_71() {
        assert!(CAPABILITIES.contains(&"session.native_modes"));
        const _: () = assert!(PROTOCOL_REVISION >= 71);
    }

    #[test]
    fn the_refused_clear_code_is_revision_70() {
        // `turn_failed_clear_unsupported`.
        const _: () = assert!(PROTOCOL_REVISION >= 70);
    }

    #[test]
    fn session_delegation_is_revision_66() {
        // A session snapshot's `delegation`.
        const _: () = assert!(PROTOCOL_REVISION >= 66);
    }

    #[test]
    fn the_delegation_switch_is_revision_65() {
        assert!(CAPABILITIES.contains(&"settings.delegation"));
        const _: () = assert!(PROTOCOL_REVISION >= 65);
    }

    #[test]
    fn downloads_are_served() {
        assert!(CAPABILITIES.contains(&"downloads"));
        const _: () = assert!(PROTOCOL_REVISION >= 33);
    }

    #[test]
    fn subagent_start_is_served() {
        assert!(CAPABILITIES.contains(&"subagent.started_at"));
        const _: () = assert!(PROTOCOL_REVISION >= 10);
    }

    #[test]
    fn background_tokens_are_served() {
        assert!(CAPABILITIES.contains(&"background.tokens"));
        const _: () = assert!(PROTOCOL_REVISION >= 11);
    }

    #[test]
    fn conflicts_are_served() {
        assert!(CAPABILITIES.contains(&"workspace.conflicts"));
        // `workspace.conflicts_changed` and the snapshot's `conflicts`.
        const _: () = assert!(PROTOCOL_REVISION >= 12);
    }

    #[test]
    fn resolve_conflicts_is_served() {
        assert!(CAPABILITIES.contains(&"workspace.resolve_conflicts"));
        // `workspace.resolving_changed` and the snapshot's `resolving`.
        assert!(PROTOCOL_REVISION >= 13);
    }

    #[test]
    fn compat_advertises_session_retry() {
        assert!(CAPABILITIES.contains(&"session.retry"));
        // `session.retry`, `session.retry_in_new_chat`, `last_error.code`
        // `agent_unreachable` and the snapshot's `reconnecting`.
        assert!(PROTOCOL_REVISION >= 14);
    }

    #[test]
    fn compat_advertises_host_instructions() {
        assert!(CAPABILITIES.contains(&"host.instructions"));
        assert!(PROTOCOL_REVISION >= 15);
    }

    #[test]
    fn compat_advertises_settings() {
        assert!(CAPABILITIES.contains(&"settings"));
        // `settings.get` / `settings.update` and `agent.list`'s `default` and
        // `defaults`.
        assert!(PROTOCOL_REVISION >= 16);
    }

    #[test]
    fn compat_advertises_git_settings() {
        assert!(CAPABILITIES.contains(&"settings.git"));
        // `git.*` settings and `workspace.remove_worktree`'s `branch`,
        // `branch_deleted` and `branch_kept_reason`.
        assert!(PROTOCOL_REVISION >= 17);
    }

    #[test]
    fn compat_advertises_prompt_settings() {
        assert!(CAPABILITIES.contains(&"settings.prompts"));
        assert!(CAPABILITIES.contains(&"repository.settings"));
        // `prompts.pull_request` and `prompts.branch_name`.
        assert!(PROTOCOL_REVISION >= 19);
    }

    #[test]
    fn compat_advertises_advanced_settings() {
        assert!(CAPABILITIES.contains(&"settings.advanced"));
        assert!(CAPABILITIES.contains(&"host.folders"));
        // `terminal.scrollback`, `git.push_sets_upstream` and `host.folders`.
        assert!(PROTOCOL_REVISION >= 20);
    }

    #[test]
    fn compat_advertises_follow_ups() {
        assert!(CAPABILITIES.contains(&"session.follow_ups"));
        // `session.follow_up*` and sessions' `follow_ups`.
        assert!(PROTOCOL_REVISION >= 21);
    }

    #[test]
    fn compat_advertises_steer() {
        assert!(CAPABILITIES.contains(&"session.steer"));
        // `session.follow_up`'s `steer` and `agent.steered`.
        assert!(PROTOCOL_REVISION >= 22);
    }

    #[test]
    fn compat_advertises_auto_merge() {
        assert!(CAPABILITIES.contains(&"git.pr_auto_merge"));
        // `git.pr_auto_merge` and `merge.auto` / `merge.auto_available`.
        assert!(PROTOCOL_REVISION >= 23);
    }

    #[test]
    fn compat_advertises_workspace_removal() {
        assert!(CAPABILITIES.contains(&"workspace.remove"));
        assert!(PROTOCOL_REVISION >= 24);
    }

    #[test]
    fn compat_advertises_github_conflicts() {
        assert!(CAPABILITIES.contains(&"workspace.resolve_conflicts.github"));
        assert!(PROTOCOL_REVISION >= 25);
    }

    #[test]
    fn compat_advertises_agent_progress() {
        assert!(CAPABILITIES.contains(&"agent.progress"));
        // `agent.progress` and the snapshot's `progress`.
        assert!(PROTOCOL_REVISION >= 26);
    }

    #[test]
    fn compat_reports_update_blockers() {
        // `host.update.status` blockers and `starting`.
        assert!(PROTOCOL_REVISION >= 27);
    }

    #[test]
    fn compat_advertises_workspace_layout() {
        assert!(CAPABILITIES.contains(&"workspace.layout"));
        // `workspace.group_*` and `workspace.layout_set`.
        assert!(PROTOCOL_REVISION >= 28);
    }

    #[test]
    fn compat_advertises_session_fork() {
        assert!(CAPABILITIES.contains(&"session.fork"));
        // `session.fork`, `fork_targets` and `forked_from`.
        assert!(PROTOCOL_REVISION >= 29);
    }

    #[test]
    fn compat_advertises_session_transcript_remove() {
        assert!(CAPABILITIES.contains(&"session.transcript_remove"));
        // `pending_transcript`, `forked_from.worktree` and the op itself.
        const _: () = assert!(PROTOCOL_REVISION >= 30);
    }

    #[test]
    fn compat_advertises_workspace_review() {
        assert!(CAPABILITIES.contains(&"workspace.review"));
        assert!(CAPABILITIES.contains(&"workspace.review_reasons"));
        const _: () = assert!(PROTOCOL_REVISION >= 76);
    }

    #[test]
    fn compat_advertises_extensions() {
        assert!(CAPABILITIES.contains(&"extensions"));
        assert!(CAPABILITIES.contains(&"extensions.format"));
        const _: () = assert!(PROTOCOL_REVISION >= 78);
    }

    #[test]
    fn capabilities_are_unique_zwiim_names() {
        let mut seen = std::collections::HashSet::new();
        for c in CAPABILITIES {
            assert!(seen.insert(c), "duplicate capability {c}");
            assert!(!c.contains("acp"), "capabilities use Zwiim vocabulary");
        }
    }
}
