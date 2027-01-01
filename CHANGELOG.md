# Changelog

Every Zwiim release (Host and Desktop share the version) has a section here;
its text becomes the release notes and the `notes` of `release.json`
(`scripts/release/notes.mjs`). Each section carries all eight headings, in
this order; write "None." under one with nothing to say. The mobile app shares
the version; its store build numbers are listed under Compatibility.

## [Unreleased]

### Added
- Desktop: Editor, a view of any worktree for reading and changing code with the agent beside it. The Editor button sits at the end of the panel's tabs (⌥⌘E). Its title row has the worktree, Go to file, a toggle for each panel and the switch back to Chat; files and changes share the left column, the conversation has the right one, and a status bar says the branch and how the open file stands. Git and the browser open as tabs beside the files. As the window narrows the files fold away first, then the conversation, which leaves its session, a button to show it and the message box on one row. The composer is on screen at every width, and typing not yet sent or saved survives the switch. Every part is reachable from the keyboard (F6).
- Desktop: the Editor's code is Monaco, the editor VS Code is made of. Files are typed in at once, with several carets (⌘D), folding, the function you are in kept at the top, brackets that close themselves, suggestions from the words of open files, matching brackets in one color, ⌘/ to comment a line and the whole file small at the right edge, in Zwiim's own code themes. Undo lasts through a switch of view; what the agent writes is one step of it. A file's changes are read in one column or side by side, with what is far from them hidden; ⌘E goes to the same line in the text. ⌃G, or `:12` in ⌘P, goes to a line, and long lines can wrap. It loads when the Editor first shows code, and takes about 80 MB more memory then.
- Desktop: drive the agent from the Editor's code. Select lines and Ask (⌘L) about them, leave a Note (⌘⇧M) that waits in the composer, or have them Edited (⌘I): the change shows in place with Keep and Undo, and Undo leaves alone what you saved meanwhile. Selected lines go with what you type in the composer. An approval of an edit shows on the file it would change, before anything is written. Follow shows each file as the agent changes it, with its edit tool or a terminal command, and keeps a tab for each, until you click, scroll or type in the code; the bar names the file and line that changed last.
- Desktop: review what an agent changed, in the Editor. Every change waits under a row with Ask, Undo and Keep, whichever agent made it and even when it used a terminal command; a bar steps through them across files (J, K, Y, N, A), the list of changes switches between To review and All changes, and the last decision can be put back. What you write yourself is never in it, an undo keeps it, and the commit sheet shows which files are still to review. While Claude Code writes an edit, its text shows in the file as it comes. Needs a Git repository and this version's Host; it starts with the agent's next turn.
- Desktop: every change to review can say what it does and, opened, why, once you turn on Explain each change (Settings, Agents & models; off at first): what the agent gives as its reason, the way it turned down, and what it is unsure of, apart from what Zwiim checked itself (W opens it). Where it said nothing there is Ask why, and an undo offers to tell the agent why. The agent writes these at the end of each turn that changed files, which costs a few hundred tokens a turn; off, it costs nothing. They show in the Editor only, never in a chat or on the phone.
- Desktop: Editor theme, a theme for the Editor's code alone with its own background, one for light and one for dark (Settings, Appearance). 64 to choose from, among them Dark+ and Light+ from VS Code, Dracula, Tokyo Night, Nord, Monokai and Gruvbox. In ⌘K, Editor theme shows each on the open file as you go through them. Colors that say added, removed or kept stay readable on all of them.
- Desktop: extensions for the Editor (Settings, Extensions). Add snippets for JavaScript, React, Angular, Vue, Next.js, NestJS, Vitest, Python, Go, PHP, Laravel, Ruby, Flutter, Swift, Bash and Markdown, made for VS Code, and they are among the suggestions as you type. The list is Zwiim's, each tried with this version; the Host downloads one when you add it and opens it only if it is the file that was tried. None of the code in these runs. Needs this version's Host.
- Desktop: Prettier is among the Editor's extensions, unchanged from VS Code. **Format file** (⇧⌥F) then takes web code, JSON, Markdown and YAML by your project's own rules, with the project's own version where it is installed, and **Format selection** (⌘K, or ⌥⇧⌘F) takes only the lines selected. Both are in the right-click menu. What it made is one step to take back, not saved. It runs only while you format, in a sandbox: it can read the worktree, and can't write, reach the network or start a program. Needs a Mac and Node, which Zwiim can get for itself.
- Desktop: JSON in the Editor. Mistakes are marked as you type, and Format file (⇧⌥F, or ⌘K) lays the file out as one step you can take back. It waits while the file has an agent's changes left to review.
- Protocol revision 78: `extensions.format` (capability `extensions.format`), and `languages`, `line_languages` and `unsupported` for an extension.
- Protocol revision 77: `extensions.list`, `extensions.add`, `extensions.remove`, `extensions.set`, `extensions.snippets` (capability `extensions`) and the `extensions.changed` event.
- Protocol revision 76: `review.file` gives `reasons` (capability `workspace.review_reasons`), from the `explain_changes` tool agents get in a Git repository while the setting `review.explain_changes` is on (unset is off).
- Protocol revision 75: `review.list`, `review.file`, `review.keep`, `review.undo`, `review.put_back` (capability `workspace.review`) and the `agent.writing` event.

### Changed
- Desktop: an open file's text, page and changes can be focused and scrolled from the keyboard. A file deleted while it is open shows the lines its deletion removed instead of an error.
- Desktop: an approval has one filled answer, allowing it once; Always Allow is outlined. In a narrow composer the model's chip drops whole words instead of cutting them to a letter.

### Fixed
- Desktop: a GPL-licensed code theme (Aurora X) that came along with the highlighter, and could not be chosen, is no longer in the app.
- Desktop: seven GPL-licensed grammars that came along with the highlighter are no longer in the app. Ada, AutoHotkey 2, gnuplot, nginx, Org, Racket and V code now shows without colors.
- Desktop: comments that come after code on a line are colored as comments, in the Editor, the transcript and the file viewer. In the Mac app their words were colored as code, in half the languages tried.
- Desktop: the window no longer freezes while code is colored. An edit colors the lines it changes instead of the whole file, a long file is colored a little at a time, and a file already colored keeps its colors in another view. In a file of 2,800 lines each pause in typing used to stop the window for half a second or more. Opening a long file in the Chat view draws only the lines near the screen.
- Desktop: the keys drawn on filled buttons can be read, and no white square shows where two scrollbars meet.
- Desktop: a file marked viewed in Diff stops being viewed whenever its lines change. A line rewritten for another kept the mark before, because only the counts were compared. Files whose changes cannot be compared (binary or too large) lose the mark on any change in the worktree.

### Security
- None.

### Compatibility
- None.

### Provider changes
- None.

### Migration notes
- None.

### Known limitations
- Desktop: Undo after an Edit is for the file it was asked in; other files the agent changed in that turn are undone from their changes. A result waiting for Keep or Undo is forgotten when the app closes (the change itself stays).

## [0.2.7]

### Added
- Desktop: Chats. A new switch under the sidebar's header chooses Workspaces or Chats (⌥⌘1, ⌥⌘2). Chats lists the sessions that have no workspace, as Pinned, Today and Earlier, each with a ⋯ menu (Pin, Delete), and shows them as tabs with the Browser beside them. A new chat (⌥⌘N from anywhere) starts on a page with the composer in the middle and starters under it; "where it runs" is its first control and starts at No workspace, or a recent worktree, which makes it a regular session. The first send fades the page into the chat. A Host without free sessions shows only Workspaces. A chat moves into a worktree once, from "Move to worktree…" in its bar, its ⋯ menu, ⌘K, or by dragging it onto Workspaces: a new session there carries it on with a summary, and the chat stays, dimmed, saying where it went. A chat has the Connectors plug too: it lists the connectors that are on for every workspace, which chats already used, says why each of the others isn't on in chats, and a connector added there is allowed for every workspace.
- A session can run with no workspace: `session.start` without `workspace_id` runs the agent in a scratch folder of its own that the Host makes and removes with the session. Such a session can be sent to, resumed after a Host restart, listed and deleted. It has no workspace, so files, Git and terminals cannot reach it; plan hand-off, retry, continue and revert refuse it with `free_session`. Its last exchange can move into an existing worktree (`session.fork`, target `worktree`): the chat carries over as a transcript to a new session there, and the free session stays, saying where it went (once: it does not move again while that session lives).
- Phone: chats. On a Host with chats the Sessions tab has a Workspaces | Chats switch, as Desktop's sidebar does, kept per Host; the segment not shown counts what waits on you, and the review bar covers both. New chat is the first row of the Chats view, with no workspace to pick; it can attach files. The Sessions title and its + are gone: each view starts with its own New session or New chat row. A chat opens like any session, attaches files, moves once into a worktree from its ⋯ menu (the new session opens and carries the draft; the chat says where it went) and is deleted from the same menu. It has no worktree tools, retry, Continue or plan hand-off.
- Desktop and phone: an agent's own speed choice shows where its adapter offers one, under the adapter's names (Codex: Standard, Fast, Ultrafast, as the model allows). Claude Code's Fast switch is unchanged.

### Changed
- Desktop: Workspaces no longer has a New session button. A session starts from the + on a worktree's row, the tab bar's + or ⌘N. A new session in a worktree starts on the same page as a new chat, with starters for the worktree. ⌘T is now called New tab.
- Desktop: the mode picker lists each agent's own modes under its own names (Claude Code's Accept edits and Auto, Codex's Read-only and Auto review, Gemini's modes). New chats start in the agent's own mode (Claude Code: Manual) instead of Auto. Codex's Plan is its own switch.
- Phone: the mode control lists each agent's own modes; turning on an agent's full-access mode asks first.
- Desktop: removing a repository asks in a dialog like archiving a worktree, with a Delete the folders switch that starts as the archive setting says. On, every worktree folder Zwiim made for the repository is deleted, archived ones too; off, its worktrees are hidden with every file kept. The repository's own folder is never touched, and its sessions stay readable. `workspace.remove` takes `keep_checkout` and replies `deleted_worktrees` (protocol revision 74).

### Fixed
- Desktop: the sidebar's Workspaces tree reads as a tree and gives names their room. A worktree starts under its repository's name and shows only its name, with a dot while a session works, needs you (with a halo, so not by colour alone) or failed; its session count is in its tooltip and, for screen readers, its name. A row's actions (⋯, +, archive, new worktree) take no width until it is hovered or holds keyboard focus. Every repository has an icon, so names line up and no longer move when an agent starts, and every row is 32px. A repository being dragged lifts with its worktrees as one block. A group's count says what it counts to a screen reader.
- Desktop: the model picker opens on the model in use instead of its top, keeps the agent tabs in place while the models scroll, fades the list's edge where there is more, keeps unavailable agents' names readable, and lays every row out alike: a model shows its effort beside its name, and Thinking, Mode and Speed are rows that open a side menu of every value, with Fast and Codex's Plan mode as switch rows.

### Security
- None.

### Compatibility
- Protocol revision 69, capability `session.free`: `session.start`'s `workspace_id` is optional (absent or null starts a free session). `attachments.upload` takes `session_id` instead of `workspace_id` (exactly one) and stores into that session's folder; with `draft: true` it makes a draft folder for a free session's first message and answers its `draft_id`, which later uploads (`draft_id`) and `session.start` (`draft_id`, free sessions only) take. The host feed lists a free session in `session.changed` and the snapshot with `workspace_id: null`, and `session.removed` carries `workspace_id: null` for it; clients from before drop sessions with no workspace. `session.fork` gains the target `worktree` and `workspace_id` (the worktree), and a free session's summary and `session.history` gain `moved_to`.
- Protocol revision 71: session modes are the agent's own (`modes`, `mode_id`). Apps from before revision 71 lose the mode picker against this Host until updated; a new app on an older Host shows no mode picker.

### Provider changes
- Claude Code: `@agentclientprotocol/claude-agent-acp` 0.99.0 → 0.119.2, with `@anthropic-ai/claude-agent-sdk` 0.3.312 → 0.3.355.
- Codex: `@agentclientprotocol/codex-acp` 2.13.0 → 2.16.1, with `@openai/codex` 0.172.0 → 0.178.0, and a refreshed bundled model catalog.

### Migration notes
- A Host-wide default mode moves once to Claude Code's and Codex's own default (Auto → their full-access mode, Plan → Claude Code's Plan).

### Known limitations
- A free session's first-message files wait in a draft folder that is not limited in number: a draft never sent is removed at the next Host start, and not before.

## [0.2.6]

### Added
- The phone needs no account: it pairs with a Mac by scanning its code, and the Mac's owner clicks Allow. Both screens show the same four digits, made from that pairing's own encrypted handshake, so a phone that copied the code from a photo is caught; a code scanned by a second phone warns on the Mac ("Another phone also scanned this code"). Removing a phone on the Mac cuts it off at once, through the Cloud too. The phone keeps its own list of paired Macs (long-press one to remove it), with presence from each Mac's Cloud, and a Mac's code names its Cloud, so the store app works with self-hosted Clouds. Phones already paired keep the Mac they opened last; any other Mac is scanned once more. The Cloud asks the Mac, per ticket, whether a phone may connect, and counts its traffic against the Mac owner's plan; it stores nothing new. The Cloud also gains `DELETE /v1/account` (the account, its hosts and its usage), for the desktop to use later.
- The Browser tab's agent steps strip folds to its header row (the chevron at its right), keeping the step count, ▶ and Live; Zwiim remembers which.
- The Browser's ⋯ menu has Downloads…: the files the shown tab downloaded (this chat's, or your own Downloads), newest first, with their size and time. On this Mac each opens, shows in Finder or copies its path; a program (an installer, a script, an app) is only shown in Finder. With a Mac elsewhere, each copies its name.

### Changed
- The built-in browser runs full Chrome for Testing with no window (`--headless=new`) instead of the headless shell, so sites see a real Chrome: client hints (`Sec-CH-UA`), plugins and `window.chrome`. It no longer hides that it is automated. The first start downloads it once more (about 200 MB) and removes the old engine.
- The built-in browser is one browser: your own tabs and every workspace's chats share one profile, kept by Zwiim encrypted with its own keychain key, so signing in once in any chat signs in all of them and survives a restart. Chrome's own profile keeps none of it, so an engine update no longer asks for your Mac password. A repository can give its worktrees' chats a profile of their own (Settings › Repository › Browser profile); their sign-ins are kept for the workspace on their own. Downloads from a chat still end in the chat's folder.
- The Browser's ⋯ menu can clear the profile the shown tab uses: Clear Google cookies… signs out of Google, Gmail and YouTube only; Clear cookies… signs out of everything and clears the cache. The confirm names the profile (shared by all workspaces, or this workspace's own).
- The Browser's ⋯ menu has Sign in to this site…: sites such as Google and X refuse a login in a browser an app drives, so Zwiim opens a normal window of your own Chromium browser (your default one if it is Chromium, else Chrome, Brave, Edge, Chromium or Vivaldi, else its own Chrome for Testing), on a fresh profile of its own and nothing controlling it, at the shown tab's site. Your own windows of that browser are left alone. On X/Twitter, Google, YouTube, LinkedIn, Reddit, GitHub, Facebook and Instagram Zwiim sees the login (it can take up to about 30 seconds) and finishes by itself; on other sites click Done when you're logged in (or quit the window with ⌘Q). Only that site's cookies (and its sign-in provider's, such as Google's) are brought into the shared profile, the window's profile is deleted and the tab reloads; Zwiim says what came in ("Signed in to x.com.", "Imported 12 cookies from…"). Cancel takes nothing, and after 15 minutes it is called off. The browser and agents carry on meanwhile.

### Fixed
- The Diff tab's review list uses the panel's full width; in a wide panel its rows and opened changes no longer stop short with empty space on the right.
- A browser tab with a long title no longer pushes its close button out of the tab or over the + button; the title is cut short instead.

### Security
- A new phone gets in only when the Mac's owner allows it, comparing four digits from the pairing's own handshake; the pairing code reaches the Cloud only as its SHA-256. Requests without an account are limited per client address (behind a proxy, the address in `ZWIIM_CLOUD_CLIENT_IP_HEADER`).
- What a page downloads in the Mac's browser is now marked as from the internet (`com.apple.quarantine`), as Safari and Chrome do, so Gatekeeper checks an app opened or unpacked from it. PDFs Zwiim saves from a page are not marked.

### Compatibility
- Release order: the Cloud first, then the desktop (Host), then the phone. A phone from this release reaches only Macs whose Host answers the Cloud's question (`host_outdated` otherwise, "Update Zwiim on your Mac"), through a Cloud that takes tickets without an account (`cloud_outdated` otherwise). Phones from earlier releases keep signing in and work as before.
- Protocol revision 67: pairing a device waits for the owner's Allow. `device.pair_requests` lists waiting devices and `device.pair_answer {request_id, allow}` answers one, on the Host itself only; the host feed publishes `device.pair_requested {request_id}` and `device.pair_resolved {request_id, allowed}` (paired devices see the feed, so nothing else). A request carries the four digits the device shows (`match_code`, from the Noise handshake hash) and `reused`. An enrolled host's pairing QR is version 3, adding `cloud`; phones from before this release refuse it as a newer Zwiim's and need updating to pair. A host without a Cloud still makes version 2. Capability `device.pair_approval`. Cloud: `POST /v1/hosts/{id}/tickets` without an account token takes `device_pubkey` or `pairing_code_hash` and asks the host over its control socket (`authorize` / `authorization`, for hosts that send `features: ["authorize"]`), answering `403 device_refused`, `409 host_outdated` or `503 host_offline`; the ticket carries the owner's `usage`. `POST /v1/presence {host_ids}` reports enrolled hosts. New Cloud settings `ZWIIM_CLOUD_MAX_DEVICE_REQUESTS_PER_IP` and `ZWIIM_CLOUD_CLIENT_IP_HEADER`.
- Protocol revision 68 also adds the repository setting `browser.profile` (`"shared"` when unset, or `"own"`), listed by `repository.settings.get`, and `browser.profile.clear {tab_id, scope: "all" | "google"}` → `{cookies, shared}`, `browser.signin.open {tab_id}`, `browser.signin.done` and `browser.signin.cancel`, on the Mac only; the browser feed's snapshot carries `signin` and a new `browser.signin.state {open, site?, browser?, auto?, note?, error?}` frame says when the sign-in window opens or closes, with `site`, `browser`, `auto` (it finishes by itself) and `note` (what came of it); the snapshot also carries `signin_site`, `signin_browser` and `signin_auto`.
- Protocol revision 68: `browser.downloads.list {tab_id}` returns `{folder, files: [{name, size, modified_ms}]}`, the finished files in the tab's downloads folder, newest first, at most 100; a paired device (with `view` browser access, its sessions' tabs only) gets an empty `folder`.
- Mobile: the app takes the release's version. Android app 0.2.6 (version code 2) as `com.zwiim.mobile`, installed from the APK. iOS 0.2.6 (build 6) on the App Store.

### Provider changes
- None.

### Migration notes
- On its first start the Host merges each workspace's saved browser login into the shared profile's saved sign-ins (your own tabs' sign-ins win where both hold a cookie for the same site) and deletes the workspace files.
- Deploy the Cloud first, then release the desktop, then the phone. On a phone that updates, the Mac it opened last stays paired and the old sign-in is deleted from the phone; any other Mac is scanned once more.

### Known limitations
- A Mac with no desktop app open can't answer a pairing: the request waits 90 seconds, then is refused.
- The Mac app has no Delete account yet.

## [0.2.5]

### Added
- Agent UI: ask an agent for something to use rather than read ("show me a SIP calculator", an EMI calculator, a unit converter, a comparison table) and it draws a working tool in the chat with Zwiim's own parts: sliders, fields, totals, charts and tables. The math runs in Zwiim from your inputs, so it updates as you move a slider with no call to the agent, and still works after the agent stops and when the chat is reopened. A button in it sends the agent a message you see, with the values you chose; the agent can update it in place and the values you set stay. Agents send A2UI 1.0 through zwiim-mcp's new `show_ui` tool, which the Host checks against Zwiim's catalog and answers with every mistake to fix; every agent's instructions say when to show UI and when to answer in text. Agent UI shows in the desktop app on the Host's computer and on the phone, drawn with the phone's own parts (open one full screen from its card; a date opens the phone's own picker), through `agent_ui.open`, `agent_ui.action` and the `agent_ui` event; `session.history` lists it and its MCP Apps with when each was shown (protocol revision 64).
- MCP Apps: a connector tool that ships an app (an MCP App, such as Excalidraw's) shows it as a tile in the chat after the turn it came in, folded until opened, and again when the chat is reopened. Open, the app runs in a sandboxed frame with no storage and no WebRTC, reaches only the secure (`https`, `wss`) sites its server declares, and calls its own connector's tools through the Host under the chat's grants and approvals. Expand shows it over the window without reloading it; at most three are open at once. A link it asks to open and a message it sends wait for you, and an app that tries to load another page is closed. Tools only its app may call are hidden from agents and outside their tool limit, and a connector's page lists the sites its apps load from under Reach › App sites. Apps show on the Host's own computer only, through `connector.ui.open` and `connector.ui.call` and the `connector.ui` session event (protocol revision 63).
- Local connectors on the Host's Mac: Zwiim can run an MCP server from npm (`npx`) or PyPI (`uvx`) in a sandbox. The Host pins the exact version and its hashes, installs it without running its install scripts (npm) or building anything (PyPI wheels only), and starts it with its own environment, only the folders you approve, and no network except through the Host's proxy, which lets through only the hosts you allow. Filesystem, Fetch and Memory join the catalog, Registry packages can be added, and servers started with `npx` or `uvx` in your agents' settings can be imported (a folder in their arguments becomes a folder to approve; an environment value becomes a key in the keychain). Node 22.21 or later (24.5 on the 24 line) or uv is needed; Zwiim can download its own pinned, hash-checked copy, resuming a stopped download, and also looks in Homebrew's, nvm's, Volta's and `~/.local/bin` for yours. On the desktop, Add connector is one search over your agents' servers, Popular and the MCP Registry, ending in "Not listed? Paste its address or enter a package name."; every entry opens the same setup sheet with numbered steps (get Node or uv, folders, keys) and one Add button. A local connector's page shows one strip with the one thing to do (Install Node for Zwiim with progress and Resume, approve a folder, Try again), then the tabs Reach (its folders, allowed sites and the sites it was refused, with Allow and Remove, its keys and the agents that may use it), Tools and Activity. Tools shows how many are on and what they take, with the limit as a dropdown on the search's row.
- Pair another computer with a `zwiim://` link: Settings › Devices › Pair a device has Copy link and Share (the macOS share sheet: AirDrop, Messages, Mail) beside the QR, in place of "Copy code for a computer". Clicking the link opens Zwiim and shows which Mac it pairs with before anything is sent (on macOS, through the system's open-URL event rather than the Tauri deep-link plugin); pasting it into Pair with a host works everywhere. The link wraps the same one-time v2 invitation as the QR, so trust is unchanged; a damaged or expired link says so and pairs nothing.
- The desktop's Agents library cancels an agent's download from beside its progress, and removes Zwiim's copy of an agent (after asking; its chats and sign-in stay), through the new `agent.cancel_setup` and `agent.remove_download` protocol operations.
- The desktop's Agents library adds agents: from the ACP registry (search, Add / Added) or your own command (name, command, arguments, environment kept in the keychain, and whether it gets Zwiim's tools). A note says Zwiim doesn't check them but still gives them its instructions, approvals and tools. An added agent lands in Your agents, selected; its page shows what it runs and a tools switch, with Edit and Remove agent.
- Agents added on the Host through the protocol: `agent.registry` lists the ACP registry (fetched and kept by the Host, a readable error and the last list when it can't be reached, the agents Zwiim ships left out), `agent.add_from_registry` adds one, and `agent.save_custom` / `agent.remove_custom` add, change and remove an agent that runs your own command, its environment values kept in the keychain. `agent.list` marks added agents. `host.recent_projects` lists folders Claude Code and Codex worked in that still exist, for the Host's own Mac only, and `zwiim-host --startup-log` prints the end of the Host's log, scrubbed.
- The desktop's ⌘K palette: one box over actions, chats, worktrees, files and settings rows, each with its shortcut. Empty, it suggests what needs you and changes to review, then recent chats. Filters under the box (Tab moves between them), ⌘P opens it on Files (⌘↵ adds a file to the chat), Agent and model and Switch worktree open in place, and when nothing matches it asks the agent or starts a new session with what you typed. ⌘J jumps to the next chat that needs you and ⌘⇧A opens sign-in and keys for every agent. ⌘/ lists every shortcut in three columns, searchable, with what a focused terminal or browser page does instead. On macOS the menu bar carries the same commands and shortcuts (File, View, Go, Agent, Window, Help, and the standard Edit menu), each item on only when it applies.
- Connectors to outside MCP servers: add a remote server by URL with its key (kept in the keychain), see its tools, check it again, replace its key, revoke it, grant it to workspaces and agents tool by tool, approve calls that ask (once, for the session, or always) and see every call made through it, through `connector.*` protocol operations. An agent session gets each connector it may use some tool of as an MCP server named by the connector, from when it starts or resumes until it ends, and sees only the tools the user turned on, within a limit set per connector. On the desktop, the composer's plug opens the connectors: where each is allowed, each tool Off, Ask or Allow, and the limit. A call that asks shows a card in the chat: Allow once, Allow for this chat, Always allow or Deny. Activity lists its recent calls, how each ended and how long it took, as they happen. The dialog warns when the connectors allowed in a workspace take more than about 12,000 of an agent's context together. On the phone, the Host tab lists the connectors and how each is, and can disconnect one. Each connector has an Enabled switch in the dialog: off, agents get none of its tools until it is turned on again, and its key and settings are kept; the phone shows it as Off. The dialog lists the addresses each connector may reach and which one gets its key. It also says that a connector added, turned on or allowed after a chat started reaches only new chats. A server that refuses the key marks its connector "needs a key" instead of unreachable, and the add form no longer names a connector after an IP address. A server that asks for an OAuth sign-in Zwiim can't do yet says so, instead of asking for a key, and a connector that can't connect is labelled "can't connect" rather than "can't reach server". The add form can send the key as a Bearer token, in X-API-Key or in a header you name, holding the whole value there (for example Token <key>). A key a headless Host keeps in a file is marked as stored unencrypted on its disk, on the desktop and the phone, and a call made while the keychain is locked tells the agent to unlock it. A connector's tool limit has a Custom… choice past 10,000, up to 100,000, for heavy servers of your own; tools taking more than 2,000 are marked heavy, and each group lists its heaviest tools first. The Read, Write and Destructive groups open and close, starting closed with how many tools are on in each and what they take. A connector whose service fails 3 times in a row has its calls paused, refused at once, for 30 s (doubling up to 5 minutes, or until Check again), and a connector already running 4 calls refuses another at once, so agents are never kept waiting. Building.
- Connectors can sign in with OAuth: the add form's key choices gain Sign in, and a connector that waits for it shows Sign in. The desktop shows which addresses the sign-in contacts, opens the browser and waits for it (Cancel ends it); a failed sign-in says why and offers Sign in again, and a service that asks for a sign-in on a connector added with no key offers Use Sign in. Some services need a client ID, which the dialog asks for. Signing in works only on the Host's own computer: another computer or the phone says to sign in there, and the phone lists the connector as needing a sign-in on the Host.
- Connectors come from a built-in list of popular services (GitHub, Linear, Notion, Sentry, Atlassian, Stripe, Supabase, Vercel, Neon, PostHog and more): pick one instead of finding its address. GitHub asks for a personal access token, most others sign in with your browser, and a few need nothing. "Add by address" keeps the old form. "Search the MCP Registry" finds a server in the official MCP Registry by name and adds it the same way: it lists what Zwiim can't add yet, such as servers that need an older connection style or run a program on your computer, with the reason.
- Connectors can be imported from servers you already set up in your agents (Claude Code, Codex, Gemini, OpenCode and more): "Import from your agents" in the connectors dialog lists them on the Host's computer, with what can be imported, what is already added, and why the rest can't yet (an older connection style, a program that runs on your computer, a key read from an environment variable, an address that isn't https). A literal key moves into the keychain. Importing copies a server; an optional, off-by-default choice per server also removes it from the agent's settings so the agent doesn't see it twice, editing only that server and keeping a Codex file's comments. Through `connector.import.scan` and `connector.import.apply`, on the Host's own computer only.
- New worktrees can start from an open pull request's branch and skip the repository's setup script, and say whether their base was fetched from the remote or started from the local copy (and why), through `workspace.create_worktree`'s `from_pr` and `run_setup`. `git.branches` dates each branch's last commit, the new `git.prs` and `git.push` operations list open pull requests and push a branch, `workspace.remove_worktree` takes `delete_branch`, and a session says when it needs you or its last turn failed (`attention`).
- Terminals report the code their process exited with (none when it was stopped), and can be renamed, through `terminal.exit` and the new `terminal.rename` protocol operation.
- Playbooks (Labs, off by default): the automation engine's foundation — playbooks that outlive sessions, runs that survive restarts without redoing sent items, approval rules, Host-checked done, caps and site pauses — with `playbook.*`, `run.*` and `site.*` protocol operations (including validated `format: 1` playbooks and "Try on one item"). Building; no UI yet.

### Changed
- While the phone connects to the Mac, a three-part step rail under the title fills as it reaches the Mac, secures the connection and loads, with the step's name and "1 of 3" under it (no sweep under Reduce Motion). `ConnectionManager` reports the step through `onProgress`.
- The phone connects faster on mobile data: it goes straight to Zwiim Cloud instead of first waiting on the Mac's local addresses, and on Wi-Fi it tries the local network and the Cloud together, using the local network when the Mac answers there. A connection that started through the Cloud moves to the local network, without reconnecting, once the Mac is reachable there (joining Wi-Fi, returning to the app, or every 30 seconds on Wi-Fi), and a network change reconnects at once. A computer connected to another computer's Host moves to the local network the same way. A problem with the Mac's identity on the local network still stops the connection rather than falling back to the Cloud.
- The phone's Files tab is now Workspaces: a card per workspace lists its worktrees, each with one line on what waits on you, what an agent is doing, or its sessions, changes and pull request. Tapping one opens its latest session with its changes showing, or an empty screen with Start a session here. Files and terminals are reached from a session's side button.
- On the phone, a session's worktree is one tap away: a side button on the chat's edge opens its changes (with diffs), files, terminals and pull request in a drawer over the chat. Drag it off text when the agent is idle. The PR and its checks show as a pill in the session header, and a failed check offers "Ask the agent to fix it". The PR line under the header is gone.
- The phone has a floating tab bar, and the Host tab is called Mac. The Sessions tab says what works and what waits; requests that need you are rows that open their request, and a "N agents need you · Review all" bar walks every waiting request in one sheet, moving on as each is resolved and ending on "All clear".
- The phone has a new look: warm graphite and paper instead of blue-gray, with actions in ink. Only what needs you is colored, in a highlight you choose under Host › Appearance (presets or any color), where the phone can also be set to Dark, Light or follow the system.
- Adding a connector by its address starts at No key: its Sign-in choice offers a key in a header or a browser sign-in only when you pick one, and a server that asks for a sign-in later still offers Sign in.
- The desktop sidebar's host picker ("This computer") now shows only when there is another Mac to switch to or pair with: a paired Mac, or another of your account's Macs. With only this computer, it no longer takes room above your workspaces.
- Desktop Settings: "Start the host when you log in" and "Keep this Mac reachable" moved from General to Devices, beside how your devices reach this Mac.
- The desktop's composer chip writes the model name in the UI face, as the model picker does; model names are no longer monospace anywhere.
- The desktop's sidebar follows the design: a Z mark, the name and a live dot with Search in its header, New session under it, the Workspaces tree with each worktree in the UI face, a status dot (a ring when idle) and its session count, and at its foot the Updates card, Automations, Settings and the account, which says which host it shows. "Connected" no longer takes a line of its own, and the collapsed rail has New session, Search and Settings. New session from the overlay sidebar closes it.
- The desktop's center tabs are 28px pills, the one shown filled and medium, and the right panel's Files, Diff, Git and Browser are words on the 44px line with a 2px underline under the one shown and the Diff count in a small badge, as the design has them. The Git tab's History switch is the small size.
- The desktop's Browser chrome matches the design: agent tabs, then your own, each marked with whose it is (and a spinner while it loads); one address row with Back, Forward, Reload, the address (the site in weight), Pick and ⋯. A shield at the start of the address holds the chat's saved sign-ins (a switch each) and which sites its agent may open; ⋯ holds Find in page, Zoom, Reload when files change, Preview as, Record as playbook, Save as PDF and Open in my browser.
- The desktop opens on a splash: the Z draws itself and a dot joins it for each agent found, while it says what it is doing ("Finding your agents", "3 agents found: …", "Opening warangal"). It waits only for this Mac's Host, never for a download; a click or a key skips it.
- First launch on the desktop is one checklist page instead of the sign-in card: this Mac is ready, open a project (a folder, a clone from GitHub, or one of the folders your Claude Code and Codex chats worked in), Claude Code getting ready or asking to sign in (or another agent from the library), and an optional sign-in that turns on remote access.
- With nothing open, the desktop asks "What should we work on?": a task box that starts a new worktree of a repository (and branch) with its chat, the last chats to pick up again, and the keys worth knowing. It replaces "No worktree open".
- When the desktop loses its Host, one strip under the tabs says so, only once the link stays down (a short blip shows nothing): "Reconnecting…" with a countdown and Retry now, then "Back online. Nothing was lost." The message being written stays and can still be typed, ready to send once the Host is back. If Zwiim on this Mac stopped by itself (not to restart for an update) and stays stopped, the desktop starts it again once, then offers "Start it again".
- The desktop's update card says "Zwiim <version> is ready" with What's new, the restart and Later; when this app and the Mac's Host no longer match it says "Restart to finish updating" and that changes wait until then. The app's update button stays in About while an update is checked for or downloads.
- When Zwiim can't start on this Mac, the window says so in plain words, with Show what went wrong (the Host's start-up log), Try again and Copy diagnostics. A remote Mac that can't be reached says so, with Try again and Use this Mac instead; the window never switches by itself.
- The desktop's Agents library (⌘⇧A, the model picker's +, Settings › Manage agents…): search and the agents grouped Ready, Needs sign-in, Your agents, Comes with Zwiim and Install yourself; each agent's page has its one action (Download with progress, Sign in or an API key, Install guide and Check again), its status, what it signs in with, its models, source and use, and Repair. It replaces the sign-in and keys shown in place on Settings › Agents & models.
- The desktop's Settings has 12 pages in two groups, This app (General, Appearance, Voice, Account) and This Mac (Agents & models, Instructions, Git & GitHub, Repository, Devices, Browser, Advanced, About). Agents and Models are one page, with a summary of the ready agents, Set up with progress for each agent not downloaded yet, Manage agents… for sign-in and keys, and what new chats start with; the pull request and branch prompts joined Instructions; Set upstream moved to Git & GitHub; Diagnostics moved to Advanced; and how this computer reaches a remote Mac is a section of Devices. Every on/off is a switch, every change saves itself and the header says Saved (no Save buttons, Instructions included), an error sits under its control, and a draft is kept when Esc closes Settings. Search finds every row and jumps to it; the arrows move through the pages. While the Mac is out of reach its pages say so and grey out. Signed out, Account says Local mode; signing an agent out names it; pairing shows the QR inline with its countdown; About is one card whose restart says what it stops, with a dot on its page while an update is ready. Links to the old pages open where their settings went.
- The desktop's New worktree dialog starts from the task. Its header picks the repository and what to start from: a branch (remote and local, newest first, the default tagged) or an open pull request. A Run setup switch skips the repository's setup script, and the paperclip attaches files. Create worktree (Create and start with a task) shows its steps: fetching the base (a failed fetch says so and uses the copy on this Mac), creating it with the name the Host picked, and starting the session. A session that fails to start keeps the worktree and offers Try again. With no agent set up, a note says so and the worktree is still made. The new worktree's row flashes in the sidebar.
- Archiving a worktree on the desktop opens a dialog that names what would be lost first: each uncommitted file, commits not pushed (with Push), and its pull request. The button says what it discards (Discard 3 changes and archive) and Cancel has focus. A switch also deletes the branch, on this Mac only; it starts on once the pull request merged.
- Each worktree in the desktop's sidebar shows how many sessions it has and a dot for the most urgent one: needs you, failed, working or idle, also said in words.
- The desktop's terminal dock folds to a bar that shows each terminal: a green dot while it runs, red with its exit code when it failed. Open, each tab has its dot and exit code; × stops a running terminal after asking, or closes an ended one, and a double-click renames it. Run and Stop are icons beside a ⋯ menu with Clear, Copy all output, Rename…, Run setup again, Preview URLs… (the worktree's servers, each opening in Zwiim's browser), Open as a tab and Stop. Ended terminals stay with how they ended until closed, and a failed script offers Run again. The terminals can move to a tab in the middle and back, and the dock says when the Host is offline.
- Inside a desktop terminal: it follows the light or dark theme (or stays dark with Always dark in its ⋯ menu, beside Text size and Find). ⌘-click opens a web address in Zwiim's browser and a file:line inside the worktree in the file viewer. ⌘F finds and ⌘K clears. Selecting output offers Copy and Add to chat, and a failed script offers Ask agent to fix, which puts its last lines (at most 80) in the chat for you to look over and send. The Run terminal shows its dev server's address, which opens in Zwiim's browser.
- The desktop's Connectors dialog is a list and a detail view: search with + beside it, each connector's status on its tile, and Overview (on or off, where it is allowed, its key and addresses), Tools and Activity as tabs. Check again sits in the header, and Disconnect… (it asks first) in the ⋯ menu with Activity. With none yet, it offers to add one.
- The desktop's Files list has a filter box (file names, and a search inside files), a Changed switch for the files this branch changed, and Git's letters on changed files. Ignored and hidden files stay out unless the ⋯ menu shows them. A row's menu (right-click, its ⋯, or Shift+F10) opens it, adds it to the chat, copies its path, renames it or deletes it after asking; hovering a file shows @ to add it to the chat. The arrow keys move through the list.
- The desktop's file viewer shows the file's path as steps that reveal it in Files, a File / Changes switch and change bars for what the branch changed, and a status bar. Text opens to read: Edit (or a double-click, or ⌘E) starts editing, with an Editing pill, Revert or Done, and Save (⌘S). Markdown opens as a page, with Preview / Source / Split; editing it opens Split. Images fit or show at 100%, and a large file shows its first 2 MB read only until Load all. If the agent changes a file you are editing, a banner offers Compare, Keep mine or the agent's version, so no edit is lost; a file you are only reading updates and its changed lines glow once.
- The desktop's Diff tab picks what to compare: all changes on the branch, only what is uncommitted, or the last commit. Its list has a row per file with its letter, counts and a viewed mark, and Review all (or choosing a file, or a changed file in the chat) opens the review in the panel, widened beside the chat, never over it: every file as a row, with no side list, and a header that jumps to a file and says how many are viewed. Changes no longer open as a tab in the middle.
- The desktop's review lists every changed file as one compact row (letter, path, counts, a bar of added and removed lines, Viewed and Open file), with no diff inline. A click, or Enter, shows that file's changes on their own in the file viewer's Changes, Unified or Split as the header sets; ↑ ↓ and J / K move between rows, V marks a file viewed and goes to the next, and Open file opens the file itself. A renamed file reads old → new. In a narrow panel the header keeps the scope and the file count and moves Split into the ⋯ menu, which also hides whitespace changes and marks every file viewed.
- The desktop's Git tab draws the commit graph: a colored lane per branch, merges curving in, pills naming branches, remote branches and tags, and ↑ on commits not pushed yet. It shows every branch or only the current one, and widens beside the chat. Uncommitted changes are a row on top that opens the commit form in a sheet (⌘↵ commits). A commit's row opens its details: message, author, time, parents (each opens its own), branches and the files it changed; a file opens as that commit changed it in the Diff tab's review. The arrow keys move through the rows and Enter opens one; Esc closes the sheet and goes back to the row. A Host from before shows the same list without lanes.
- The desktop's pull request strip is now a Merge card above the panel tabs. One button follows where the PR stands: Auto-merge while checks run, the merge (its method picked beside it) once GitHub would merge, Merge anyway after a failed check (it asks first; past a required check it shows only where GitHub says your admin rights can bypass it), Resolve with agent on conflicts, and Continue on new branch or Archive once merged. The checks show at a glance as a bar and fold open, each to its run. The card turns amber on conflicts and violet once merged, and a "#101 · Ready" pill in the tab bar keeps it in view while the panel is closed.
- The desktop's Browser tab shows what the agent did as a strip along its bottom: a small picture and a line per step, oldest on the left, the step under way spinning. ▶ plays the steps back over the page, about a second each, and a card shows its moment with Back to live. The strip replaces the History popover.
- When an agent opens a new page, the desktop's Browser comes forward on it: a closed panel opens on the Browser, and an open one switches to it. If you're working in the panel (editing a file, typing in its terminal, or you clicked there in the last few seconds), it stays put and the Browser tab gets a dot. Settings › Browser › When an agent opens a page: Show it, Show it small or Don't.
- While you work elsewhere, the page an agent opened shows small in the desktop window's bottom-right corner, phone-shaped, zoomed in where the agent acts. Hover it to open it in the Browser, shrink it to a pill or hide it for that tab. It says when the page needs you (a sign-in, a site to allow), hides while the Browser tab is showing, and stays 5 seconds with Done once the agent closes the tab or finishes.
- The app's shortcuts (⌘B, ⌘⇧E, ⌘⇧R, ⌘1 and the rest) work while a page in the desktop's Browser has focus; the page keeps its own (⌘T, ⌘W, ⌘P, ⌘L, ⌘R, ⌘F) and all typing.
- Zwiim sets up only Claude Code on first launch, so the first chat no longer waits on every agent; Codex and OpenCode download from Settings › Agents.
- Every agent, built-in or custom, now follows Zwiim's session instructions, not only Claude Code and Codex. OpenCode takes them through its own configuration; every other agent gets them with the first message of each session, and again after it compacts its context, and they never show in the chat or its history. An agent without Zwiim's tools is told to use `git` and `gh` instead.
- The desktop app now uses a warmer palette by default; Settings › Appearance switches between Warm and Cool and adds Reduce motion.

### Fixed
- In a short desktop Files tree, a row's menu always opened upward and its first items were cut off above the tree; it now opens toward whichever side has more room.
- The desktop browser's tab row hides its scrollbar, so with a plain mouse wheel tabs past the first few couldn't be reached, and a tab chosen off-screen stayed hidden; the wheel now scrolls the row, and the shown tab scrolls into view.
- In a narrow desktop sidebar, the Workspaces + menu ran past the sidebar's left edge and its icons were cut off; it now stays inside the sidebar.
- In the desktop browser's ⋯ menu, pressing Zoom in or Zoom out from the keyboard until the limit lost focus, leaving the menu open with no key reaching it; at the limit the button now stays focused and does nothing.
- The desktop browser's shield popover (sign-ins and site access) ran past the panel's edge at its default width, cutting off its switches and remove buttons; it now stops at the panel's edge.
- In the desktop's Git tab, a long branch name pushed the History switch past the panel's edge, and the branch name at the top was cut short with no way to read it; the switch now shortens the branch name to fit, and both show it in full on hover.
- In the desktop's chat, a turn's Fork menu near the top of the scrolled chat opened upward and its first options were cut off; it now opens below the icon when there is no room above.
- In the desktop's chat, a sub-agent's tools and time, a tool's line and match counts, a fetched URL, a connector's Sent and Got back labels, a fold's counts and a receipt's time were drawn in the faint grey kept for placeholders, too pale to read on the light themes; they now use the muted text colour. So does New worktree's "named when it's created".
- The desktop browser's tab list now holds only its tabs: ← → move between them with one Tab stop, Delete closes the focused tab, and + and the close buttons sit outside the keyboard's way.
- A file opened from the desktop's review showed its branch changes whatever the review compared; it now shows the changes the row counts (a commit from the Git tab, the last commit, uncommitted work or the branch), with whitespace hidden when the review hides it, and a commit's change as its own hunks.
- In a wide review, the desktop's Diff ⋯ menu opened from the keyboard left focus outside it (a hidden "Split side by side" item took it); the menu now only lists Split where the header has no room for its own switch, and menus skip hidden items.
- The desktop's buttons snapped instead of pressing in (their transition named `transform`, which Tailwind's scale does not use), with Reduce motion the menus, dialogs, drawers and arrivals vanished instead of fading, and the account, Add and row menus slid in though they are frequent menus; presses now ease to .96, reduced motion keeps every fade (dialogs now fade out too), and frequent menus open at once and fade out. The reconnecting strip now eases in as well as out.
- In the desktop's chat, a turn's fold line was cut to "1 a…" and a thought's preview drew over its "Thinking" label; the line now reads in full ("5 tool calls · 2 agents · 3 messages", sub-agents counted as agents) and a long preview gives way to the row's words.
- The desktop's review ⋯ menu drew behind the file list, and in a narrow panel the review header drew the scope over the file count; the menu now sits over the list and the header drops what it has no room for.
- In the desktop's Diff review, a file's changes showed far-apart edits as one block; a line between hunks now says how many unchanged lines lie between them. Its rows no longer lose their Tab stop after Review selected, open rows stop reloading while the review is hidden, and the redundant Narrow button is gone (Back returns to the list). A file opened from the Diff list marks its changes as the list compares them (a commit, the last commit or uncommitted), not always against the branch. The list's round button is a 24px target, so a near miss no longer opens the file.
- Desktop text that could not be read in full now can: a long unbroken string in your message wraps inside its bubble, search-result lines and a New worktree setup script show in full on hover, a sidebar worktree's tooltip names it, and the commit sheet shows each file's name before its folder. A Files content-search match far along a line is no longer cut off, and folders starting with punctuation (`.github`, `__tests__`) read correctly in filter results. Git graph rows with many branch labels shrink the labels before the commit subject.
- In a narrow desktop chat column, the composer's agent and model button ran over the buttons beside it and its model name vanished; the mode's word and the effort now give way first, and the button stays in its own space. The model picker opens within the chat column, narrower where it has to be, instead of running under the right panel, which hid its Fast switch and favourites.
- Desktop keyboard focus no longer gets lost: Stop (by click or shortcut) puts focus on the confirm's Stop, so Enter or Esc answer it, and Keep going, Esc or a finished stop hand it back to the composer. Settings and dialogs opened from the account menu, the sidebar's + menu or a repository's ⋯ menu return focus to that menu's button on close. The delete-session confirm returns focus to the tab's × (or, after a delete, to the tab now shown) and keeps Tab on its two buttons.
- In the desktop, the PR card's "How to merge" and "Ways to resolve" menus opened below the panel's edge, cut off; they now open under their button. Esc in the browser page's right-click menu, or picking a code font in Settings, no longer leaves keyboard focus nowhere. The tab strip scrolls the shown tab into view, and Esc closes the browser drawer while agent steps show.
- The desktop's Diff list now opens a file when you click its row, as a tab with everything the file viewer does, instead of opening the review. Each row's round button (or Space on the row) now picks it for the review instead of marking it viewed, and Review selected (N), beside Review all, reviews only the picked files; mark files viewed in the review, and the list still dims them and counts them. The review only shows in the wide panel: narrowing or collapsing the panel, or leaving the Diff tab, goes back to the list instead of squeezing the review.
- In the desktop's Diff review, clicking a file's row widened the panel but showed nothing there: its changes opened as a tab in the chat column instead. A row now opens its changes under it, in the review (in the Unified or Split layout the header sets), and a second click closes them; Open file still opens the whole file. Rows also stop at a readable width in a wide panel, so Viewed and Open file stay near their file.
- In the desktop's Git tab, opening a commit's details shifted the whole panel up, and closing them shifted it back, so a click could land on the wrong row; the panel now stays where it is.
- In the desktop's chat, a tool row's icon flickered when hovered: it faded into the + and both showed half-drawn on top of each other; the swap is now instant.
- The desktop's folds and expandable rows (a turn's tool calls, a tool's output) waited two frames and then crept open on an ease-in curve, so opening one looked laggy and uneven; they now start moving on the first frame and ease out.
- The desktop's account menu, opened from the collapsed sidebar's rail, drew under the chat and none of its items could be clicked; it now opens over the chat.
- The desktop's New worktree dialog showed "Mode: Set by Claude Code" in the model picker though the session starts in Auto (or Plan), and the Mode row came and went as you browsed agents; the picker now shows the mode the session starts in and lets you change it there.
- The desktop's model picker ran off the top of the window when opened from the New worktree dialog; it now opens where it has room, no taller than that, and its list scrolls inside. Model names use the interface font, a model's purpose wraps instead of cutting off, and its tooltip shows only what the row cuts off and the context window. Inside the dialog it now stays under the dialog's header, at most about eight rows tall, and follows a window resize while open; an empty dialog, too short to show any models, lets it rise over the header instead.
- The desktop's browser picture-in-picture showed only for a new agent tab opened while you were busy in the panel; it now shows whenever the chat's agent works in one of its tabs and the Browser tab is not on screen, and × says the Browser tab still shows the page.
- The desktop's "update required" message named the wrong side when this app was the older one; it now says to update this app.
- The Host's browser refused a new tab once 30 were open across every session; the tab cap is now each session's own (Settings › Browser › Tabs per session), and 30 for your own tabs, so tabs other chats hold never block a new one. The message says which cap was hit and to close a tab. A safety ceiling of 120 tabs across all of Zwiim's browser stays, with its own message.
- In the desktop's Git tab, "Show older commits" jumped the list back to the newest commits (and Enter on it opened a commit); the list now stays where it was and the older commits follow on below.

### Security
- None.

### Compatibility
- Protocol revision 62: connectors can run a program from npm or PyPI on the Host's computer, in a sandbox whose only way out is the Host's own proxy. Capability `connector.stdio`, advertised only where the sandbox exists (macOS). `connector.package.resolve` looks a package up (exact version and commands; hashes stay in the Host). `connector.create` takes `package: {type, name, version}` with `bin`, `args`, `env`, `folders` and `secrets`, and `folders` (and `secrets`) also go with a local catalog entry or Registry package; a client never sends a hash. `connector.folders.set` approves folders, `connector.endpoint.allow` and `.remove` let a blocked host through or take it back, and `connector.runtime.status` and `connector.runtime.install` show and download Zwiim's own Node or uv, with `connector.runtime.updated` on the host feed. Each connector gains `local` (package, install state, folders, blocked and allowed hosts, the runtime it waits for). Catalog entries gain `local` (filesystem, fetch and memory), Registry entries that run a package and import candidates started with `npx` or `uvx` too; `connector.import.apply` items take `version`, `folders` and `secrets`. New codes: `stdio_requires_sandbox`, `runtime_missing`, `folders_needed`, `credential_missing`, `install_failed`, `package_unsupported`, `package_unavailable`. Older clients never send the new fields and ignore the new ones.
- Protocol revision 61: `connector.catalog.list` returns the built-in services (`catalog_id`, name, description, address, how it signs in, where to get a key, and `added`), open to paired devices too; `connector.create` takes `catalog_id` with an optional `label` and `secret` in place of the form's fields, which the Host then refuses beside it (`invalid_input`; an unknown id is `not_found`). The Host builds the connector from its own list. Capability `connector.catalog`. Older clients never send `catalog_id`. `connector.registry.search` searches the official MCP Registry from the Host (`query`, `cursor`) and returns each server's name, title, description, version, address, the headers it asks for, and whether Zwiim can add it (`available`, with a `reason`); a Registry that can't be reached is `registry_unavailable` (502), and paired devices may search. `connector.create` takes `registry: {name, version}` in place of the form's fields and `catalog_id`: the Host fetches that version again and builds the connector itself, with a key only if the server lists one secret header. Capability `connector.registry`.
- Protocol revision 60: a connector can sign in with OAuth in a browser on the Host's computer. `connector.create` takes `auth {kind: "oauth"}` and keeps the connector as `needs_reauth` ("Sign in to finish adding") until it is signed in; `connector.sign_in.start` returns the address to open and the origins the sign-in contacts, and `connector.sign_in.cancel` ends it, both only on the Host itself. Each connector gains `auth` (`none`, `key` or `oauth`) and `issuer`, and the host feed publishes `connector.updated` when a connector's status or error changes. Revoking a connector that signed in asks its sign-in server to revoke the tokens (best effort, never blocking) before deleting them. New error codes `oauth_no_s256`, `oauth_state`, `oauth_issuer`, `oauth_denied`, `oauth_timeout`, `oauth_client_needed`, `oauth_token` and `oauth_discovery`. Older clients never send `oauth` and ignore the new fields and event.
- Protocol revision 55: `git.log` rows carry `parents` and `refs` (`{name, kind}`: `head`, `local`, `remote` or `tag`), and `git.log` takes `all_branches` (every branch, remote branch and tag, never Zwiim's own refs) and `with_files`. Without them the rows are today's, for the current branch. A detached head's commits read `pushed` against every remote branch. Clients draw the graph only from Hosts with `git.log_graph`. A pull request carries `merge.can_bypass` (GitHub lets this user bypass its base's required checks and review), and `git.pr_merge` takes `admin` to merge it past them with `gh pr merge --admin`; clients send it only where `can_bypass` is true. `git.diff` takes `scope: "commit"` with `commit`, a full hash `git.log` listed (never a short hash or a ref), for what that commit changed against its first parent.
- Protocol revision 54: `git.diff` takes a `scope` (`base` as before, `uncommitted` against HEAD, or `last_commit` with its sha and subject), `renames` (a moved file comes back once as `renamed` with its `old_path`), `ignore_whitespace`, and for one file `whole_file` (every line in its patch, when that fits) and `images` (an image's bytes before and after, up to 8 MB a side, never through a link). Scopes are names, never commits. Older Hosts refuse the new fields, so clients send them only to Hosts with `git.diff_scopes`.
- Protocol revision 53: `workspace.tree` takes `include_ignored` and `include_hidden`; `false` leaves out what `.gitignore` names, or dotfiles, and `true` lists them with ignored entries marked. A caller that sends neither lists everything, as before. New `files.find` (files by name), `files.search` (lines in text files; capped, time-limited, skipping links, binary and large files), `files.rename` and `files.delete`; none reaches outside the workspace or into `.git`. Older Hosts refuse the tree's new fields, so clients send them only to Hosts with `workspace.tree_filter`.
- Protocol revision 52: the host feed publishes `agent.list_changed` (no payload) when an agent's adapter setup or health moves; clients re-read `agent.list`. Older clients ignore the event.
- Protocol revision 51: each connector gains `enabled`, on to start. `connector.set_enabled` turns a whole connector off or on, only on the Host itself. One that is off keeps its key, tools and grants; agents are shown none of its tools and its calls are refused with nothing sent. Older clients ignore the field and can't turn a connector off.
- Protocol revision 50: agents see only a connector's tools that are on. `connector.tools` entries gain `enabled` and `estimate` (about what the tool takes of an agent's context, in token-equivalents), and connectors gain `tool_budget` (1,000 to 10,000, 4,000 to start) and `tools_used`. A connector's first listing turns tools on in name order while they fit; tools the service adds later start off. `connector.tool.set_enabled` and `connector.tool_budget.set` change them, only on the Host itself. New error code `over_budget`, with what the tool needs and what is left. A call to a tool that is off is refused with nothing sent. Older clients ignore the new fields and can't turn tools on or off.
- Protocol revision 49: a connector call that policy says to ask about shows an `agent.request` of kind `connector_approval` on its session (tool, connector, risk, a redacted preview of the arguments, `expires_at`); `session.respond` answers it with `once`, `session`, `always`, `deny` or `always_deny` and its `binding_hash`. Only the Host itself may save a rule (`always`, `always_deny`). New error codes `approval_mismatch`, `already_resolved` and `approval_expired`. Older clients leave the request unanswered and it expires with nothing sent.
- Protocol revision 48: `connector.executions` lists a connector's tool calls, newest first a page at a time (`cursor`, `next_cursor`): what happened to each (`state`, with `reason`), when it reached the service (`dispatched_at`, null if it never did), the service's time and Zwiim's own (`upstream_ms`, `overhead_ms`) and the argument keys, never the arguments. The host feed publishes `connector.execution` as each call starts and ends. Older clients never call the operation and ignore the event.
- Protocol revision 47: `connector.grant.list`, `connector.grant.set`, `connector.grant.remove`, `connector.tool_policy.set` and `connector.grant.allow_all` say which sessions may use a connector (every workspace or one, any agent or one) and how each tool is treated: allow, ask or deny, with an allow pinned to the tool as it was (`changed` once it isn't). Fallbacks are only `ask` or `deny`. Only the Host itself may change grants. Older clients never call them.
- Protocol revision 46: `connector.create`, `connector.list`, `connector.validate`, `connector.set_secret`, `connector.revoke` and `connector.tools` manage connectors to outside MCP servers, named by `connector_id`. Only the Host itself may create one or set its key; a key never comes back out. New error codes `connection_failed`, `connector_unavailable` and `definition_changed`. Older clients never call them.
- Protocol revision 45: a playbook's file input may be a copy the Host keeps (`file` and `sha256`) instead of a `path`; `playbook.inputs` lists them, the facts (`playbook.input.set_fact` changes one) and the text that shows a send worked (`playbook.check.set` changes it, or clears it for the agent to judge), `playbook.file.set` copies a file in (at most 50 MB; `file_too_large`, `file_not_found`) and `playbook.file.remove` drops one no step uses (`input_in_use`), each a new version. Playbooks may carry `steps:`. `browser.record.start` / `browser.record.stop` record what the person does in a tab of their own, one `browser.tab.recorded` per step (no typed value in the event; protected fields never recorded), and stop returns a playbook draft that `playbook.create_from_draft` saves. Older clients never call the new operations.
- Protocol revision 44: `run.resolve {item_id, choice}` settles a playbook item waiting on the person — `sent`, `not_sent` (requeued, keys released) or `skip` — and items carry `may_have_sent`; `item_not_waiting` once settled. Older clients ignore the field and never call it.
- Protocol revision 43: `run.list` pages a playbook's past runs; runs carry `error` and live counts; items carry `tab_id` (and `run.item_changed` adds `site`, `url`, `question`, `tab_id`); pending approvals carry `playbook_name`, `site`, `item_title`, `item_url` and mark `prefilled` fields; playbooks carry `sites` with `risk_accepted`. Older clients ignore the new fields and never call `run.list`.
- Protocol revision 42: `run.answer {item_id, answer}` answers the question a playbook item waits on (saved for the site, item requeued; `no_open_question` otherwise), and `run.items` entries carry `question` while one is open. Older clients never see or call them.
- Protocol revision 40: `playbook.*`, `run.*` and `site.*` operations (capability `playbooks`, behind the `playbooks.enabled` Labs setting), and the Host feed's `run.approval_requested` / `run.approval_cleared` events with `approvals` in its snapshot. Older clients never see or call them.

### Provider changes
- None.

### Migration notes
- None.

### Known limitations
- None.

## [0.2.4] - 2026-11-18

### Added
- Typing `/` in the phone's composer lists the agent's slash commands; a tap writes the command into the message. With more than five, "Search all" opens a sheet to search them.
- The model picker has a Fast switch for models that offer fast mode (Claude's 2x speed, more usage). It starts off, each model remembers it, and ⚡ marks it while on.
- A fork can move to another agent before its first message: pick that agent's model in the composer, and the chat goes on through the fork's transcript.
- Desktop: text files open ready to edit; ⌘S saves them through the Host, and the change shows in Diff and Git. Thanks to @anshul89237 for building it.
- Desktop: Discard on a file in Diff throws away its uncommitted changes, after a confirm (`git.discard`, protocol revision 39).
- Desktop: the Diff tab shows how many files changed, before it is opened.
- Desktop: a file's diff has Edit, which types into the file in place with its changes still marked; the file editor colors code by its language.

### Changed
- The phone's session screen has one header row (back, the worktree, the session tabs, + and ⋯); the title, the agent line and Stop agent move into ⋯ with the context figures. The PR line reads `PR #12 · branch` with its status as a pill.
- The phone's composer follows Desktop's: what the agent is doing sits on its top edge with the plan's progress, send turns into stop while a turn runs, and the chip opens one Agent & model sheet with the agent, a model search, and sliding Effort and Mode switches (plus Fast). The unattended mode is called Auto on the phone too.
- While a turn runs or follow-ups wait, one rail on the composer's top edge shows how long the agent has worked, the plan's progress, the queue and the context window, in place of the plan's working strip and the stacked follow-up list.
- The composer's model picker now lists every agent's models: picking a model picks its agent. Favorite and recent models sit at the top, each model remembers its effort, and effort and mode open as side lists.
- The terminal draws with the GPU (WebGL) when it can, so heavy output
  scrolls smoothly.

### Fixed
- The terminal no longer stutters when the dock opens or closes, and the
  shell inside it is no longer resized mid-animation.
- Desktop: a replace, or the file changing on disk, no longer moves the caret to the end of the file being edited or clears its undo.
- Desktop: typing in a long file no longer lags; colors catch up once typing pauses.
- Desktop: the Diff tab's count no longer runs a full Git status on every change while the tab is hidden.

### Security
- None.

### Compatibility
- Protocol revision 37: session options carry `fast` (the agent's fast mode, `null` where the model offers none), `session.set_options` and `session.start` take it, and `agent.list` entries gain `fast_by_model`. A new session starts with fast mode off. Older clients never see or set it.
- Protocol revision 38: `session.set_agent {session_id, agent, options}` moves a fork to another agent before its first message, refused with `agent_fixed` otherwise. Older clients never call it.
- Protocol revision 39: `git.discard {workspace_id, file}` throws away one file's uncommitted changes, staged and unstaged, and answers `discarded`. Older clients never call it.

### Provider changes
- None.

### Migration notes
- None.

### Known limitations
- None.

## [0.2.3] - 2026-11-16

### Added
- None.

### Changed
- None.

### Fixed
- Dictation now hears the microphone. In 0.2.2 the signed app could not use the microphone and macOS never asked for permission; the first dictation now shows the macOS microphone prompt.

### Security
- None.

### Compatibility
- None.

### Provider changes
- None.

### Migration notes
- None.

### Known limitations
- None.

## [0.2.2] - 2026-11-16

### Added
- Dictate into the Desktop composer with ⌘E or the mic button. Speech is recognized on your Mac with open-source models (Parakeet TDT v3 recommended), downloaded and chosen in Settings › Voice. Audio and text never leave the computer. Thanks to @RudreshNarwal for building it.

### Changed
- None.

### Fixed
- None.

### Security
- None.

### Compatibility
- None.

### Provider changes
- None.

### Migration notes
- None.

### Known limitations
- Dictation is in the Desktop app only, not the terminal or the phone. Models are downloaded from the sherpa-onnx GitHub releases without a checksum check.

## [0.2.1] - 2026-11-15

### Added
- OpenCode is a supported agent beside Claude Code and Codex. The Host installs it, its free OpenCode Zen models work with no key, and keys for other providers (one per provider) are kept in the Keychain from Settings → Agents.
- Search from the desktop browser's address bar: what you type that is not
  an address is searched, with Google, DuckDuckGo or Brave Search, chosen in
  Settings > Browser (Google by default).

### Changed
- The desktop browser follows the agent: it switches to the tab the
  agent opens or works in, unless you are on one of your own tabs, picking
  an element or typing an address.

### Fixed
- A worktree's diff shows only what its base branch doesn't have yet: a
  branch started from a newer base no longer lists changes already merged,
  and the diff empties once its pull request merges.
- An agent opening the dev server the Host already showed in its chat's tab
  takes that tab instead of opening a second one on the same page.
- Scrolling in the desktop browser keeps up: a trackpad's scroll events are
  sent as one per frame, and a page busy with input no longer holds back
  what the browser view shows.

### Security
- OpenCode starts with external plugins off: neither your own nor a workspace's `opencode.json` / `.opencode/plugin/` plugins load, since OpenCode would fetch and run them unverified. Zwiim no longer installs OpenCode plugins or writes its `auth.json`.

### Compatibility
- Protocol revision 34: `agent.save_key` / `agent.remove_key` take `provider` for OpenCode, whose status may read `free` and lists `saved_providers`. Older clients ignore the new fields.
- Protocol revision 35: `browser.subscribe` sends `browser.agent.working
  {tab_id}` whenever an agent's browser tool uses a tab. Older clients
  ignore it.
- Protocol revision 36: `settings` gains `browser.search_engine` (`google`,
  `duckduckgo` or `brave`; unset is Google). Older clients never see it.

### Provider changes
- OpenCode 1.19.5 (macOS arm64/x64, Linux x64/arm64 with glibc), installed from npm's signed per-platform packages.

### Migration notes
- None.

### Known limitations
- None.

## [0.2.0] - 2026-11-14

### Added
- Find in file previews: ⌘F (Ctrl+F) on desktop searches text, Markdown,
  Word, spreadsheets and PDFs; replace (⌘⌥F, Ctrl+H) changes text files and
  CSV/TSV, written only on Save. Mobile finds in text files.
- A browser in the desktop's workspace panel: the Host runs the pages (it
  downloads its engine on first use) and streams them to the Browser view,
  where you click, type and scroll as in any browser. Tabs belong to the
  chat or to you; ⌘L, ⌘T, ⌘W, ⌘R, ⌘[ and ⌘] work in the view.
- Pick an element in the desktop browser for the chat: the pick button
  highlights what the pointer is on, and a click adds it to your next
  message as page content, without pressing it. Esc cancels.
- Reload on save: a chat's browser tab can reload by itself whenever files
  in its worktree change, for dev servers without hot reload.
- Drag a file from the Files panel onto a page in the desktop browser, for
  upload fields and drop zones. Holding it over the Browser tab opens it.
- Keep me signed in for a workspace: the key button beside a chat's
  browser tabs keeps the sites you pick, and new chats in that workspace
  start signed in to them, whether a site keeps its sign-in in cookies or
  localStorage. They stay encrypted on the Mac.
- What the agent did: the history button beside a chat's browser tabs
  shows each step the agent took in its browser, with a small picture of
  the page. Settings > Browser sets how much is kept (50 MB, 7 days by
  default). Typed text is never recorded.
- Agents can ask the browser for only what changed on a page since their
  last look (`browser_snapshot` with `changesOnly`), which keeps long
  browser tasks short.
- Preview a page as a phone or tablet: the phone button in the desktop
  browser's address bar shows the page as an iPhone, an Android phone or an
  iPad would, with its screen size, touch and mobile layout.
- Expand the browser: the expand button beside a chat's browser tabs gives
  the browser most of the window, with the chat and composer in a column on
  the left and the sidebar folded, so you watch the agent work while you
  keep talking to it. The same button shrinks it back.
- Agents reach for Zwiim's browser on their own: with the browser tools on,
  they are told to check pages in the browser you can watch, not to open
  your own browser or start another one unless you ask.
- The agent's browser steps read plainly in the chat, such as "Go to
  https://example.com" or "Click", with a globe icon, even while they run.
- Settings > Browser gathers the browser's settings and adds Tabs per
  session (20 by default). Windows a page opens by itself count too, so a
  page can no longer open tabs without end.
- Settings > Devices sets what each paired device may do with the Mac's
  browser: off, watch, or watch and steer its sessions' tabs. A newly
  paired device watches; your own tabs stay on the Mac.
- Downloads show their progress above the composer: "Downloading Claude
  Code… 23 MB", "Downloading Browser engine… 6 MB / 105 MB", and Zwiim
  updates (which bring the GitHub CLI). They download one at a time,
  agents first, then Zwiim updates, then the browser engine, so one strip
  shows the download under way and how many wait behind it.

### Changed
- None.

### Fixed
- None.

### Security
- None.

### Compatibility
- Protocol revision 33 adds the browser (capability `browser`) and the
  Host's downloads (capability `downloads`). An older Host shows the Browser
  view's update notice and no download rows.

### Provider changes
- None.

### Migration notes
- None.

### Known limitations
- None.

## [0.1.0] - 2026-11-09

### Added
- Repository settings can import setup, run and archive scripts from a repository's Conductor settings. `$CONDUCTOR_*` variables become their `$ZWIIM_*` equivalents, and scripts already set are kept.

### Changed
- First public release. Updates and downloads now come from the releases of `zwiim/zwiim`, and the app icon is the new Zwiim mark.
- Zwiim Cloud is now at `https://cloud.zwiim.com`.

### Fixed
- Desktop no longer shows a session's turn twice when the agent saved part of it before the conversation loaded.
- Tool titles and previews no longer garble a path that only contains the workspace path, such as a symlinked workspace's real path (`/privatesrc/...`) or a sibling folder (`/ws/repo-old`).
- Long button labels on the phone wrap instead of being cut off.

### Security
- GitHub tokens and config-sync secrets now live in the OS keychain, not in `tokens.json`.
- Zwiim Cloud limits new connections per client address and requests per account, so one client cannot use up shared capacity.
- Uploads have a default 10 GiB total cap. `ZWIIM_UPLOAD_MAX_TOTAL_BYTES` still sets it, and `0` turns it off.
- Credential files the Host writes for Codex, OpenCode and Kimi are now readable by their owner only.
- Logs and client-facing errors now also hide GitHub and Slack tokens.

### Compatibility
- Protocol revision 32. New capability: `repository.settings_import`.

### Provider changes
- None.

### Migration notes
- The Host moves existing `tokens.json` entries into the keychain at its first start and deletes the file once empty. An entry the keychain refuses stays in the file and is tried again next start.
- Backups no longer carry these credentials, so a restored machine signs in to GitHub again.
- A headless Host without a keychain keeps using `tokens.json` with `ZWIIM_HOST_KEY_STORE=file`.
- Release candidates reach Zwiim Cloud at its old address and lose remote access when it moves. Install 0.1.0 on the Mac and the phone, then pair the phone again.

### Known limitations
- The Mac app runs on Apple Silicon only.
- The iOS app is not public yet.

## [0.1.0-rc.15] - 2026-11-07

### Added
- None.

### Changed
- A fork now works the same for every agent: a `Transcript of <title>.md` chip waits at the top of the composer, holding the chat under `User` and `Assistant` headings. Open it to read it, remove it with its X, or send it alone. The Host holds it, so it survives a restart and shows on the phone too. `Fork here` is now `Fork to new tab`.
- Desktop: the fork icon opens its menu on a click, not when the mouse passes over it.
- A fork that hasn't started says where it is: `New chat in <workspace>`, or for a new worktree what was created and how many files were copied.
- Agents run the GitHub CLI that ships with Zwiim, and a terminal falls back to it when you have no `gh` of your own. Terminals still prefer yours.

### Fixed
- None.

### Security
- An agent's shell command could skip the approval card if its title contained the words of the ask tool. The ask tool is now matched by its whole name and the shape of its call.
- An HTML preview page could read hidden workspace files such as `.env` or `.git`. Previews now refuse hidden paths, including through a link committed to the repository; the opened file and what sits beside it stay in reach.

### Compatibility
- Protocol revision 31. New capabilities: `session.transcript_remove`, `files.guard_hidden`. Older Hosts keep sending the transcript with the first message, with no chip, and `files.download` sends `guard_hidden` only to a Host that offers it.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. iOS 0.1.0 (build 5) for TestFlight testers.

### Provider changes
- None.

### Migration notes
- `session_forks` gains `worktree_files`, added by migration on Host start.

### Known limitations
- An agent that runs commands through a login shell can still get your own `gh`, because your shell profile reorders `PATH`.
- iOS build 5 predates this release and rc.14: workspace groups and session fork are in the Android app and Desktop, not yet on TestFlight.
- An agent shows a task list only when it keeps one; ask for one in the prompt.
- Codex command output appears when the command ends, not live.
- Mobile dark text is #EDEFF0, not DESIGN.md's #DFE1E3.

## [0.1.0-rc.14] - 2026-11-05

### Added
- Session fork: start a new session from any finished exchange, on Desktop and the phone, from the branch icon after the turn's time. The fork stays in the same worktree or gets a new one holding the files as they were at that turn. The agent carries the chat over where it can; otherwise the new session starts from a summary up to that turn. The original session is left as it was, and the draft in the composer moves to the fork.
- Workspace groups: gather repositories into named groups on Desktop and the phone, one level deep. Desktop moves rows by drag and from their menus, with Undo; the phone moves them from a long press. The layout lives on the Host, so every client shows the same one; folds stay on each device.

### Changed
- One update for Desktop and its Host: Settings has one Zwiim box with one check and one Update. Update readies both, then Restart now or Restart when idle. Restart when idle waits for running agents only; open terminals are closed by the restart and no longer hold it. A Host bundled with Desktop now gets its updates only through Desktop.

### Fixed
- Starting a new session could be cut off by a restart when idle, because the Host read as idle while the first prompt was being sent.

### Security
- None.

### Compatibility
- Protocol revision 29. New capabilities: `workspace.layout`, `session.fork`. Older Hosts keep the flat workspace list and offer no fork.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. iOS 0.1.0 (build 5) for TestFlight testers.

### Provider changes
- None.

### Migration notes
- The upgrade sets the sidebar's order of repositories and worktrees once, to the order they were added, so a sidebar that sorted by recent use will look different. This cannot be undone by going back to an earlier version.

### Known limitations
- iOS build 5 predates this release: workspace groups and session fork are in the Android app and Desktop, not yet on TestFlight.
- An agent shows a task list only when it keeps one; ask for one in the prompt.
- Codex command output appears when the command ends, not live.
- Mobile dark text is #EDEFF0, not DESIGN.md's #DFE1E3.

## [0.1.0-rc.13] - 2026-11-03

### Added
- Task progress: when an agent keeps a task list (Claude Code's todos, Codex's plan, or Zwiim's progress tool for any other agent), Desktop shows it on the composer and the phone on its step meter, with each task and the current one. The list is saved in the worktree under `.zwiim/tasks`, so a dropped network, a closed laptop or a Host restart does not lose it.
- Continue unfinished tasks: when an agent stops partway, Continue starts a new session in the same worktree, with the same or another agent, that gets the tasks and the earlier chat attached. Retry and Retry in new chat carry the unfinished tasks on.
- The composers where a session starts say how to get a task list: "Ask for a task list to track progress".

### Changed
- Pull request check counts fold under the status on both clients: Desktop shows them when the status is clicked, the phone in the PR sheet.
- Zwiim's own tools show in the transcript by what they do, not by their MCP name.

### Fixed
- The Host feed could freeze when a worktree changed many ignored files (`target/`, `node_modules/`): new sessions never reached the session list, so new session tabs disappeared, and pull request state stopped, so the Merge strip never showed. Git commands that take input now read their output while it is written, with a time limit.

### Security
- None.

### Compatibility
- Protocol revision 26. New capabilities: `agent.progress`, `session.continue_plan`.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. iOS 0.1.0 (build 5) for TestFlight testers.

### Provider changes
- None.

### Migration notes
- None.

### Known limitations
- An agent shows a task list only when it keeps one; ask for one in the prompt.
- Codex command output appears when the command ends, not live.
- Mobile dark text is #EDEFF0, not DESIGN.md's #DFE1E3.

## [0.1.0-rc.12] - 2026-10-30

### Added
- When Claude Code or Codex can't reach its provider, the chat shows a can't-reach card with Retry (resend the turn in the same chat) and Retry in new chat (a new chat with a summary of the earlier one attached). The card outlives the agent process and a Host restart.
- Instructions for your agents (Desktop Settings > Instructions, the phone's Host tab): general text and text for resolving conflicts, Host-wide or per repository, up to 8 KiB each.
- Merge conflicts show on Desktop's pull request banner and the phone's PR strip as Merge conflicts / Resolve. Resolve starts a turn that asks the agent to fix them, including conflicts only GitHub sees, and a merge or rebase whose conflicts are all staged is finished.
- A Settings dialog on Desktop with search: chat and turn alerts, default models, Git (branch prefix, delete the branch on remove), Prompts (how agents open pull requests and name branches), Repository (worktree scripts, copied files, env, ports, preview URLs), Appearance (zoom, code and terminal fonts, code themes, syntax colors, color vision, ligatures, markdown style) and Advanced.
- Preview URLs open a worktree's app in the browser.
- Follow-ups: queue a message behind a running turn, or steer it into the turn.
- Auto-merge: GitHub merges a pull request once its checks pass.
- After a pull request merges, Desktop and the phone offer Continue or Archive. Archiving is never automatic.
- Remove a workspace (Desktop's repository ⋯ menu, the phone's worktree list): its worktrees are archived with their branches kept and the folder is left untouched. Adding the same folder again brings its sessions back.
- One options chip in the composer (Desktop and phone) for Mode, Model and Effort.
- Markdown files opened from the Files tab get a Preview toggle.

### Changed
- One Update button updates both the app and its Host.
- Long pastes attach as a text file instead of filling the composer.
- The phone never targets a repository root: New session in a Git root creates a worktree first, and Files, terminals and the workspace sheet always work in a worktree.
- Codex always gets Zwiim's harness instructions; a user's own `developer_instructions` is appended instead of replacing them.
- Approving a plan, or handing it off, moves the agent to Auto (full access).
- The data folder setting is gone from Settings > Advanced.

### Fixed
- A turn could leave conflict markers in place and the harness pushed anyway; the Host now refuses to push while files are unmerged or a merge or rebase is in progress.
- Codex commands that fail or are interrupted keep the output they printed.
- Files and New session on the phone never swap in another workspace's worktree.

### Security
- File names in conflict prompts are quoted and escaped, and the conflict marker scan skips paths outside the worktree.
- The can't-reach error is scrubbed before it is saved.

### Compatibility
- Protocol revision 25. New capabilities: `session.retry`, `host.instructions`, `settings`, `settings.git`, `settings.prompts`, `repository.settings`, `workspace.run_script`, `workspace.previews`, `settings.advanced`, `host.folders`, `session.follow_ups`, `session.steer`, `git.pr_auto_merge`, `workspace.remove`, `workspace.resolve_conflicts.github`.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. iOS 0.1.0 (build 4) for TestFlight testers.

### Provider changes
- Claude ACP adapter pinned to 0.99.0, Codex ACP adapter to 2.4.0.

### Migration notes
- The Host database gains can't-reach turns, repository settings, worktree ports and follow-ups; it migrates on first start.

### Known limitations
- Codex command output appears when the command ends, not live.
- Mobile dark text is #EDEFF0, not DESIGN.md's #DFE1E3.

## [0.1.0-rc.11] - 2026-10-27

### Added
- Keep this Mac reachable (Desktop, Settings > General): Always (recommended), Only while agents work or Never, with an Also on battery switch and a status line that says why the Mac would sleep. The Host holds the Mac awake by default and reconnects to Cloud within seconds of waking.
- Stay awake with the lid closed (Desktop, Settings): a signed power helper that ships inside the app keeps the Mac awake with the lid shut while it is on power with charge, and puts sleep back when it is turned off, the Mac is unplugged or the Host stops. It is set up once and approved in System Settings > Login Items.
- The phone's Host tab shows whether the Mac stays reachable, and hides it while the Mac is out of reach.
- Sign the Host's GitHub CLI in from Zwiim through GitHub's device flow: a GitHub tab in Desktop Settings, a GitHub group in the phone's Host tab, and Sign in to GitHub on every "GitHub CLI isn't signed in" message. No token reaches a client.
- A running sub-agent's clock ticks from when it started, and its tokens show live, including a background sub-agent while it runs.
- The Host checks whether each Git workspace still merges with its base and can send a session a turn asking its agent to resolve the conflicts (Host and SDK; no client UI yet).

### Changed
- Tool rows and sub-agent cards fold together from three on both clients ("2 tool calls, 1 sub-agent"), and Desktop carries a fold across the end of the history into the live reply.
- Desktop follows keep-awake status on the Host feed instead of polling.

### Fixed
- An unreachable GitHub no longer reads as signed out.
- Codex sessions reloaded from history keep their sub-agents' start times.

### Security
- The power helper runs as root through launchd and only answers the signed Zwiim Host; it sets sleep back before it stops, and `sudo pmset -a disablesleep 0` restores sleep by hand if it ever could not.

### Compatibility
- Protocol revision 13. New capabilities: `host.keep_awake` feed, `github.auth`, `subagent.started_at`, `background.tokens`, `workspace.conflicts`, `workspace.resolve_conflicts`.

### Provider changes
- None.

### Migration notes
- A keep-awake setting from an older Host carries over (on becomes Always, off becomes Never); new installs default to Always.

### Known limitations
- Lid-closed awake is macOS only; Linux and Windows are not supported yet.
- Merge conflicts are detected and resolvable through the protocol, but Desktop and the phone do not show them yet.

## [0.1.0-rc.10] - 2026-10-24

### Added
- Reset a session to before one of its messages, on Desktop and mobile: "Reset to here" under a message puts the workspace's files back to how they were when that turn started and, when the agent supports it, takes the chat back too. HEAD, branches and ignored files are never touched, and the files being replaced are saved first so nothing is lost. The Host saves a Git checkpoint at the start and end of every agent turn, kept under `refs/zwiim/checkpoints/` and removed with the session.
- Sub-agents from Claude and Codex show as one expandable row at their launch ("Agent • Sonnet 5.5"): their task, tool count, tokens spent and time, opening to their prompt and what they did, live, after a reconnect and from history. A sub-agent that keeps working after its turn stays with its launch, and one that was stopped reads "interrupted".
- While the agent waits on background work, the transcript (Desktop) and the Now bar (mobile) say how many tasks and for how long.
- The GitHub CLI (gh 2.102.1, MIT) ships inside the Desktop app and the Host update, so GitHub features work without installing gh.

### Changed
- Desktop folds three or more consecutive tool calls into one "n tool calls" row that opens to the calls, as mobile does.
- Long transcripts stay smooth: Desktop draws only the turns in view and only the live turn redraws while a reply streams; mobile keeps its history rows unchanged while streaming.
- Reconnecting skips history reloads the Host says are not needed, and a far-behind re-attach gets a fresh snapshot instead of a long replay.

### Fixed
- Codex sub-agents' work was dropped; it now shows under the sub-agent's launch.
- Claude sub-agents' text was dropped and their tool calls showed flat in the main reply.

### Security
- None.

### Compatibility
- Protocol revision 7. New capabilities: `session.revert`, `session.revert.chat`, `agent.subagents`, `session.background`. `session.options` carries `can_rewind_chat`; history turns carry `revertible`; snapshots and history carry `history_generation`.

### Provider changes
- Codex is told it supports native sub-agent sessions, so codex-acp forwards sub-agents' work.

### Migration notes
- None. Turns from before this version have no checkpoints and cannot be reset.

### Known limitations
- A Claude sub-agent's tokens appear when it finishes; its tool count is live throughout.
- Resetting the chat of a session's first turn is refused (there is no reply before it); its files can still be reset.

## [0.1.0-rc.9] - 2026-10-17

### Added
- Adding a folder on Desktop offers a "Create a private GitHub repo" checkbox, checked by default. Unchecked, or when gh can't be used, the folder is added as a local Git repository only.
- Claude and Codex plans get the same plan card on Desktop and mobile: Copy the plan, Hand off (start a new session in the same workspace that implements the plan, and stop this one), Approve, or type adjustments and send them as your next message. Abandon stays.

### Changed
- A new look on Desktop and mobile: cool graphite neutrals and one blue accent, which also marks what needs you; amber is gone. An agent at work shows a breathing mark, and the live turn shows how long it has been working.
- Desktop shows file icons by type, menus and dialogs animate open and closed, and the theme is applied before the first paint (no white flash in dark mode).
- Images an agent saves in the workspace show as a chip that opens the preview; agents open images instead of embedding them in replies.
- New sessions on Desktop start unattended.
- Sending plan adjustments now waits for the agent to stop planning, then posts them as your next message (Claude, Codex and Grok).

### Fixed
- Codex in Plan mode no longer starts editing files when your message says "Implement…"; it presents a plan for approval.
- After approving a Claude plan, the implementation no longer vanished from the session when the turn ended. The "clear context" approvals that moved the work into a conversation Zwiim could not see are no longer offered.

### Security
- None.

### Compatibility
- New capability `session.plan_hand_off`; plan answers accept `hand_off`, and `session.respond` returns the new `session_id` after a hand-off.

### Provider changes
- None.

### Migration notes
- None. Sessions already split by a "clear context" approval are not recovered.

### Known limitations
- Approve returns Claude to your normal mode; a mode chosen before planning (such as unattended) is not restored.
- Codex cannot block edits while planning: its Plan mode is only an instruction to the model. Zwiim now reminds Codex of Plan mode on every message, which kept it planning in every test, but this is not a hard guarantee.

## [0.1.0-rc.8] - 2026-10-12

### Added
- Two update channels. Stable gets released versions (0.1.0, 0.1.1, …); beta also gets early versions (0.1.0-rc.8, …) and every newer stable one. Desktop → About & updates → Get beta updates switches this app and the host on this computer together; for a remote host it switches only this app. Turning it off keeps the version you have until a newer stable one ships, never a downgrade. Until you choose, an early version follows beta and a released one follows stable.
- Desktop shows its update's download as a progress bar on the update card, with megabytes done, the total and the percent, then "Installing…" until Restart is offered. A download started from About & updates shows there too.
- Edit CSV and TSV files on Desktop: Edit in the preview makes cells editable, adds and deletes rows, and Save writes back only the changed rows (line endings, a BOM and the final newline are kept). Files up to 1,000 rows by 100 columns.

### Changed
- Tool output in the transcript is clipped at 20,000 characters on Desktop and mobile.

### Fixed
- Check for updates failed with "Could not fetch a valid release JSON" (HTTP 404) on Desktop and the Host: they looked only for the newest stable release, and none is published yet. A channel with nothing published now reads as up to date.
- Desktop left open for days now notices a new version: it looks again every 6 hours, not only shortly after launch.
- Large attachments no longer make the composer lag over a remote connection, and opening an image the agent viewed no longer freezes the app.
- Saving a file that changed on disk says so (with Reload) instead of failing with a generic error.

### Security
- None.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1. New op `host.update.set_channel` (local host authority) with capability `host.update.channel`. New error: `file_changed`.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. iOS 0.1.0 (build 3) for TestFlight testers.

### Provider changes
- None. Claude adapter 0.81.2, Codex adapter 1.13.1.

### Migration notes
- Coming from 0.1.0-rc.7 or earlier: install this version by hand once (Desktop from this release's DMG; it brings its Host). Earlier versions look for updates where none are published, so they cannot find this one. It follows beta from then on.

### Known limitations
- macOS on Apple Silicon only.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- Mobile has no channel setting; a host's channel is set from Desktop on the same computer.
- The Android app is not updated automatically: install each new APK by hand.
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.
- Pull requests, Continue and creating GitHub repositories need the GitHub CLI (`gh`) installed and signed in on the Mac running the Host.
- Over a remote (relay) connection, files above 10 MB cannot be previewed; they open on the same network.
- Slash commands in a terminal card were checked with Codex; Claude Code's path has not been checked by hand yet.

## [0.1.0-rc.7] - 2026-10-10

### Added
- Attach any file to a prompt on Desktop and mobile: PDF, spreadsheets, Word, HTML, CSV, ZIP and images, up to 10 MB per file and 10 files per message. Files are saved in the worktree under `.zwiim/attachments/` (never in `git status`) and the agent is pointed at them. Desktop attaches by button, drag-and-drop or paste; mobile picks from Photos or Files.
- Rich in-app previews of PDF, spreadsheets, Word documents, HTML and images, for attachments and workspace files, on Desktop and mobile. HTML renders as a live page at its own origin with no access to the Host; links to other sites open in the browser.
- Images an agent shows are saved as workspace files under `.zwiim/images/` and appear as chips that open in the preview. Previewable files the agent writes (PDF, HTML, images) open in the preview instead of the diff view.
- Adding a plain folder, or a repository with no remote, offers to create a private GitHub repository: pick the owner, edit the name (checked live), then Create repo. Add without GitHub is always offered. Needs the GitHub CLI (`gh`) signed in on the Mac running the Host.
- New worktrees get copies of the repository's ignored `.env` files (regular files up to 1 MiB; existing files are never overwritten).

### Changed
- Sessions and terminals run only in worktrees. Clicking a repository opens or prepares its worktree, and Desktop restores a worktree on start, never the repository folder itself.
- Sessions started earlier in a repository folder stay readable under an "earlier sessions" row, with Continue in a new worktree.
- A repository with no commits gets a first commit when added, so worktrees can branch from it.

### Fixed
- Images from agents were dropped or shown as inline data that could not be opened.

### Security
- The HTML preview runs at its own origin: no JS bridge on mobile, and on Desktop the app only takes commands from its own origin. The spreadsheet renderer is SheetJS 0.20.3, not the vulnerable npm `xlsx@0.18.5`; Word output is sanitized with DOMPurify.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1. New capabilities: `workspace.publish`, `attachments`, `file_ranges`. New errors: `root_workspace`, `publish_failed`, `attachment_not_found`, `attachment_too_large`, `file_too_large`, `file_too_large_for_remote`, `invalid_name`.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. Attachments and previews need this APK: it adds native modules (document and image pickers, file system, sharing, preview views). iOS 0.1.0 (build 2) for TestFlight testers, with the same native modules.

### Provider changes
- None. Claude adapter 0.81.2, Codex adapter 1.13.1.

### Migration notes
- None. Coming from 0.1.0-rc.4 or earlier, follow the migration notes of 0.1.0-rc.5 first.

### Known limitations
- macOS on Apple Silicon only.
- Only the stable channel is offered as an update.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- The Android app is not updated automatically: install each new APK by hand.
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.
- Pull requests, Continue and creating GitHub repositories need the GitHub CLI (`gh`) installed and signed in on the Mac running the Host.
- Over a remote (relay) connection, files above 10 MB cannot be previewed; they open on the same network.
- Slash commands in a terminal card were checked with Codex; Claude Code's path has not been checked by hand yet.

## [0.1.0-rc.6] - 2026-10-06

### Added
- Adding a plain folder (not a Git repository) as a workspace turns it into one: the Host runs `git init -b main`, writes a basic `.gitignore` if there is none, and commits everything as "Initial Commit", so every workspace can have branches and worktrees. Folders over 5,000 files or 500 MiB ask first, showing the file count and size. Plain folders added before this release are turned into repositories when the Host starts.
- File changes in a session open the changed file: the whole current file, with its uncommitted changes marked and unchanged stretches folded. Desktop has Unified and Split views; both apps have Copy and a Markdown preview.
- Every turn ends with a row showing its duration, the time it finished, and the files it changed.

### Changed
- Removing a worktree no longer stops at "terminal open": the Host closes the worktree's terminals itself. A running agent still has to be stopped first.

### Fixed
- None.

### Security
- None.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1. New error: `large_folder`, answered by retrying `workspace.add` with `allow_large`.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. iOS 0.1.0 (build 1) for TestFlight testers. The file viewer's Copy needs a mobile build that includes `expo-clipboard`.

### Provider changes
- None. Claude adapter 0.81.2, Codex adapter 1.13.1.

### Migration notes
- None. Coming from 0.1.0-rc.4 or earlier, follow the migration notes of 0.1.0-rc.5 first.

### Known limitations
- macOS on Apple Silicon only.
- Only the stable channel is offered as an update.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- The Android app is not updated automatically: install each new APK by hand.
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.
- Pull requests and Continue need the GitHub CLI (`gh`) installed and signed in on the Mac running the Host.
- Slash commands in a terminal card were checked with Codex; Claude Code's path has not been checked by hand yet.

## [0.1.0-rc.5] - 2026-10-05

### Added
- Continue after merge: once a worktree's pull request is merged, Continue (on the Desktop banner, or in the pull request sheet on Mobile) moves the worktree to a new branch made from the freshly fetched base. Sessions and terminals stay, and each session is told the new branch on its next turn.
- Agents can rename a worktree's branch with a new Git tool, `git_branch_rename`. It refuses in the repository root, on a detached HEAD, once the branch is pushed, and for a name already taken.

### Changed
- A new worktree's branch and folder are named after an Indian city (`pune`) instead of `zwiim/<8 hex>`, and a name is never reused in a repository. Until the branch is pushed, the agent is asked to rename it after the work it holds; Continue starts the next branch as `<previous>-v1`, `-v2`, and so on.
- macOS names the Host's background item after Zwiim, not the developer's name on the signing certificate.
- Zwiim's identifiers move to `com.zwiim`: Desktop `com.zwiim.app`, Host `com.zwiim.host`, Mobile `com.zwiim.mobile`.

### Fixed
- None.

### Security
- Continue refuses the repository root, a workspace where an agent is still working, uncommitted changes, a pull request that is not merged, and a branch that moved past the merged commit, so nothing unmerged is left behind.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1. New capability: `workspace.continue`.
- Mobile: Android app 0.1.0 (version code 1) as `com.zwiim.mobile`, installed from the APK. iOS 0.1.0 (build 1) for TestFlight testers.

### Provider changes
- None. Claude adapter 0.81.2, Codex adapter 1.13.1.

### Migration notes
- Start fresh: this release does not carry over anything stored under the old `dev.zwiim` identifiers. Before installing it, quit Zwiim, delete `~/Library/LaunchAgents/dev.zwiim.host.plist`, and remove the old app.
- A Host from 0.1.0-rc.4 or earlier refuses to update itself to one signed as `com.zwiim.host`: install the new Desktop by hand.
- Desktop asks you to sign in again and pairs as a new device. On its first start, macOS may ask whether `zwiim-host` can use its Keychain items: choose Always Allow. If that prompt is denied, the Host stops with a Keychain error instead of starting with a new identity; open Zwiim again to be asked again.
- The start-at-login choice and Desktop's window preferences start over from their defaults.
- Mobile is a new app: uninstall the old Android app, install the new APK and pair again. iOS needs a new App ID and App Store Connect record for `com.zwiim.mobile`.

### Known limitations
- macOS on Apple Silicon only.
- Only the stable channel is offered as an update.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- The Android app is not updated automatically: install each new APK by hand.
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.
- Pull requests and Continue need the GitHub CLI (`gh`) installed and signed in on the Mac running the Host.
- Slash commands in a terminal card were checked with Codex; Claude Code's path has not been checked by hand yet.

## [0.1.0-rc.4] - 2026-10-04

### Added
- Pull requests in Zwiim: once an agent opens a pull request for a worktree's branch, Desktop shows a banner and Mobile a strip with its checks as they run, and you can merge it from either one. The Host follows the pull request on GitHub and tells every connected client; the clients never ask GitHub themselves.
- Ask an agent to "raise a PR" and it commits, pushes the branch and opens the pull request against the repository's default branch.
- Slash commands that only work in an agent's own CLI (such as `/mcp`, `/model` or `/status`) run in a terminal card over the Desktop composer, which stays until you press Done. Commands the agent lists as skills or prompts still go into the message.

### Changed
- Desktop sidebar: the Workspaces header and each repository fold, removed worktrees fold under one row, and a working session shows a pulsing dot. Folds are remembered on the device.
- Desktop files: typed icons, and a folder that holds only a folder opens straight through on one row.
- Desktop chat: bare links read without `https://`, and links to files inside the workspace open as a tab.
- A pull request's first checks show within seconds of it opening.

### Fixed
- A merged or closed pull request reads `#12 Merged`, without the number twice, and its screen-reader label no longer reads out old check counts.

### Security
- Merge is pinned to the commit the client showed: if the branch moved since, the Host refuses it instead of merging something unseen. Nothing merges without a click, and branch protection still applies.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1. New capabilities: `git.pr`, `git.pr_merge`, `terminal.agent`.
- Mobile: Android app 0.1.0 (version code 1), installed from the APK; no store build yet.

### Provider changes
- None. Claude adapter 0.81.2, Codex adapter 1.13.1.

### Migration notes
- None.

### Known limitations
- macOS on Apple Silicon only.
- Only the stable channel is offered as an update.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- The Android app is not updated automatically: install each new APK by hand.
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.
- Pull requests need the GitHub CLI (`gh`) installed and signed in on the Mac running the Host.
- Slash commands in a terminal card were checked with Codex; Claude Code's path has not been checked by hand yet.

## [0.1.0-rc.3] - 2026-10-03

### Added
- Agents get Git tools from Zwiim: status, diff, log, create and switch branches, stage, commit, fetch, pull, push, and pull requests (create, view, checks, comments, merge). They run in the session's own workspace or worktree, never ask for a password, time out instead of hanging, and return structured results and errors. Pull requests use your installed `gh` and its login.
- In plan mode, the Git tools only read: a commit, push, merge or other change is refused until the session leaves plan mode.

### Changed
- An agent asks before using a Git tool, like any other tool, unless you have allowed it in the agent.
- Zwiim's session instructions no longer name the current branch, which went stale once the agent switched branches; they still name the origin's default branch.

### Fixed
- A cancelled Git status, log or diff no longer leaves its `git` process running.

### Security
- The Git tools cannot force-push, reset, clean, delete branches or run arbitrary Git commands, and a pull request merge never bypasses branch protection.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1.
- Mobile: Android app 0.1.0 (version code 1), installed from the APK; no store build yet.

### Provider changes
- None. Claude adapter 0.81.2, Codex adapter 1.13.1.

### Migration notes
- None.

### Known limitations
- macOS on Apple Silicon only.
- Only the stable channel is offered as an update.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- The Android app is not updated automatically: install each new APK by hand.
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.
- Pull request tools need the GitHub CLI (`gh`) installed and signed in on the Mac running the Host.

## [0.1.0-rc.2] - 2026-10-02

### Added
- The Android app is published with each release (`Zwiim_<version>_android.apk`), listed in `SHA256SUMS`.

### Changed
- None.

### Fixed
- None.

### Security
- The Android app is signed with Zwiim's own release key, not the public debug key, so no one else can sign an update to it.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1.
- Mobile: Android app 0.1.0 (version code 1), installed from the APK; no store build yet.

### Provider changes
- None. Claude adapter 0.81.2, Codex adapter 1.13.1.

### Migration notes
- An Android app installed from an earlier APK is signed with a different key: uninstall it before installing this one (on a phone with several profiles, from every profile). Pair the phone again afterwards.

### Known limitations
- macOS on Apple Silicon only.
- Only the stable channel is offered as an update.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- The Android app is not updated automatically: install each new APK by hand.
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.

## [0.1.0-rc.1] - 2026-10-02

### Added
- Zwiim Host Runtime: workspaces, worktrees, sessions, terminals, files and Git on your Mac, with the Zwiim Protocol V1 for clients.
- Zwiim Desktop for macOS (Apple Silicon), with the Host bundled.
- Signed releases: a signed `release.json` describes each release; the Host verifies and installs its own updates, tries each new version and rolls back one that fails.
- Desktop updates through the signed Tauri updater. A Desktop update brings its Host without a second download.
- Managed Claude and Codex adapters, pinned per release and installed from the npm registry with signature checks.
- Protocol compatibility: clients and Hosts agree on a protocol revision in `host.hello`; an app that is too old or too new says which side to update.
- Claude and Codex sessions get Zwiim's instructions (workspace, worktree and default branch, Git and safety rules) through each agent's system prompt; they never appear in the conversation. Codex developer instructions you set yourself (`~/.codex/config.toml` or `CODEX_CONFIG`) are kept.
- A new worktree starts from the origin's default branch (`origin/main` or `origin/master`) unless a base is chosen, never from a local branch. The Host fetches that branch just before creating the worktree; offline, or after 15 seconds, it uses the local copy.
- Agent sign-in from Desktop (Settings → Agents): sign Claude or Codex in with its own account in the browser, or save an API key. The status shows how each agent is signed in, and Sign out removes its saved key and stops its sessions.
- Codex runs with an OpenAI API key as well as a ChatGPT account.
- Keep this Mac awake while agents work (Settings → General, on by default): the Mac does not idle-sleep while a turn runs, and is let go when every turn has ended or on battery below 10%. The display can still turn off.
- Settings (⌘,): General (theme, starting the Host at login, keeping the Mac awake), Account, Agents, Connection, Devices, and About & updates in one place, with a control center at the foot of the sidebar.
- Transcript: thinking previews its first line and expands; a command shows with its output; an edit shows its file with +/− counts, and its diff on hover. Codex tools read like Claude's.
- Thinking is shown for Claude and Codex: Claude sessions ask for summarized thinking, and Codex defaults its reasoning summary to `auto` unless you set it yourself.
- Third-party notices ship inside the app (`Zwiim.app/Contents/Resources/THIRD_PARTY_NOTICES.txt`).

### Changed
- None.

### Fixed
- None.

### Security
- Release artifacts are trusted only through the release key compiled into each build, then by SHA-256 and the Apple Developer ID signature.
- A Host never runs an unverified download, never installs an older version, and refuses a release whose manifest changed after it was first seen.
- The Host's access token is kept in its Keychain item (or, where there is no keychain, an owner-only file), never in the database, and is not printed, logged or returned by any API.
- The Host database refuses credentials: provider API keys, remote connection tokens and credential-named agent environment variables (`*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*PASSWORD*`, …) are not stored there. Settings that only mention such a word, like `MAX_THINKING_TOKENS`, are kept.
- The Host is signed as `dev.zwiim.host` by the Zwiim team, and a Host update must be signed the same way, so it keeps access to the Host's Keychain items.
- Agent API keys saved in Zwiim are kept in the Mac's Keychain, never in the database, and are never sent back to any app. A saved Codex key is never written to `~/.codex/auth.json`, and the agent's shells and commands never see it.
- API-key-shaped text is redacted from errors, history, logs and diagnostics.

### Compatibility
- Protocol `zwiim/1`, revision 1; clients from revision 1.
- Mobile: no store build yet.

### Provider changes
- Claude adapter 0.81.2 (`@agentclientprotocol/claude-agent-acp`).
- Codex adapter 1.13.1 (`@agentclientprotocol/codex-acp`).
- Other agents are experimental and not supported in this release.

### Migration notes
- First release: nothing to migrate. Before any later migration the Host snapshots its database, and a failed update restores it.
- A development install that kept its access token in the database moves it to the Host's key store on first start and removes it from the database.
- A development install's credentials left in the database (provider API keys, remote connection tokens, credential-named agent environment variables) are cleared on first start; sign in to the agent again or set them in its own configuration.

### Known limitations
- macOS on Apple Silicon only.
- Only the stable channel is offered as an update.
- Updates apply when you restart the Host (Desktop → About & updates, or Update Host on Mobile).
- Keeping the Mac awake cannot stop sleep when a MacBook's lid is closed, unless it is on power with an external display.
- Agent sign-in and API keys are managed on the Mac running the Host; a remote Desktop shows their status only.
