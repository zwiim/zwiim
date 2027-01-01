# Design System — Zwiim Mobile

Source of truth for the Zwiim mobile client (`clients/mobile`, Expo + React Native).
Desktop shares the color tokens; see "Desktop" near the end.

Approved direction: variant A of the 2026-09-26 consultation (Now bar + approve
from the list).

## Product Context

- **What this is:** the remote command center for a Zwiim Host. The Mac running
  Zwiim Host executes everything; the phone monitors, steers, approves and inspects.
- **Who it's for:** developers who run coding agents on their own machine and step away from it.
- **Space/peers:** Claude Code Remote Control, Cursor Mobile, Grass, Tactic Remote, Happy.
  All converge on "remote control, not editor". The category's pain is the agent that
  sat blocked for 20 minutes on an approval nobody saw.
- **Project type:** native mobile app (iOS + Android, phone first).
- **Memorable thing:** *I always know what my agent is doing and what it needs from me.*
  Every screen decision serves this.

### Product boundaries (do not design past these)

- Mobile is a projection of Host state. It never owns workspace/session/agent state.
- Only design against capabilities the SDK exposes (`clients/sdk`). No push
  notifications (no push infrastructure exists), no file editing, no git write
  actions beyond what the protocol offers.
- "What happened while I was away" is tracked **on the device** (last-seen event
  `seq` per session, stored locally). It needs no Host change.

## Aesthetic Direction

- **Direction:** industrial / utilitarian on Graphite surfaces.
- **Decoration:** minimal. Surfaces separate by tone, not borders or shadows.
  Hairlines only where two same-tone regions meet (tab bar, list dividers).
- **Mood:** a serious instrument panel you can read at a glance in bad light,
  one-handed. Calm when things work; impossible to miss when the agent needs you.
- **Never:** gradients, glows as decoration, illustrated empty states, chat-bubble
  avatars, colored icon circles, centered-everything layouts. The one exception
  is the agent icons and agent dots in the model picker (see the Decisions Log, 2026-11-17).

## Typography — two voices

| Voice | Font | Used for |
|---|---|---|
| Prose | **Geist** | Anything a human or the agent says: messages, titles, buttons, labels, explanations |
| Machine | **Geist Mono** | Anything the system emits: paths, commands, tool rows, branch/worktree names, the Now bar, timers, counts, terminal output, code, diffs |

The rule is semantic, not decorative: if the text came from a filesystem, a
process, or a clock, it is mono. On the desktop, a worktree's name in the
sidebar uses the UI face (mockup v24); branch names stay mono.

- **Loading:** `@expo-google-fonts/geist` and `@expo-google-fonts/geist-mono`
  via `expo-font`; bundle weights 400/500/600 (sans) and 400/500 (mono). Hold
  the splash screen until loaded; no fallback flash.
- **Numbers:** tabular figures (`fontVariant: ['tabular-nums']`) for timers,
  counts, line numbers.
- **Dynamic Type / font scale:** respect OS scaling for prose; cap mono at 1.3×
  so terminal and diff lines stay usable.

| Token | Size / line | Weight | Font | Use |
|---|---|---|---|---|
| `display` | 28 / 34 | 650 | Geist | Screen large titles (Hosts, Sessions) |
| `title` | 20 / 26 | 600 | Geist | Sheet titles, empty-state headlines |
| `headline` | 17 / 22 | 600 | Geist | Status card line, host name in lists |
| `body` | 15 / 22 | 400 | Geist | Messages, row titles (500) |
| `callout` | 13 / 18 | 500 | Geist | Secondary labels, button text in dense rows |
| `caption` | 11 / 14 | 600, +0.06em, uppercase | Geist | Section headers (NEEDS YOU, WORKING) |
| `mono` | 12.5 / 18 | 400/500 | Geist Mono | Tool rows, Now bar, commands, paths |
| `mono-sm` | 11.5 / 16 | 400 | Geist Mono | Row metadata (`claude · r8-mobile`) |
| `term` | 12 / 16 | 400 | Geist Mono | Terminal output |

## Color

**Approach:** restrained, "Tide". Cool graphite neutrals + one accent + two status
colors. The accent is the only chromatic hue that is not a result: links, mentions,
focus, selection, the primary action, the active tab and **needs you**. Working is
not a color: it is a breathing neutral dot. Green and red mean done and failed.
Amber and yellow are not used anywhere. **Exception: syntax colors inside code**
(Desktop code blocks, file viewer, diffs) come from the chosen code theme and may
use any hue; they never leave the `code` surface and never carry status. An Editor
theme also brings its own page, for the Editor's code only.

| Token | Dark (default) | Light | Use |
|---|---|---|---|
| `bg` | `#121416` | `#FFFFFF` | Screen background |
| `chrome` | `#17191B` | `#F6F8F9` | Sidebar, tab bar, headers |
| `surface` | `#1E2123` | `#EFF1F4` | Cards, composer, grouped rows, chips, user bubble |
| `raised` | `#282A2D` | `#ECEEF1` | Sheets, secondary buttons, menus |
| `code` | `#0D0E10` | `#F3F5F6` | Command blocks, diffs (the terminal is `#0D0E10` in both themes) |
| `fg` | `#DFE1E3` | `#101214` | Primary text (dark softened from pure white to ease glare) |
| `prose` | `#C8CBCE` | `#2F3337` | Rendered markdown body (agent replies, previews) |
| `prose-strong` | `#E6E8EA` | `#0B0C0E` | Markdown bold and headings: brighter than body so emphasis reads by tone and weight |
| `mut` | `#A3A6A9` | `#5F6368` | Secondary text, metadata, **working** dot |
| `faint` | `#75787C` | `#8C9094` | Placeholders, idle dots, disabled; never essential text |
| `line` | `rgba(255,255,255,.07)` | `rgba(0,0,0,.08)` | Hairlines |
| `accent` | `#6CB4F0` | `#1A68B3` | Links, mentions, focus, selection, send, active tab, **needs you** |
| `accent-ink` | `#071A2B` | `#FFFFFF` | Text on accent |
| `need` | = `accent` | = `accent` | Alias kept for the needs-you roles below (badge, request edge, request action) |
| `need-ink` | = `accent-ink` | = `accent-ink` | Text on need |
| `done` | `#4CC38A` | `#1B7A50` | Completed, online host, `+` diff lines, passed checks, the Merge button |
| `done-ink` | `#0B2A1B` | `#FFFFFF` | Text on done (Merge only) |
| `err` | `#FF6467` | `#C8343A` | Error, revoked, destructive, `−` diff lines |
| `add-bg` / `del-bg` | `done` / `err` at 11% | at 10% / 9% | Diff line backgrounds |

Desktop (`clients/desktop/src/styles.css`) and mobile use the same values. Light
`done`, `err` and `mut` are darkened to reach 4.5:1 on white.

### Status semantics (one mapping, used everywhere)

| State | Dot | Source |
|---|---|---|
| Needs you | `accent`, 4px halo | `SessionSnapshot.pending_request != null` |
| Working | `mut`, breathing | `AgentStatus = prompting` |
| Ready / idle | `faint` | `connected`, no pending request |
| Completed | `done` | `SessionStatus = completed` |
| Error | `err` | `AgentStatus = error` / `last_error` |
| Disconnected | hollow `faint` ring | `AgentStatus = disconnected` |

Host dot: `done` = online, `faint` = offline, `mut` breathing = connecting/reconnecting.

**Connection path is never color-coded.** LAN and Cloud are both healthy; they
are shown as a mono pill with a glyph (`⌂ local`, `☁ cloud`). Color appears only
when the path is degraded (reconnecting → breathing `mut` dot and dimmed content; offline → `faint`).

**Dark mode** is default and follows the OS setting (`useColorScheme`) unless the
phone's Appearance setting picks Dark or Light. Light
theme is a full token set, not an inversion: surfaces use `surface` tint, `raised`
uses a hairline instead of tone, status colors are darkened for 4.5:1 on white.

### Mobile palette (2026-12-06)

The phone has moved to warm graphite neutrals, **ink** actions and a highlight the
person chooses. It differs from the desktop values above until the desktop accent
picker lands. Token names in `clients/mobile/src/ui/tokens.ts` are unchanged:
`accent` now holds ink.

| Token | Dark | Light | Use |
|---|---|---|---|
| `bg` | `#0F0E0C` | `#F5F3F0` | Screen |
| `surface` | `#191715` | `#FEFDFB` | Cards, rows, composer |
| `raised` | `#252220` | `#E9E6E1` | Sheets, secondary buttons |
| `code` | `#080706` | `#F8F7F4` | Diffs, code |
| `fg` | `#F2F0EC` | `#191512` | Text |
| `prose` | `#D3D1CD` | `#36322F` | Markdown body |
| `mut` | `#A4A19C` | `#625D58` | Secondary text, working dot |
| `faint` | `#6F6B67` | `#908B86` | Placeholders, idle dots; never essential text |
| `accent` (ink) | = `fg` | = `fg` | Primary button, send, stop, selected tab, selection, links, focus |
| `accentInk` | `#0F0E0C` | `#FEFDFB` | Text on ink |
| `need` | highlight | highlight | Needs-you dot, badge, request edge, Review button |
| `needText` | highlight mixed 72% with white (OKLab) | highlight mixed 62% with black | Needs-you text; stepped further until 4.5:1 on `surface` |
| `needInk` | `#000000` or `#FFFFFF` | same rule | Text on `need`, whichever contrasts more |
| `needSoft` / `needLine` | `need` at 10% / 40% | 10% / 45% | Needs-you row fill / ring |
| `done` | `#6AC48C` | `#187C49` | Done, passed checks, `+` lines, Merge |
| `doneInk` | `#04150B` | `#FFFFFF` | Text on Merge |
| `err` | `#F0646F` | `#C92F33` | Failed, destructive, `−` lines |

The **highlight** means needs you and nothing else. It defaults to Blue `#39B5EF`.
The presets are Blue, Teal `#2EC4B6`, Lime `#A3D94F`, Violet `#9B87FF`, Rose
`#FF5C8A`, Coral `#FF6B4A` and Orange `#FF7A1F`, and any color can be picked. Since
the person may pick amber, "Amber and yellow are not used anywhere" no longer holds
on the phone; the app itself still uses neither.

## Spacing

- **Base unit:** 4pt. **Density:** comfortable-compact.
- **Scale:** `2xs 2` `xs 4` `sm 8` `md 12` `lg 16` `xl 24` `2xl 32` `3xl 48`.
- **Screen gutter:** 16. Cards inset 12 from screen edge. Row vertical padding 11.
- **Touch targets:** minimum 44×44pt; list rows ≥ 52pt tall.
- **Thumb zone:** primary actions (Allow, Send, Stop, Connect, Scan) sit in the
  bottom 40% of the screen. Destructive actions never sit where the thumb rests
  (Deny/Revoke go left or behind a confirm).

## Layout

- **Approach:** grid-disciplined, single column, full-bleed rows.
- **Radius:** `sm 6` (chips, pills), `md 10` (buttons, inputs, command blocks),
  `lg 14` (cards), `xl 16` (composer), `sheet 20` (sheet top corners), `full` (dots, send/stop).
- **Phone sizes:** designed at 390×844. At ≤ 375pt wide, drop the workspace
  filter chips into a single "All ▾" chip and truncate metadata before titles.
  At ≥ 428pt, nothing grows except line length (cap prose at 34em).
- **Tablet / iPad:** out of scope for V1; the phone layout runs centered, max width 560.
- **Safe areas:** `react-native-safe-area-context` everywhere; the composer
  rides the keyboard (`KeyboardAvoidingView` / `react-native-keyboard-controller`).

## Motion

- **Approach:** minimal-functional.
- **Easing:** enter `ease-out`, exit `ease-in`, move `ease-in-out`; sheets use the
  platform spring.
- **Durations:** micro 80ms (press), short 180ms (row state change), medium 280ms
  (sheet, push), long 450ms (first connect transition).
- **Signature:** the working dot breathes (opacity .55↔1, 1.6s loop). The streaming
  caret blinks (1s). Nothing else animates on its own, except, while connecting
  to the Mac, the step rail's sweep (see States, Connecting).
- **Reduce Motion:** breathing, caret and the step rail's sweep
  go static (the rail's current part shows `mut` at 50%, parts fill at once); sheets
  cross-fade.
- **Haptics (`expo-haptics`):** light impact on Allow/Send; warning notification
  when a request arrives while the session is open; success on pairing.

---

## Information Architecture

```
Launch ──→ Hosts                               (root, remembers last Host;
           │                                    Connect your Mac while none is paired)
           ├─ Pair (full-screen modal flow)
                  └─ Host shell  ─ bottom tabs ─┬─ Sessions   (default; Review-all bar → Queue sheet)
                     └─ Host bar (switch sheet) ├─ Workspaces (cards of workspaces and their worktrees)
                                                └─ Mac        (the Host tab)
                        Session (stack push, hides tabs; drawer: Changes, Files, Terminal, PR)
                        Worktree (stack push: a worktree with no session yet)
                        File / Diff / Preview   (stack push)
                        Browse Mac              (stack push, from New workspace)
                        Request sheet           (modal sheet, from list or session)
```

**Navigation model (`@react-navigation/native` / Expo Router):**

- Root stack: `Hosts` → `HostShell`. Pairing is a full-screen modal stack. The
  phone has no account and no sign-in: a Mac is listed because this phone
  scanned its code and the Mac's owner allowed it.
- `HostShell` is a bottom-tab navigator with three tabs: **Sessions · Workspaces · Mac**
  (Mac is the Host tab).
  Max depth from a tab: 2.
- The tab bar floats (2026-12-06): a centered pill above the home indicator
  (or 12pt up without one), padding 5, gap 2, items 84×54 with full radius,
  icon 22, label 11 semibold. Fill `raised` at 78% over a blur on iOS; solid
  `raised` on Android, which has no blur (78% let text behind show through on a
  device), `lineStrong` hairline ring, a soft shadow. The selected tab sits on
  `fg` at 10% in `fg`, the others `mut`. It hides while the keyboard is up.
  Tab content keeps room under it so the last row scrolls clear.
- A **Host bar** sits at the top of every tab: host dot, host name, path pill, `▾`.
  Tapping it opens the Host switcher sheet. The user always knows which machine
  they are controlling.
- On launch with a remembered, paired Host, open straight into its Sessions tab
  and connect in the background (Hosts is one tap back).
- The Sessions tab carries a `need` badge (`need-ink` digits) with the count of
  pending requests across the Host.
- Sheets for contextual actions (switch host, connection mode, request review,
  session options, workspace and worktree, terminals). Never a full screen for a
  single decision.

### Workspace context

The Host's hierarchy is explicit: **Host → Workspace → Worktree**. A workspace
is a folder added on the Host (a root); a worktree is the root checkout itself
or one of its Git worktrees. The phone remembers, per Host, the worktree last
opened from Workspaces; New session starts there by default. Sessions stay Host-wide and attention-first: every row
names where it lives as mono `workspace · worktree` (`zwiim · fix-auth`; the
root checkout reads as its branch, `zwiim · main`) and the list is never
filtered by it. Pushed File and Diff screens carry the
same `workspace · worktree` as their subtitle. The phone never shows a Host
path; a workspace shows its `~/…` path only.

Adding a plain folder makes it a Git repository: `git init` on `main`, a basic
`.gitignore` written only if the folder has none, and everything committed as
"Initial Commit". A large folder (more than 5,000 files or 500 MB) asks first:
"Large folder", with the count, **Cancel** / **Add anyway**. On Desktop it is a
card in the sidebar; on the phone it takes the place of the Add button in
Browse Mac's bottom bar. If the init fails, the add fails and nothing is
registered.

Plain folders can still exist, such as a large folder the start-up sweep
skipped. It reads as just its name (`notes`, never `notes · root`). The Host
runs sessions and terminals only in worktrees, never in a root, so the phone
never targets one. A workspace's **New worktree** makes a worktree from its
branch and opens it, as Desktop's click does. A plain folder, or a repository
with no commits, becomes a repository with its first commit first, asking first
when large.

## Screens

### 1. Connect your Mac (first run)

- Shown while no Mac is paired. Large title "Connect your Mac", then a `surface`
  checklist: **Open Zwiim on your Mac** (`Settings → Devices → Pair a device`,
  current), **Scan the pairing code** (`it lasts 5 minutes`), **Click Allow on
  your Mac** (`when it shows the same 4 digits as this phone`). Under it, in
  `mut`: "No account needed on this phone."
- Bottom: **Scan pairing code** (full-width, 48pt).

### 2. Hosts (home)

- Large title "Hosts". Host bar is absent here (no host selected yet).
- The hosts sit in one `surface` card (radius `lg`, hairline dividers). One row per
  Mac this phone paired with (kept on the phone, with presence from each Mac's
  own Cloud), 64pt: a 40pt `raised` disc with a Laptop icon, **name** (`headline`),
  then the status dot and a mono meta line, and a `faint` chevron:
  - online + seen on this network: `⌂ same network · paired`
  - online, remote: `☁ via Zwiim Cloud · paired`
  - offline: `offline · last seen 2h ago` (from `last_seen_at`; a Cloud that
    can't be reached reads as offline, never as a missing Mac)
- Primary action is the row itself: tap a paired, online Host → connect → Sessions.
  Paired + offline rows are still tappable (open with the offline state).
- Sort: last used first, then online, then offline.
- Mobile is never a Host, so there is no "This computer" row. The equivalent
  signal is `⌂ same network`.
- Pinned to the bottom: a secondary **Add a Mac** (scan icon) opening Pairing.
- Long-press a row: a sheet "Remove {name} from this phone?" · "This phone
  forgets it. To stop this phone reaching it, remove the phone on the Mac too:
  Settings → Devices." · destructive **Remove**, **Cancel**.
- Glyphs like ☁ carry U+FE0E so Android draws them as text, not color emoji.
- Connecting to a row: the row's dot breathes and the meta line reads
  `connecting…`; on success push the Host shell (long transition).

### 3. Pairing (full-screen modal)

1. **Explain:** "Pair this phone with {Host name}." Body: "On your Mac, open
   Zwiim → Devices → Pair a device, then scan the code. The code lets this phone
   control that Mac. It works once and expires in a few minutes." Button: **Scan code**.
2. **Scan:** full-bleed camera (`expo-camera` barcode scanning), a 240pt square
   reticle with 14pt corner ticks, host name above it, "Point at the code on
   your Mac" below. Torch toggle bottom-left, Cancel bottom-right.
3. **Confirm:** after a valid parse, a sheet: "Pair with **MacBook Pro**?",
   mono line with the host id prefix, device name field (prefilled with the
   phone's name), **Pair** (accent). This is the moment the user sees which Host
   they are trusting.
4. **Pairing:** sheet shows "Pairing through Zwiim Cloud…", then, once the
   Mac's owner is asked, "Click Allow on your Mac", the four digits large in
   mono (letter-spaced), and "Allow only if {Host name} shows the same 4 digits."
   The Mac shows the same digits next to Allow / Deny (Desktop, below).
5. **Done:** check mark in `done`, "This phone can now control MacBook Pro.",
   **Open MacBook Pro**. Success haptic.

Failure copy (map from SDK error codes; always offer a next step):

| Code | Title | Body | Action |
|---|---|---|---|
| `pairing_invalid` (parse) | That's not a Zwiim pairing code | Scan the code shown in Zwiim → Devices on your Mac. | Scan again |
| `pairing_invalid` (pairing again, another Mac's code) | This code is for a different Mac | It isn't {Host name}'s code. Scan the one {Host name} shows. | Scan again |
| `host_unknown` | This Mac can't be reached through Zwiim Cloud | On your Mac, turn on Settings → Devices → Remote access, then show a new code. | Scan again |
| `pairing_expired` | This code expired | Codes last a few minutes. Show a new one on your Mac. | Scan again |
| `pairing_rejected` | This code was already used or has expired | On your Mac, deny any request you don't recognise, then show a new code. | Scan again |
| `pairing_denied` | Your Mac didn't allow this phone | Scan a new code, and click Allow on your Mac when it shows the same 4 digits as this phone. | Scan again |
| `host_outdated` | Update Zwiim on your Mac | This Mac's Zwiim is too old to pair a phone this way. Update it, then show a new code. | Scan again |
| `cloud_outdated` | This Mac's Zwiim Cloud needs an update | Ask whoever runs it to update it, then try again. | Try again |
| `host_offline` | {Host name} is offline | Open Zwiim on your Mac and make sure it's online. | Try again |
| `cloud_unavailable` / `network` | Can't reach Zwiim Cloud | Check your connection and try again. | Try again |

Camera permission denied: explain once, button **Open Settings**.

### 4. Host shell: Sessions tab (the Host home)

Approved layout (variant A):

- Host bar, and no title: the tab bar already says Sessions, and the page opens
  on its own controls (2026-12-24). Every session of the view shown on the Host,
  never filtered by a worktree (see Workspace context).
- **Workspaces | Chats switch** (2026-12-24), a 36pt segmented control right
  under the Host bar (`surface` track, radius 10, the chosen segment `raised`, 2pt inset), the same
  switch as Desktop's sidebar. It is there only on a Host with chats
  (`session.free`); an older Host lists what it has, with no switch. The choice is
  kept on this phone, per Host. Each view has the three sections below, so
  **Workspaces** lists the sessions in worktrees and **Chats** those with no
  workspace. The segment not shown carries an amber count (`need` on `need-ink`,
  mono, read as "2 waiting on you") of its sessions that wait on you. The review
  bar and the queue cover what waits in both views, and so does the Mac tab's count.
- **Start row** (2026-12-24), the first row of each view's list, under the
  switch and the only accent on the page: a full-width `surface` card (`raised`
  while pressed), radius 14, ≥56pt, with a 36pt round well tinted 12% `accent`
  holding a `Plus` in `accent`. The title is body weight and under it, in `mut`,
  the line says where it starts. **Workspaces:** "New session" over "in zwiim ·
  fix-auth", the worktree New session defaults to ("in zwiim · new worktree" for a
  workspace with none, "Pick a worktree" with no worktree at all); it opens New
  session. **Chats:** "New chat" over "No project needed. Move it into a worktree
  any time."; it opens New chat. A Host without chats shows the Workspaces row. It is
  a button whose label is the title and whose hint is the line. With nothing in the
  view the row still leads, and a quiet `mut` line under it says what is (not)
  here, so there is never a second create button.
- **NEEDS YOU `n`** section, oldest first (2026-12-06). Each request is a row on
  `need-soft` with a 1pt `need-line` ring, radius 14, ≥56pt: the session title,
  then one line with what the agent asks in `need-text` and ` · workspace ·
  worktree` in mono `mut`, the waiting time in mono `need-text` on the right.
  Tapping it opens the Request sheet (commands, diffs, plans, questions,
  connector calls alike); the session itself doesn't open. The sheet closes
  once the Host resolves the request, wherever it was answered.
- **Review-all bar** (2026-12-06): while a request waits and the Host is live, a
  bar floats 8pt above the tab bar, 16pt from each side, radius 20, `need` fill,
  in `need-ink`: "1 agent needs you" / "N agents need you", and under it the
  requests' titles joined by " · " at 75%, one line. On the right a 36pt
  "Review all ›" in `need` on `need-ink`; the whole bar is the touch target.
  The tab's content keeps room for it.
- **Queue sheet** (from the bar): progress segments (4pt, gap 4; answered and
  current `need`, the rest `lineStrong`), "k of N", then the current request: agent ·
  workspace and "Waiting 4m" in `need-text`, the session title, what it asks
  (`title`), the kind's body (command, diffs, plan, question picker, connector
  preview), "Open the session ›", and the kind's own answers, exactly as the
  Request sheet has them. The primary answer reads "· next" while another
  request waits after it. The queue is the requests waiting when it opened;
  ones that arrive while it is open join the end. It moves on when the Host
  resolves the current request (answered here or anywhere else), with a light
  haptic; nothing left shows "All clear · Nothing needs you" and Done. A plan
  handed off closes the queue and opens the new session.
- **WORKING `n`**: rows with breathing dot, title, mono meta
  `claude · site · main · Editing pair.tsx` (latest tool call title), elapsed time right.
- **RECENT**: completed/idle sessions, most recent first, relative time right.
- **Chats** (a session with no workspace) are rows in the Chats view. Their mono
  line has no place, as a chat is in none; one that moved reads `moved to zwiim ·
  fix-auth` (`moved to a worktree` when that worktree is gone).
- Tap any row → Session. Long-press → session actions sheet (Open, Stop turn if
  working, Delete).
- **New chat:** in the Chats view the start row opens
  the same pushed screen titled "New chat": no Workspace row, then Agent, the
  options it advertises, First prompt and Attach files, and a full-width **Start
  chat**. It starts with no workspace, and attached files go to a draft the Host
  makes for the first message. The Workspaces view's start row is New session, below.
- **New session:** the start row at the top of the Workspaces view → a pushed screen: one grouped card of rows, name left,
  mono value right, `›` to a picker sheet. Rows: **Workspace** (`todo · master`,
  `todo · pune`; defaults to the worktree last opened from Workspaces, picking
  here does not change that; its sheet is the workspace tree below), **Agent** (`agent.list`, unavailable agents disabled with
  their reason), then only what the agent advertises: **Model**, **Effort**,
  **Mode** (the agent's own modes by its names, a list sheet; its full-access
  mode asks first, "Turn on ⟨name⟩?", and shows in `need`).
  Effort follows the Model row: the levels that model offers, and no Effort
  row on a model without one (Haiku); an Effort pick comes back with a model
  that offers it (R8.14).
  Then **First prompt** and a full-width **Start session** in the thumb zone. A
  selected worktree that was archived shows `zwiim · fix-auth was archived` in red
  (`Workspace removed` when the Host no longer lists it) and Start
  stays disabled until another is picked; it never falls back to the root.
  Sessions never run in a repository's root: when the target is one (a
  workspace with no worktree, or nothing was chosen), Workspace reads `zwiim · new worktree`
  and Start makes a worktree from the root's branch, then starts there, as
  Desktop's one click does. Once made, that worktree is the target, so a start
  that fails after it says "The worktree was created, but the session didn't
  start. …" and trying again only starts the session.
  Start opens the new session; a failure keeps the prompt and says why.
- **Workspace tree** (New session's Workspace sheet): every workspace and its
  worktrees in one list. Head: **Workspace** · **New workspace** (Browse
  Mac, which comes back to New session with the added folder chosen), then
  search. Each Git workspace is a tile, `›` closed / `⌄` open, name (accent
  when it holds the choice), counts in mono, `~/…` path under it. Open, it
  hangs its rows on a hairline under the chevron: each live worktree `⎇ pune`
  with `from master@da336a4`, then `+ New worktree` in accent (creates it and
  chooses it). No **Root** row: sessions don't run there. The tile holding the
  choice starts open (else the first); others open on tap, several at once. A
  plain folder has no tile: it is chosen directly, with a dot.

### 5. Session (the most important screen)

Top to bottom:

- **Header** (52pt min, hairline below): back; the session title (`headline`,
  one line) over a subtitle row: `workspace · ⎇ worktree ▾` (`callout` `mut`,
  ellipsized in the middle, `· removed` for a removed worktree) → **Switch
  worktree** sheet (the workspace tree with no create rows; picking one opens its
  last session on screen, else its newest, else New session there), then the
  **PR pill** when there is one; `⋯` at the right. The pill is 22pt, `surface`,
  a 7pt dot in the PR's tone (breathing `mut` while checks run, `done` passed or
  merged, `err` failed) and `PR #12 · Checks running` in 12pt semibold; with no
  PR but conflicts with the base it reads `⚠ Conflicts` (`err` dot). The pill
  never truncates; the worktree does. Tapping it opens the drawer on the PR.
  `⋯` opens the **session menu** sheet: the title (`title`), `agent · workspace ·
  Host ⌂/☁` in mono, the context line (opens the **Context** figures in place),
  **New session here** (`secondary`, not for a removed worktree) and, while an
  agent is attached, **Stop agent** (`destructive`): it stops the agent, not only
  the turn (that is the composer's stop). A confirm sheet "Stop the agent?" says
  its background work stops too and that the session and transcript stay; the
  next message starts the agent again (R8.13).
- **A chat** (a session with no workspace; 2026-12-24) has the same header, with
  `Chat` (`mut`, plain text) as its subtitle. The `⋯` menu adds **Move to
  worktree…** (`secondary`, disabled with its reason while it can't run: already
  moved, offline, the agent working, nothing sent yet), which opens **Move to a
  worktree** (a worktree picker with no create rows, then a confirm: "Move to
  zwiim · fix-auth?", "A new session there carries this chat on. This chat stays,
  saying where it went. Files in its folder stay behind.", **Move** / **Cancel**),
  and a `destructive` **Delete chat**, which confirms ("Delete this chat?", "Its messages and the
  files in its folder on the Mac are removed.") and goes back. Once moved, the
  subtitle becomes an accent `↗ Moved to zwiim · fix-auth` that opens the new
  session. A chat has no strip, side button or drawer (no worktree), no retry or
  Continue, and no plan hand-off: the Host refuses them. It attaches files,
  stored in its own folder. A successful move carries the draft over and opens
  the new session, whose "Forked from" row links back.
- **Session strip** (44pt, under the header; R8.11), only when the worktree has
  more than one session: Desktop's tabs made thumb-sized. A horizontal scroll of
  pill tabs (32pt, max 176, one-line title, fading out at the right edge), oldest
  first: the open one `surface` with an accent border, the rest `mut` text;
  `need` / breathing `work` dot only while a tab needs you or works. The open tab
  scrolls into view. Tapping a tab swaps the session in place (no screen pushed);
  `+` pinned at the right → New session defaulting to this worktree. A removed
  worktree has no `+`.
- **Side button** (Work hub stage 3): a pill on the right edge of the
  transcript, 44pt wide, rounded on the left (18) and flat against the edge,
  `raised` over a blur on iOS (solid on Android, as the tab bar), hairline
  `line-strong`, the floating shadow. Top to bottom: a grip (only while it can be
  dragged), the Layers icon, the change count on `accent` / `accent-ink`, a
  breathing dot while a terminal in the worktree runs, and a small PR icon in the
  pill's tone. The transcript keeps 48pt clear on the right for it. It hides
  while the keyboard is up. **Tap** fans out labelled pills beside it (50pt,
  `raised`, icon and label, the count or dot): Changes, Files, Terminal, and
  `PR #12` (`Branch` for conflicts without a PR, `PR` when only the Host's GitHub
  error is there to read), over the scrim; above the button, or below it when it
  sits in the upper half; they enter nearest first, 35ms apart, over 180ms (a
  fade under Reduce Motion). Tap outside or the ✕ in the button's place closes
  them. **Drag** moves it up or down only (a 6pt slop keeps a drag from ever
  being a tap), clamped between the header and the composer, lifted to 1.06 with
  a light haptic on pick-up and drop. Where it was left is kept on the phone,
  across screens and launches. **While the agent works it can't be dragged**:
  no grip, drags ignored; a tap still opens the tools (user rule, 2026-12-06).
- **Drawer**: picking a tool slides a panel in from the right over a scrim, 92%
  of the width, from under the status bar to the bottom, rounded on the left
  (30), over 280ms (a cross-fade under Reduce Motion). Header: `⎇ worktree`
  (`headline`), `workspace · shared by n sessions` (`mut`) and a 44pt close
  button; under it segmented tool tabs (36pt, `surface` track, the selected one
  `raised` and twice as wide with its label; the others icon, count or dot).
  Switching tools keeps the drawer open and each tool's place; closing resets
  them. The scrim, ✕, a swipe right on its header (a third of its width, or a
  fling; it slides out from where the finger left it), or Android back (an open
  file first) closes it. Another worktree closes it, and so does its tool going
  away (the PR tool after Continue).
  - **Changes**: `n files +a −d`, then one 60pt row per changed file (its letter
    in a 24pt `surface` tile, the mono name, struck through when deleted, its folder
    and status, `+n −n`, `›`); a
    row opens its diff inside the panel under a compact header (back, the name in
    mono, its folder), with Prev / Next, Preview, Copy and View file. Live as
    files change.
  - **Files**: the worktree's folders and Find (Screen 6, Files panel); a text file
    opens inside the panel; images, pages and PDFs open Preview over the session,
    and back returns to the drawer.
  - **Terminal**: a chip per terminal of the worktree (breathing dot while it
    runs, `faint` once exited; the chosen one `raised`), `+` starts one there,
    `⋯` → Kill confirm. Below, the chosen one's output, the command line and the
    keys row. Its output streams only while this tool shows. The phone never
    resizes the terminal. None: "No terminals in fix-auth" and New terminal.
  - **PR** (V2.3): the Host follows the PR on GitHub and the panel only renders
    its feed; the phone never asks GitHub. Title, mono `#12 · main ← fix-auth`,
    the status as a tag tinted 12% in its tone and the counts as a `surface` tag
    (`2 passed · 1 failed · 1 running`), then a row per check (`✓` `done`, `✕`
    `err`, breathing dot running, `–` `faint`; mono `workflow / name` over its
    state; `›` opens its run in the browser). Then, while open:
    - GitHub would merge it now: `Squash and merge into main. The branch
      stays.` (the method the Host reports) and a 48pt **Merge #12** in `done` /
      `done-ink`, the only green button.
    - Otherwise GitHub's reason in `mut` ("Not connected to the Host" while
      offline), and: **Ask the agent to fix it** (`primary`) when a check failed,
      which puts "Fix the failing lint and test checks." into this session's
      composer (after a blank line when there is a draft), closes the drawer and
      puts the cursor there, sending nothing; **Auto-merge when checks pass**
      (`secondary`, "Auto-merge" when waiting on review) on a Host that serves it
      (protocol 22); **Cancel auto-merge** (`secondary`, X, no confirm) once on,
      under "Merges when checks pass".
    - Conflicts with the base (with or without a PR): the conflict line, the
      files, and **Resolve conflicts** / **Rebase instead**, handing them to the
      session's agent; they stand where Merge would.
    - Always **Open on GitHub**.
    Merge never fires from the panel itself: it turns into its confirm, "Merge
    #12?" and "Squash and merge into main at abc1234. GitHub merges it now, and
    only if nothing changed since; the branch stays.", with **Merge** (`done`)
    and **Cancel**. The Host merges at that head or refuses: a push since then
    reads "The pull request changed since you looked", a block reads GitHub's
    reason, both in `err`. A success haptic, then the pill reads `Merged` at
    once. Auto-merge confirms too: "Auto-merge #12?" and "Squash and merge into
    main once checks pass. GitHub merges it by itself, with Studio Mac asleep or
    not. Pushes you make before then are merged too, once they pass.", with
    **Turn on auto-merge** and **Cancel**. A repository without auto-merge reads
    "Auto-merge is off for this repository on GitHub." in `err`. Once merged, in
    a worktree whose Host serves it (V2.4), "Start a new branch from main, where
    #12 landed. Sessions stay; each agent is told on its next turn. The old
    branch stays." and a 48pt **Continue** (`accent`, GitBranchPlus), no
    confirm; then the pill and the PR tool go. The Host's refusals read in `err`:
    "An agent is still working here. Wait for it or stop it, then Continue.",
    "Uncommitted changes here. Commit or discard them first.", "This branch has
    commits #12 didn't merge. Continue would leave them behind.", "#12 isn't
    merged on GitHub yet.", or the merge wording for GitHub and the connection.
    Next to it (on any Host) **Archive** (`secondary`, Archive icon) removes the
    worktree in one tap; its sessions stay readable. Nothing happens by itself on
    merge. Running work is refused in `err` ("1 agent running — stop it to
    archive."). Uncommitted changes turn the panel into "Discard n uncommitted
    changes?" · **Discard and archive** (`destructive`) · **Cancel**. When the
    Host's GitHub CLI is missing or signed out, the panel says so and what to do
    (GitHub sign-in on the Mac tab where the Host offers it).
- **Transcript** (inverted `FlatList`, newest at the bottom):
  - user messages: right-aligned `surface` block, radius 16/16/4/16.
  - agent messages: full-width prose, no bubble, markdown rendered; inline code
    and paths in mono.
  - thoughts: collapsed single mono row `◦ Thinking…` (tap to expand, `mut`).
  - tool calls: one mono row each: status glyph (`✓` done, `✕` failed, breathing
    dot running), **kind** (`fg`), target (`mut`), diff counts in `done`/`err`.
    Three or more consecutive tool calls and sub-agent cards fold into `▸ n tool calls`,
    `▸ m sub-agents` or `▸ n tool calls, m sub-agents` (`1 tool call`, `1 sub-agent`), with
    ` · n failed` counting failed sub-agents too and the breathing dot while any of them runs;
    a run joins across the history's end into the live turn, and a sub-agent whose launch is
    not in the reply shows last, folding with a run it follows. Tap a row → tool detail sheet
    (command output, diff).
  - **Agent UI** (a working tool an agent showed, as A2UI): a `surface` card,
    radius 14, hairline `line`, after the reply its turn is in. Its 44pt head
    row: chevron, `LayoutDashboard` and the title (`callout`), tap to fold
    (open by default, folded kept while the app runs), and `Maximize2` to open
    it full screen (a pushed screen with ✕, same values). The surface sits
    under it with 12 padding and 12 between parts, in the phone's own parts:
    inputs on `bg` with a `lineStrong` hairline (radius 10, 44pt); a hand-built
    **Slider** (4pt `raised` track, `accent` fill, 24pt `surface` thumb ringed
    in `accent`; a vertical drag still scrolls the chat); check boxes, radios
    and chips in `accent`; a dropdown opens a sheet; dates in the native picker
    (iOS compact, Android dialogs); **Stat** a `callout` `mut` label over a
    `title` tabular value; **Chart** in react-native-svg, series colors
    `accent`, `done`, `syntax.keyword`, `syntax.number`, `mut` (never the
    highlight), `line` gridlines, a tap writes that point's values in a
    `raised` box under it; **Table** scrolls sideways, `raised` header, a tap
    sorts. The phone has no amber, so a warning badge or alert is outlined in
    `err`. A Tooltip is a long press. A link asks in a sheet first ("Open this
    link?", the address in mono, **Open**, **Cancel**).
  - **since you left** divider: accent mono label with the count of events since
    the device last saw this session; auto-scroll lands on it on open.
  - streaming: the last agent message ends with the accent caret.
- **Now bar** (inside the composer's top edge, 34pt, `monoSm`, `accent` at 8%,
  hairline under):
  - working: breathing dot · `Running npm test -- lan` · elapsed
  - working through a plan: the plan's pips · `Editing lan.ts · Plan 2/5` ·
    elapsed; a tap opens the tasks sheet
  - thinking: `Thinking` · elapsed
  - needs you: `need` tint, `Waiting for you · Edit transport/lan.ts` · **Review** → Request sheet
    (and the sheet auto-presents once when the request arrives while the screen is open)
  - reconnecting: `Reconnecting… retry in 3s` (from `ConnectionState.retryInMs`)
  - idle / completed: bar hidden.
- **Composer** (`surface`, radius 16): the Now bar, a multiline input "Reply or
  steer…" (", or type /" when the agent lists commands), then one row: attach,
  the picker chip, the context ring, send (the Desktop composer's shape). The
  chip is 30pt, radius 15, `raised`, `monoSm` `mut`: the agent icon and the
  session's options in one line, `Ask · Opus 5.5 · High ⚡ ⌄` (each part only as
  the agent offers it; effort only while the model offers one; `⚡` while Fast is
  on). Auto makes it a solid `need` chip in `need-ink`, and the whole composer
  takes a 1pt `need` border; while a turn runs the border is `accent` at 45%. The
  20pt ring shows the share of the context window in use (`accent` arc on a
  `faint` track; a dashed `faint` ring until the agent reports both figures),
  with no figure beside it; it opens the session menu. While a turn runs, a
  `monoSm` `faint` line under the input reads "Options change when the turn
  ends" and the chip dims, and a 36pt `err` round **stop** → `session.cancel`
  takes send's place (send returns beside it once a steer is typed). The chip
  opens **Agent & model** (R8.15).
  While a turn runs, send stays available only if the agent accepts it;
  on `turn_in_progress` show "The agent is still working. Stop it or wait."
  Slash commands: typing `/` at the start or after a space opens a list over the
  input of the session's `SessionCommand`s (before the agent lists them, the ones
  it listed last time), names starting with the typed text first; a tap writes
  `/name ` into the message. The list shows five; with more, a last row
  "Search all N commands" opens a sheet with every command and a search field. `/mcp`, `/model`, `/config` and `/status` are left
  out: their screen is the agent's CLI, which the phone does not have.
  Unsent text is kept per session (in memory on the phone, never on the Host),
  so switching tabs or worktrees keeps each draft; a send the Host takes clears
  only that session's draft, and a failed send keeps it (R8.12).

**Agent & model sheet** (the composer's chip; R8.15): one page, titled
**Agent & model**. A fork nothing was sent to yet, on a Host with
`session.set_agent`, shows a horizontal row of agent chips (44pt, snapping chip
by chip; the current one with an `accent` border; one that can't start dimmed
with its reason, `setting up`); otherwise one locked row, `Claude Code · set at
first message`. Then a full-width search field, "Search ⟨agent⟩ models", with
**Show all N** in `accent` at its right; the first 5 models show, Show all
expands in place (**Show less**), typing searches every model and hides it, and
`✕` clears. Model rows are one line: the name, the description in `faint`, an
`accent` check on the current one. **Effort** (only with two or more levels) is
a segmented switch, one segment per level the Host reports, its label shrinking
to 11pt and then ellipsizing; the current level's name shows at the right of
the heading in its heat colour. The highlight heats with the level, spread
evenly over however many there are: calm blue, blue, violet, pink, fire orange,
with glow, a passing shine and sparks at its edges growing toward the top. A tap
travels through each level in between, lighting and ticking (haptic) each; a
drag follows the finger and settles on the level under it. **Mode** is a row
opening a list of the agent's modes with their descriptions (shield, list-check
for its plan mode, shield-off for its full-access one); the full-access one (by
the agent's kind) asks first and shows in `need`; Codex's Plan is a switch row.
**Speed**, where the adapter offers its own speeds for the model (codex-acp's
Standard / Fast / Ultrafast), is a row above Mode opening a list of them under
the adapter's names with their descriptions; the chip names one other than the
first ("Manual · GPT-5.5 · High · Fast").
**Fast**, a switch row, shows only when the model offers it (`session.fast`).
Each pick is sent alone (`session.set_options`, or `session.set_agent`) and the
sheet stays open showing what the Host reports, so a new model brings its own
effort (or none) and the switch moves to it. While a turn runs, offline, or
during a change, the controls dim with the reason in `mut`; a refusal
(`turn_in_progress`, `option_unavailable`) shows in `err` and the control goes
back to what the Host holds.

The **Context** figures (from the session menu): a 6pt accent bar (only with
both figures) and one
mono line, `37,738 of 1,000,000` with `962,262 left` at the right (a missing
figure is named: `window not reported`, in `faint`). After a finished turn, a
fold **Last turn · 87,352 tokens ⌄** opens rows Input, Output, Cache read,
Cache write, Reasoning, Total, values in mono with tabular numbers. A figure
the agent didn't report reads `not reported` in `faint`; nothing is estimated,
and Left is only `Window − In use` when both were reported. Footnote: "As
⟨agent⟩ reports them. Nothing here is estimated."

**Forking from a turn**: right after a finished turn's time, a fork icon in
`mut`, a 44pt target labelled **Fork** (nothing on a Host without `session.fork`). Off
at 40% while the agent runs or offline, with the reason as the accessibility
hint. A tap opens a sheet with **Fork to new tab** and **Fork to new worktree**, as
the Host offers them through the turn's `fork_targets`. Picking one forks and
opens the new session over this one, with a success haptic, so Back returns to
the source, which keeps running. Forking an older turn in place asks first in
the same sheet: the files stay as they are now and the new session is told so.
A refusal shows there too, in `err`. A fork opens in the same place every time:
titled **Fork of ⟨title⟩**, idle, with the source's model, permission and thinking
options, and whatever was in the source's composer already typed or attached. No
agent turn runs on its own. Every fork, on every agent, carries the chat the same
way: a `Transcript of ⟨title⟩.md` chip waits at the top of the composer, ahead of any
files, its full name and no size. Its file labels each side **User** and **Assistant**.
Tapping it opens the markdown; its X takes it back for good; send is on with the
chip alone. The Host holds the chip, so it survives a restart and shows on every
client. After a send it is a normal sent chip on the message, and it stays pending
until a turn that carried it ends well. If the file is gone the send is refused
once, in `err`, and sending again goes on without it. Until the first message the
transcript shows **New chat in ⟨workspace⟩** in place of **No messages yet**. A fork
to a new worktree shows a card there instead: **You're in a new copy of ⟨repository⟩
called ⟨name⟩**, then `Created ⟨branch⟩ and copied ⟨n⟩ files`, mono.
A fork's transcript opens with **Forked
from ⟨title⟩**, `accent` and linking back while the store lists the source,
`mut` otherwise. Desktop keeps the icon in the same place, ahead of the file
chips, and shows the options in a popover on hover or click: a click pins it until Escape, a click
elsewhere or a pick. While forking is off the options stay there, disabled,
with the reason as a tooltip, as is the older-turn note.

**Request sheet** (shared by list and session): title from the request;
- permission: command block or diff list (file header rows, unified diff in `code`,
  horizontal scroll per file), then the agent's options as a vertical button
  stack, allow-once last and in `need`.
- question: each `QuestionSpec` as a titled group of options (radio or checkbox
  per `multi_select`) with descriptions; **Send answer** (`need`), **Decline** ghost.
- plan approval: rendered markdown plan; **Approve** (`need`), **Request changes**
  (opens a feedback field), **Abandon** (ghost, `err` text, confirm).

**Worktree screen** (Work hub stage 4): a Workspaces row for a worktree with
no session opens the session screen's header (back, the worktree's name, the
workspace in `mut`, the PR pill) over an empty chat: "No sessions in fix-auth
yet" · "Start one and it will work in this worktree.", and **Start a session
here** (`primary`, 48pt) in the thumb zone. The side button and drawer work as
on a session, without Ask the agent to fix it. Starting one replaces this
screen with New session; once the worktree lists a session, it takes this
screen's place, so Back never returns to an empty screen. An archived or
removed worktree says "This worktree is gone" with **Back**.

### 6. Workspaces tab

Where the work lives, one tap from its hub (Work hub stage 4). Inspection of a
worktree happens in its session's drawer (Screen 5), not here.

- Host bar → large title "Workspaces" with `+` (New workspace: the chooser,
  a folder on the Mac or a GitHub project; Browse Mac when the Host can't
  clone). Clone cards under the title while a clone runs. A search field,
  "Find a workspace", filters on the phone: a workspace matching by name, alias
  or `~/…` path shows all its worktrees; one whose worktree name matches shows
  just those; none: `No workspace matches “auth”.` Search is flat. File search
  stays in a worktree's Files panel.
- Workspaces follow Desktop's order and groups. A group is a `caption` header:
  chevron, name, count; tapping folds it (kept on the phone), long-press opens
  its actions (**Rename**, **Move up**, **Move down**, **Delete** in `err`).
- **Workspace card** (`surface`, radius 20): a 38pt neutral letter mark
  (`raised`, `mut` letter), `alias ?? name` (`headline`), mono `~/Projects/zwiim`,
  and `⋯` (also long-press) for its actions: **Move to group** (the groups,
  **No group**, **New group...**), **Move up**, **Move down**, last **Remove** in
  `err`, which confirms "Remove zwiim?" · "Its 2 worktrees are archived. Files
  in `~/Projects/zwiim` on {Host} aren't changed. Add the folder again to bring
  it back, sessions and all." A Host without layouts offers Remove alone.
  Moving is by menu, never by drag on the phone.
- **Worktree row** (≥52pt, hairline above): the worktrees hang under the card
  as a tree. A `faint` hairline trunk drops from the letter mark's middle,
  an elbow runs into each row at its middle, and the last row's trunk stops at
  its elbow (└). Rows start under the workspace's name, so their hairlines
  never cross the trunk; the lines follow the row's height at any text size.
  Then: branch icon, the worktree's name, one status line, up to 4 session
  dots (needs you, then working, then the newest), `›`. The status line,
  first that applies: the request waiting longest, in `need-text`; what the
  most recently active agent is doing, in `fg`; else `mut`
  `2 sessions · 3 changed · PR #14` (`No sessions`; changed only when some;
  `Conflicts` when the branch conflicts and has no PR). The count is the same
  as the side button's badge. Tapping opens the session last on screen there
  (else the newest), or the Worktree screen when it has none; it also becomes New session's default.
  Long-press (and a screen-reader action) archives it: "Archive ⎇ fix-auth?" ·
  **Archive** (`destructive`) · **Cancel**. The Host answers: agents or
  terminals running there → "Still running in ⎇ fix-auth", the sessions it
  names plus mono `1 terminal running` / `1 agent starting`, and **Stop n agents
  and archive** (a remaining terminal keeps it blocked, with **Check again**).
  Uncommitted changes → "Discard n uncommitted changes?" · **Discard and
  archive**. The phone says "archive" for what the wire calls remove.
  Archived worktrees are not listed here; their sessions stay on Sessions.
- Last in each card, **New worktree** (`mut`, `+`): one tap, created from the
  workspace's current branch, then its Worktree screen opens. A large plain
  folder asks first in place ("Large folder", **Cancel** / **Add anyway**).
- **Empty:** no workspaces: "No workspaces yet" · "Add a folder on {Host} to
  work in it from here." · **New workspace**.

**Files panel** (the session drawer's Files tool): one folder at a time.

- **Path bar** (48pt, hairlines above and below): `‹` up one folder (below the
  top), the mono path `zwiim / src / auth` (the current folder in `fg`, the
  rest `mut`; tap a segment to jump up), and a search button on the right.
  Search swaps the bar for a field ("Find a file in fix-auth") and **Cancel**;
  it matches file names anywhere in the worktree (the Host skips build and
  dependency folders). Results show the name and its folder, `./` at the top.
- **Tree** (`workspace.tree`, two levels per folder): folders first, then
  files. Rows are 52pt mono names with a hairline: a folder ends in a `faint`
  `/`, says `3 items` / `empty` in `faint`, and has `›`; a changed file carries
  its letter (M `fg`, A/? `done`, D `err`); a folder with changes under it
  carries a small dot. No nested indentation.
- **Empty states:** empty folder: `∅` "This folder is empty" · "archive/ has
  nothing in it on zwiim · fix-auth." · **Up one folder**. No search results:
  `∅` "No files named “router”" · "Searched every folder in zwiim · fix-auth."
  Before typing: mono "Type part of a file name".

**Pushed screens.** File and Diff (also shown inside the drawer) are stack pushes with
mono `workspace · worktree` as the subtitle (a file adds its folder first:
`src/auth/ · zwiim · fix-auth`). Back always goes up one level.

- **File** (`files.read`): read-only, mono, line numbers in `faint`, keyword-level
  syntax color in a muted palette on `code`, a `wrap` toggle (on by default). A
  changed file shows a `surface` strip under the header, `M Modified on fix-auth
  +9 −3 Diff ›`, which opens its diff. Binary: "Can't preview logo.png" · "Binary
  file. Open it on {Host} to view it." Empty: "This file is empty".
- **Diff** (`git.diff`): a strip with the status badge (`M · Modified`) and
  `+n −n`; unified hunks on `code`, each introduced by a mono place
  `line 14 · createSession()`, one line number in `faint`, a `+`/`−` column,
  green/red tinted rows, horizontal scroll for long lines. **View file** in the
  header (not for a deleted file); a bottom bar steps through the worktree's
  changed files: `‹ Prev` · `2 of 4` · `Next ›`. File ⇄ Diff of the same file
  swaps instead of stacking.

**Browse Mac** (stack push from New workspace): the Host user's home folder,
one level per screen, to add a workspace.

- Header: close `✕` (cancel, nothing is created), title "Browse Mac", mono
  subtitle `~/Projects`.
- A `..` row when below `~`, then **+ New folder** (accent), then folder rows:
  `▸ name/` in mono with `Git` and `Workspace` tags (`surface` pills,
  `monoSm`). Folders Zwiim can't read are dimmed and not openable. Hidden
  folders are never listed; nothing above `~`.
- **New folder** opens a sheet: title "New folder", mono `in ~/Projects`, a name
  field, **Create folder** (`primary`, 48pt). Names are one plain folder name:
  no slashes, not starting with a dot (said inline before sending). The Host
  makes exactly that folder; the phone then opens it, so the bottom bar offers
  **Add ~/Projects/new-app**, which makes it a Git repository.
- Bottom bar (hidden at `~`, which can't be a workspace): **Add ~/Projects/zwiim**
  (`primary`, 48pt). Adding selects the new workspace's root and returns to
  Workspaces; a folder that is already a workspace selects that one. Adding a plain
  folder makes it a repository with an "Initial Commit". A large one swaps the
  button for an inline prompt: "Large folder", the count, **Cancel** /
  **Add anyway** (48pt, side by side). Add anyway keeps its adding state until
  the add ends.
- Android back climbs one folder before leaving.

### 7. Terminals (the drawer's Terminal panel)

A watching surface first, an input surface second. A worktree's terminals live
in its session drawer (Screen 5): a chip per terminal, `+` for a new one.

- Empty: `>_` "No terminals in {worktree}" · "Start one to run commands on
  {Host}." · **New terminal**.
- **Terminal output:** full-bleed `code` background, `term` type, output follows
  the tail; scrolling up pauses follow and shows a `↓ Live` pill to resume.
  Default is **watch mode** (no keyboard). A bottom bar holds a single-line
  command field ("Run a command…", sends line + Enter) with a round `accent`
  send button, and under it a keys row: `Esc` `Tab` `Ctrl-C` `↑` `↓` `←` `→`
  `⏎`. Tapping the field is the only thing that raises the keyboard.
- Rendering: parse ANSI into styled native text rows (or a WebView xterm if
  performance demands). Do **not** call `terminal.resize` on open: the PTY is
  shared with Desktop, and resizing reflows it there too. Render at the Host's
  column count with horizontal scroll; a pinch or `⋯ → Fit to phone` may resize
  explicitly.
- A running terminal has **Kill** (confirmed in a sheet). An exited terminal
  shows "Exited · output kept on {Host}" in place of the input bar and a
  **Close** action.

### 8. Host tab (Mac)

Labelled **Mac** in the tab bar and its title (2026-12-06). Secondary settings,
grouped list:

- **Connection**
  - Status line: "Connected locally" / "Connected through Zwiim Cloud" /
    "Reconnecting…" / "Offline", with the path pill.
  - **Connection mode** row → sheet with three options and one-line explanations:
    **Automatic** (recommended): "Direct on the same network, Zwiim Cloud everywhere else."
    **Local only**: "Only when this phone is on the same network. Never uses the Cloud."
    **Cloud only**: "Always through Zwiim Cloud."
  - No IPs, ports or keys on this screen.
- **Devices** (`device.list`): rows with device name, `paired 3 Sep`, last seen;
  this phone marked `This phone`. Swipe or `⋯` → **Revoke** (confirm sheet in
  `err`: "Revoke {name}? It will lose access to {Host} immediately."). Revoking
  this phone is allowed and returns to Hosts with the not-paired state.
  **Pair another device** row: explains pairing happens by scanning a code
  shown on the Mac.
- **Host**: host name, host id (mono, copyable), Zwiim version from `host.hello`,
  and whether the Mac stays reachable (dot `done` when kept awake, `faint`
  otherwise; 'Mac on battery: may sleep'; warnings in `mut`; hidden while the
  Host is out of reach). Read-only: the setting lives on the Mac.
- **Connectors** (`connector.list`): one row per connector: status dot,
  name ("Linear (Work)" when labelled), its server in mono, and Connected /
  Off (turned off on the Mac) / Needs a key / Can't reach server / Checking /
  Disconnecting. Tapping a row opens an inline confirm: "Disconnect {name}?
  Agents on {Host} lose it and its key is deleted." with Keep and a
  destructive Disconnect. Last row: "Set them
  up in Zwiim on {Host}." with Refresh. Nothing else changes here; hidden when
  the Host has none or is from before connectors.
- **Appearance** (kept on this phone): System / Dark / Light, then **Highlight
  color**: "Marks the agents that need you. Everything else stays neutral.", seven
  preset swatches (the person's own color shows first as "Yours", the last preset
  dropped), a `+` swatch and a preview of a waiting request in the highlight. `+`
  opens the picker sheet: a saturation/brightness square, a hue bar and a hex field.
  The app recolors live while dragging. The preview and Done close it.

## Components (React Native)

Build these once in `clients/mobile/src/ui/`; screens compose them.

- `StatusDot` (`need` | `work` | `idle` | `done` | `err` | `off`, breathing handled inside)
- `HostBar`, `PathPill`
- `SectionHeader` (caption + mono count)
- `RequestCard` (inline permission | review button variants)
- `SessionRow`, `HostRow`, `DeviceRow`, `FileRow`, `ChangeRow`
- `CommandBlock`, `DiffView`, `ToolRow`, `ToolGroup`, `SinceDivider`
- `NowBar`, `Composer`, `Chip`
- `Button` (`primary` accent | `need` | `done` (Merge only) | `secondary` raised | `ghost` | `destructive`), 40pt default, 48pt in sheets
- `Sheet` (a React Native `Modal` that slides up), `Segmented`, `EmptyState`, `Banner`
- Theme: a `tokens.ts` exporting both palettes + type scale; a `useTheme()` hook.
  No inline hex values in screens.

## Global States

Every state names what happened and the next step. No illustrations; a mono
glyph, a title, one line, one action.

| State | Where | Treatment |
|---|---|---|
| No Hosts | Hosts | Connect your Mac (Screen 1) |
| Host offline | Host row, Host shell | Row: `offline · last seen 2h ago`. Opening it: banner "MacBook Pro is offline. Showing nothing until it's back." · **Retry** · last-known data is not shown as live |
| Connecting | Host bar, Hosts row | Breathing accent dot, `connecting…` in the path pill. Under the title, left-aligned with it, a step rail: three parts (3pt high, 4pt gaps, `surface`); a done part fills with `fg` from the left (280ms ease-out), the current one has a `mut` sweep (1.1s loop). Under it, in `mono-sm`, the step in `fg` and `1 of 3` in `mut`: "Reaching your Mac…" (until the LAN dial or the relay, with the Mac joined, is open), "Securing…" (the handshake), "Loading sessions…" or, on Workspaces and a worktree, "Loading workspaces…" (from the connection being open until the first state arrives). A step that goes back empties its part again. Then skeleton rows (still `surface` blocks, no shimmer). No rail while waiting out a retry (the pill counts it down); an error's own state wins |
| Reconnecting | Host bar + Now bar | Pill reads `reconnecting · 3s`. Content stays visible but dimmed to 60%, actions disabled. On `live`, replay catches up silently; the since-you-left divider covers the gap |
| Cloud unavailable | Banner under Host bar | Cloud only mode, with the Host's LAN endpoint known: "Zwiim Cloud is unreachable. Local connections still work." Otherwise (including Automatic after a LAN miss): "Zwiim Cloud is unreachable." (Automatic mode with LAN available: no banner, just the `⌂ local` pill) |
| LAN unavailable (Local only) | Banner | "MacBook Pro isn't on this network. Switch to Automatic to connect through Zwiim Cloud." · **Switch** |
| LAN endpoint not known yet (Local only) | Banner | "This phone doesn't know where MacBook Pro is on the network yet. Switch to Automatic to connect through Zwiim Cloud." · **Switch** |
| Remote limit reached (`relay_quota_exceeded`) | Sheet over the Host shell, then banner | The account's total relay limit. Sheet, once each time it's hit: title "Remote limit reached" · "Phone access over the internet resets on 12 Dec." · "On the same Wi-Fi as MacBook Pro, everything works." · **OK**. Then the banner "Remote limit reached. On the same Wi-Fi as MacBook Pro, everything works." · **Retry**. Never on LAN or the desktop |
| Browser limit reached | Sheet over the session's Browser screen | Opening Agent View or Live App over the relay at the browser limit, or crossing it while watching (the picture freezes): title "Browser limit reached" · "You've used 5 GB of remote browsing this period." · "It resets on 12 Dec." · "Chat, terminal and approvals still work." · "On the same Wi-Fi as MacBook Pro, the browser works as usual." · **OK**. Never on LAN or the desktop |
| Browser usage near the limit | Browser toolbar, one `caption` line in `mut` | From 80% of the browser limit, over the relay: "Free · 4 of 5 GB used · resets 12 Dec". Not a popup. Dates in all three read in the person's own format and time zone |
| Device revoked (`device_refused`) | Full-screen state over Host shell | `err` glyph · "MacBook Pro removed this phone" · "Scan its code to pair again." · **Pair again**, secondary **Back to Hosts**. The Mac is forgotten on the phone (pin and list) |
| Old Mac or Cloud (`host_outdated`, `cloud_outdated`) | Banner under Host bar | "Update Zwiim on MacBook Pro to reach it from this phone away from home." / "MacBook Pro's Zwiim Cloud needs an update." · **Retry**. The LAN still works |
| Host identity mismatch (`handshake_failed`, `host_identity_mismatch`) | Full-screen state | "Couldn't verify MacBook Pro" · "The Mac answering isn't the one you paired with. Pair again if you reinstalled Zwiim." · **Pair again** |
| Session disconnected (`AgentStatus = disconnected`) | Now bar + composer | Now bar: `Agent disconnected`. Composer placeholder "Send to restart the agent". Transcript stays readable |
| Empty workspace | Session drawer → Files | "This folder is empty." |
| No workspaces | Workspaces | "No workspaces yet" · **New workspace** |
| Folder can't be read | Browse Mac | "Zwiim can't open {folder} on {Host}." |
| Folder gone | Browse Mac | "{folder} is gone." · **Up one folder** |
| Long folder | Browse Mac | "Showing the first 1,000 folders." |
| Name taken | Browse Mac → New folder | "There's already something named {name} in ~/Projects." |
| Can't create here | Browse Mac → New folder | "Zwiim can't create folders in {folder} on {Host}." |
| Not a repository | Session drawer → Changes | "Not a Git repository" |
| Not a repository | Workspaces → New worktree | "{name} isn't a Git repository, so it can't have worktrees." |
| No terminals | Session drawer → Terminal | "No terminals in {worktree}" · **New terminal** |
| No changes | Session drawer → Changes | "No uncommitted changes" |
| No active sessions | Sessions | "No sessions yet in {workspace}" · **New session** |
| Agent waiting for user | List card, Now bar `need`, tab badge, sheet | As specified in Screens 4 and 5 |
| Agent working | Breathing dot + Now bar | As specified |
| Agent completed | Row `done` dot; session shows final message, Now bar hidden, a mono footer row `✓ Turn finished · 3m 12s · 14 tool calls` |
| Error (`last_error`) | Inline error row in transcript (`err` left edge) with the message and **Retry** where the op is retryable | |
| `unknown_outcome` | Toast: "Not sure that went through. Refreshed from your Mac." then refresh state | |

## Key Flows

1. **First launch:** Connect your Mac → **Scan pairing code** → confirm → the
   same 4 digits on both screens → **Allow** on the Mac → done → **Open MacBook
   Pro** → connecting → Sessions.
2. **Returning:** launch → last Host's Sessions tab, connecting in the Host bar →
   live. Needs-you cards visible first.
3. **Unblock an agent in two taps:** open app → Review all → **Allow once · next**
   (or a NEEDS YOU row → **Allow once**).
   The card collapses with a short fade; the row moves to WORKING.
4. **Answer a question:** card → **Answer** → Request sheet → pick → **Send answer**.
5. **Steer:** Sessions → row → Session lands at "since you left" → read → type →
   send. Or **Stop** from the Now bar.
6. **Switch Host:** tap Host bar → sheet listing Hosts with status → pick →
   reconnect; the Host bar changes name immediately and shows `connecting…`.

## Desktop

Desktop is `clients/desktop`. It follows the mobile rules above for status
meaning and the two-voices type, and sets its own values below. Where a later
revamp plan has not built something yet, it is marked "(planned)". This section
is the visual source of truth for desktop; the token values live in
`clients/desktop/src/styles.css`.

### Palettes and tokens

Two palettes, **Warm** (default) and **Cool**, each with a light and a dark
mode. Settings › Appearance picks the palette with two preview cards, beside
Light / Dark / System. The palette is `data-palette="warm"` on `<html>`; Cool has
no block of its own. Cool is the Tide palette from before the revamp, unchanged. Warm is
paper-and-ink neutrals with a slightly softer blue. `brand` here is `accent` in
the mobile sections.

| Token | Warm light | Warm dark | Cool light | Cool dark |
|---|---|---|---|---|
| `--background` | #FAF9F6 | #1C1B19 | #FFFFFF | #121416 |
| `--sidebar` | #F2F1EC | #171614 | #F6F8F9 | #17191B |
| `--card` | #F4F3EF | #252421 | #EFF1F4 | #1E2123 |
| `--popover` | #FFFFFF | #2A2926 | #FFFFFF | #232629 |
| `--foreground` | #1F1E1C | #E6E3DD | #101214 | #DFE1E3 |
| `--muted-foreground` | #6E6C66 | #A8A49C | #5F6368 | #A3A6A9 |
| `--faint` | #A19E97 | #77746D | #8C9094 | #75787C |
| `--brand` | #2B6CB0 | #7DB3E8 | #1A68B3 | #6CB4F0 |
| `--done` | #2E7350 | #6CC59A | #1B7A50 | #4CC38A |
| `--destructive` | #B42E34 | #FF6B6B | #C8343A | #FF6467 |
| `--warn` | #B7791F | #E0B062 | #B7791F | #E0B062 |
| `--warn-text` | #925F17 | #E0B062 | #8A5A12 | #E0B062 |
| `--control-off` | #8F8C85 | #8A867E | #868A8E | #8A8D91 |
| `--code` | #F1EFEA | #141311 | #F3F5F6 | #0D0E10 |
| `--muted` (hover) | rgba(31,30,28,.05) | rgba(255,255,255,.045) | rgba(0,0,0,.045) | rgba(255,255,255,.045) |
| `--accent` (active) | rgba(31,30,28,.085) | rgba(255,255,255,.08) | rgba(0,0,0,.07) | rgba(255,255,255,.08) |
| `--border` | rgba(31,30,28,.09) | rgba(255,255,255,.07) | rgba(0,0,0,.08) | rgba(255,255,255,.07) |

Also present in every palette and mode: `--popover-foreground` (the same as
`--foreground`), `--card-foreground`, `--primary`, `--secondary`, `--input`,
`--ring`, `--brand-soft`, `--brand-halo`, `--add-bg`, `--del-bg`, `--selection`,
`--pop-shadow`, `--scrim` and the `--syntax-*` set. `--pop-shadow` and `--scrim`
are shared by every palette rather than set in each. Softer dark (below) lifts
the dark surfaces a step in both palettes. The terminal follows the theme
(spec §7.5): `--terminal` and its `--terminal-*` colours are light in a light
window (#FCFDFE Cool, #FBFAF7 Warm) and dark in a dark one (#0F1113 Cool,
#161615 Warm); its ⋯ menu's **Always dark** keeps it dark. Its text and
colours hold 4.5:1 on its background, and xterm lifts any colour a program
picks to 4.5:1.

**Contrast rules.**

1. Readable text (`--foreground`, `--muted-foreground`, `--brand`, `--done`,
   `--destructive`, `--warn-text`) is at least 4.5:1 on `--background`, `--card`,
   `--sidebar` and `--popover`. A test in `clients/desktop` checks every
   palette and mode.
2. `--faint` is for placeholders and decorative glyphs only. It is not held to
   4.5:1. Never use it for text people must read.
3. `--control-off`, the graphic of an off switch or an unchecked box, is at
   least 3:1 on `--background` and `--card`. Warm light's `--card` is a step
   lighter than its sidebar, and Cool light's `--control-off` is #868A8E, so
   both hold 3:1.
4. `--warn` is for fills and marks. Amber text uses `--warn-text`.
5. Warm `--done` is #2E7350, not the mockup's #3F8F5A (3.8:1 on the Warm page).
   The text rule wins over the mockup.

**Color meaning.**

1. `--brand` means selected or primary. It also carries links, mentions and
   focus.
2. Amber (`--warn`, `--warn-text`) means risk, and only warnings use it.
3. `--done` and `--destructive` carry status, as in the mobile mapping above.
4. **Exception: an agent's full-access mode stays brand blue** in the
   composer chip and its banner. The user chose to keep today's composer as
   it is.
5. The sidebar stays uncolored. Nothing else is chromatic.

**Switching.** A theme or palette switch suppresses transitions for one frame,
so surfaces change together instead of fading one by one. The saved palette is
painted before the app loads.

**Settings › Appearance** (this computer only, applied to the window root):
Palette (Warm / Cool), Reduce motion and the options listed under "Screens
carried over" below. Text size is the existing Zoom setting.

### Spacing

1. A 4px base. Steps: 2, 4, 8, 12, 16, 24, 32, 48. No arbitrary px values.
2. Fixed heights: bar 44, toolbar 36, input and button 32, list row 28, menu
   item and sidebar row 32, chip 24.

### Type

1. Inter and JetBrains Mono, bundled with `@fontsource-variable`; the same
   two-voices rule as mobile (which uses Geist).
2. Scale: 11 / 12 / 13 / 14 / 16 / 18 / 20 / 24, as the tokens `2xs`, `xs`,
   `ui`, `sm` (and `body`), `base`, `lg`, `xl`, `2xl`. No `text-[Npx]`.
3. Roles: body 14/22, UI 13/18, metadata 12, section caps 11/600, dialog
   title 18/600, empty-state title 20/600. Dense controls use unitless
   line-heights.
4. Mono is for code, paths, commands, hashes and branches. Model names use the
   UI face everywhere: the composer chip and the model picker's rows (13/500).
   This supersedes spec §5.2's "and model names in the composer chip and model
   picker" (user decision, P18).

### Radius

Use the role tokens (`styles.css`): `rounded-chip` 4, `rounded-control` 8 (also
rows), `rounded-popover` 10, `rounded-card` 12, `rounded-dialog` 16,
`rounded-composer` 18, `rounded-bubble` 16 (the user bubble) and `rounded-pip` 18
(the browser's picture-in-picture). Siblings share a
radius. No `rounded-[Npx]`.

`rounded-sm` (6px), `rounded-md` (8px), `rounded-lg` (10px) and `rounded-xl`
(14px) are legacy aliases, as are `rounded-xs` (4px) and `rounded-2xl` (16px).
They are not Tailwind's sizes. New code uses the role tokens.

### Depth

Three levels:

1. **Flat**: a border only.
2. **Raised**: popover, menu, composer (`--pop-shadow`).
3. **Overlay**: dialog and drawer, over a scrim (`--scrim`).

### Motion

| Surface | Enter | Exit |
| --- | --- | --- |
| Tooltip | 150ms opacity + .97 | 100ms |
| Frequent menus (model picker, slash, ⌘K, row ⋯, account) | **none** | 120–150ms opacity, scale .99 toward the trigger |
| Occasional popovers | 180ms from the trigger origin, .97 | 130ms |
| Dialog | 250ms .98 → 1 | 150ms → .99 |
| Drawer | 300ms translateX `cubic-bezier(0.2,0,0,1)` | 200ms |
| Disclosure | 200ms | 200ms |
| Color / state | 120–150ms | — |
| Browser picture-in-picture | **none** | 150ms opacity, scale .97 toward the corner |
| First send from a landing (Swap) | the thread's composer fades up 8px over 220ms, 40ms later, `--ease-drawer` | the landing fades in place over 140ms |

The table is built as `animate-tooltip-in` / `-out`, `animate-menu-out`,
`animate-popover-in` / `-out`, `animate-dialog-in` / `-out` and
`animate-drawer-in` / `-out`, `animate-pip-out`, `animate-landing-out` and `animate-dock-in` (`styles.css`, with `--ease-drawer`). A scale starts
from `--origin`, which a popover sets from its trigger side. A surface not built on the shared
`Popover` uses `presence-menu` when it is a frequent menu (no enter, the menu exit) and
`presence-pop` when it is an occasional popover (180ms .97 in, 130ms out, from its own `origin-*`).

1. Every popover goes through `usePresence`, so its exit plays.
2. A press scales to .96. Tailwind's `scale-*` writes the `scale` property, so a
   pressable names `scale` in its transition (`transform` would never animate it).
3. Name the transitioned properties. Never use `transition-all`.
4. Reduced motion means opacity only: the surface animations above, the presence
   utilities and the transcript arrivals keep their length but only fade, and so
   does an opacity cross-fade (`transition-opacity`); the global rule makes every
   other animation and transition instant. It follows the
   system setting, and Settings › Appearance › **Reduce motion** ("Stops
   animations in Zwiim even when the system allows them.") turns it on
   regardless.
5. A docked panel's width snaps while its contents cross-fade over 150ms.
   Drawers slide. The terminal folds to its tab strip over 200ms.
6. A drag-resize follows the pointer with no animation.
7. Transcript arrivals (messages, tool rows, thinking) rise 12px and fade in
   over 320ms. Streaming text has no caret; under it, the working mark with
   "Working" and the elapsed time says it is still arriving.
8. **Swap.** A new chat or a new session in a worktree starts on a landing (the composer in the middle). The first
   send does not move the composer: the landing (heading, starters, composer) fades where it stands for 140ms while
   the session starts; the thread then shows with its composer already docked, fading up 8px over 220ms (40ms delay)
   and taking focus, while the message rises in at the top as any arrival. It waits for both, so a slow start never
   shows a half-faded page, and a refused start brings the landing back with the error. Reduced motion: no wait, no
   fade. A 460ms glide of the composer to its dock was tried and rejected (it read as travel, not arrival).
9. The working mark is a 3×3 dot grid; a three-dot snake walks its edge
   clockwise, 1.2s loop. A running tool row has no spinner: its verb shimmers
   until it finishes. The same mark stands in for a session tab's icon while it
   works, and for a sidebar worktree's (or repository's) icon while any
   session in it works. There is no breathing dot there.

### Shared controls

Shared controls live in `components/ui/`:

1. `popover.tsx` (`Popover`), `menu.tsx` (`Menu` with `MenuItem`).
2. `tooltip.tsx` (`Tooltip`), replacing `title` on icon buttons.
3. `input.tsx`, `textarea.tsx`, `select.tsx`, `switch.tsx` (role=switch) and
   `segmented.tsx` (`SegmentedControl`, a radiogroup with a roving tabindex and
   arrow keys).
4. `SettingsRow` is the existing `SettingRow` in `settings/rows.tsx`.
5. `empty-state.tsx` (`EmptyState`): icon, title, body, actions.
6. `panel-toolbar.tsx` (`PanelToolbar`): 36px.
7. `dialog.tsx` (`Dialog`, `DialogHeader`): one header, with the close button
   always top-right; the title labels the dialog.
8. `kbd.tsx` (`Kbd`): a shortcut in the platform's keys. `MenuItem` uses it.

`Badge` and `Button` sit beside them.

Each control carries the focus ring and an accessible name. Keep row classes
scoped per surface, so one surface's `.row` never styles another's.

### Shell and widths

1. **Frame.** Sidebar 240 (200 to 360). Center tabs on a 44px bar. Conversation
   max width 720, centered. Right panel 360 (300 to 720), with its tabs on the
   same 44px line. The terminal docks at the bottom of the right panel.
2. **Widths.** The center keeps at least 480px. A docked panel that
   would break that becomes an overlay drawer.

   | Window | Sidebar | Right panel |
   | --- | --- | --- |
   | ≥ 1440 | docked | docked |
   | 1100–1439 | docked | docked if the chat keeps ≥ 560, else drawer |
   | 860–1099 | rail, expands as overlay | drawer |
   | < 860 | overlay from ☰ | overlay |

3. **Sidebar** (mockup v24). Its 44px header has the 18px Z mark, "Zwiim" at
   14/600, a 6px `done` dot while the host is live (any other state gets its
   own line under the header), Search (⌘K) and Hide; no hairline under it.
   Then a 28px **Workspaces | Chats** switch (`SegmentedControl`, a radiogroup,
   ← →; remembered on this computer, and absent on a Host without `session.free`).
   Chats carries an amber count of the chats that wait on you, read as "n waiting
   on you". **Workspaces** has no New session button: a session starts in a
   worktree, from the + on its row (on hover, on focus and while it is selected),
   from the tab bar's + or with ⌘N in the worktree shown (from the overlay drawer
   the row's + also closes it). Then the Workspaces caption with +, and the tree: a repository row (medium, a 14px FolderGit2, or
   Folder for a plain folder, its branch in mono 11px) with its worktrees under it, no rail. Every tree
   row (group, repository, worktree, archived, earlier sessions) is the 32px sidebar row, so the rhythm is
   even. A child row spans the tree's width, so its highlight does, and steps in inside: past the
   chevron's 24px, then one icon and gap, so its icon starts where its repository's name does. A worktree
   shows its name in the UI face with a 14px branch icon and nothing after it but a status dot while a
   session is not idle (needs you `brand` with a halo, failed `destructive`, working breathing `mut`); an
   idle worktree shows no dot. Its session count is only in its tooltip and accessible name (a design
   call: names first). Within a level, icons share one column and names another; the working mark takes
   the icon's place, so nothing moves. Fold chevrons are 24px wide. A row's actions (⋯, +, archive, New
   worktree) take no width until the row is hovered or holds keyboard focus (the selected worktree's +
   always shows); while they show, the branch or dot gives way to them. The row's tooltip carries the
   whole name, its branch and its count, and the count is in the row's name for screen readers ("pune 2
   sessions, 1 needs you"; a group's "3 workspaces"). While a repository is dragged, it and its worktrees
   share the selected row's fill (`sidebar-accent`) as one rounded block where they were, and the drag's
   image is one solid card holding the repository and every worktree row: `sidebar` under the selected
   row's fill, `rounded-control`, raised (`--pop-shadow`, with its hairline ring), so they read as moving
   together; there is no group fill on hover or for holding the selection.
   Sessions stay as center tabs.
4. The sidebar's foot sits under a hairline: the Updates card, Automations,
   Settings (⌘,) and the account, which names the host it shows ("Local · this
   Mac"). The collapsed rail keeps Show, New session and Search at its top, and Settings and the account at
   its foot (update dot on its corner), which opens the same menu, rightward.
   **Chats** shows New chat (⌘N) over the chats that have no workspace, grouped
   Pinned, Today and Earlier (Screens carried over › Chats).
5. Center tabs are 28px pills, the one shown filled (`accent`) and medium. The
   right panel's tabs are 13px words 16px apart, the one shown medium over a
   2px underline, the Diff count in a small badge.

### Editor

A worktree has two views: Chat, and **Editor**, for people who read and change the code with the agent
beside them. It is a view of one worktree, remembered per worktree on this computer, never a mode of the app. A
worktree that is archived, or a read-only repository root, has no Editor.

1. **The switch.** An outline button, `Editor`, at the end of the right panel's tabs; with the panel closed, at the
   end of the center's bar. In the Editor the title row ends with `Chat | Editor`. ⌥⌘E goes both ways. A switch or a resize never
   remounts the chat or an open file: text typed in either, attached files, scroll and framed pages stay.
2. **The composer never hides**, at any width. Everything else gives way to it.
3. **Widths.** The code keeps at least 480. The conversation has its room next: as the window narrows the Explorer goes first.

   | Room | Explorer | Conversation |
   | --- | --- | --- |
   | from 1200 | docked, 252 (200 to 420) | beside the code, 372 (320 to 560) |
   | 860 to 1199 | a drawer; docked from 900 while the conversation is hidden | beside the code, 320 or more |
   | under 860 | a drawer | one row at the foot |

   **Title row**, 40px, `sidebar`, over every part: the worktree (it opens the worktrees, as a drawer), `Go to file` (⌘P) in the
   middle, a toggle for each part that has a place (Explorer, Terminal ⌃`, Conversation ⌥⌘B; pressed while it shows), and the
   switch. Panels meet at hairlines. **Status bar**, 24px, under every part: the branch (it opens Git's tab), and at its end how the open
   file stands: the caret's place, indent, language, line endings, whether it is saved. A file has no status line of its own here.
4. **Rail**, 44px, `sidebar`: 20px icons in 36px buttons, no names under them, so the code keeps the width; the name and its
   key are a tooltip beside each (at once on keyboard focus) and its accessible name. Files and changes, then Search (a vertical
   tablist; the shown one pressed again folds the Explorer), then Git and Browser, with Keys and Settings at the foot. The first carries the
   count of files to review, or not marked viewed, said in its name; Browser a dot when an agent opened a page.
5. **Explorer.** One column: Files over the changes (so Files has no `Changed` filter here: its filter box has the row, and drops its key
   before its words), each under a 32px heading that folds it, remembered. The changes are as tall as
   their rows, up to 45% of the column. ⌘⇧E and ⌘⇧R go to each, unfolding it; pressed again in it they fold the Explorer. The second is
   headed `To review` with its count while something is left, else `Changes`; its `⋯` chooses between what is left and `All changes`,
   which has the scope. A row opens the file in its
   changes, and without a review its round button marks it viewed (Space on the row). A file whose lines
   change is no longer viewed, even if as many did (one that cannot be compared, after any change). A deleted file opens on its removed
   lines. Search takes the column's place and lists matching lines by file; one opens the file at that line, marked.
6. **Files' bar**, 36px: back and forward through the files seen (⌘[ ⌘]), then a flat tab per open file, with its type's icon, and the
   browser's and Git's; the one shown has the code's own background under a 2px `brand` rule. A
   dot marks typing not saved. Under the code, the terminals: open, up to 60% of the window's
   height, to the edges, or away with no bar left; their shells go on. With none yet, Terminal brings a bar with New terminal. A page an
   agent opens never takes the code's place.
7. **The conversation** beside the code has its own bar: the session that shows, by its title, and New session. The title opens the
   worktree's sessions, newest first: whole titles (two lines), what each is
   doing or when it last changed, New session, and Delete this session. A count beside it says how many others need the
   person. Never tabs here: a column this narrow cuts them to a word. Without its column the foot of the window is one row, under
   the code and the terminals: the session's title, a labelled button (`Show conversation`; `Show` under 960) whose name and tooltip say
   what the agent asks ("Needs you"), is doing ("Step 3 of 5"), or said last, and the composer, one line tall to start with its
   controls on that line. The button is never a bare icon: it is the way to the session. It puts the conversation in the code's place, down to the
   row; with room for its column, it gives that back instead. Esc, a press in the code,
   or opening a file closes it; Esc never answers a card while the conversation is open. The box has no
   shadow and no banner: full access and plan show as its ring and in the model chip, which leads out of them. Approval cards show over the
   row with the conversation closed.
8. **Keyboard.** F6 and ⇧F6 go round the parts on screen; Esc in the Explorer or an idle composer goes back to the
   code. Skip to code and Skip to composer are the first two stops. F6 starts at the title row; the status bar is not one of its stops. The title row, Rail, Explorer, Code, Conversation, Terminal and the status bar are
   named landmarks or regions, and the open file's name is the page's heading.
9. **Git** is a tab over the code (⌘⇧G, the rail, or the branch in the status bar), with the graph and the commit form. A commit's
   files are reviewed in that tab, and back goes to the commit. Nothing in the Editor leads to the Chat view but the switch.
10. **The code** is Monaco, the editor VS Code is made of, in the app's mono 13px on 21px lines (`text-code`), the person's code theme (or the
    Editor's own) and the app's own colors: `background`, `selection`, `popover` for what it opens. What people know from VS Code works as it does there: folding, the
    enclosing lines kept at the top, closing brackets, suggestions from words, colored bracket pairs, a hairline guide for each step of indent. A file that
    can be written is typed in at once: there is no Edit button, and Revert and Save show only while something is not saved.
    Undo lasts through a switch of view; what an agent writes is one step of it, never mixed with typing. Tab types
    the file's own indent; Esc then Tab, or F6, leaves the code. Every app shortcut works with the caret in the code and wins over Monaco's own,
    but for ⌘/, which comments the line where it is typed in. Find is the app's (⌘F). From 1200 up, and to 10,000 lines, the file is drawn small at the right
    edge, in blocks: its shape, what changed and what is on screen; a press goes there. A screen reader is not told of it.
11. **Changes and Edit** are a changed file's two views, and ⌘E goes between them on the same line. Changes is Monaco's diff of exactly what the review
    decides on. In one column it is the file now, read with a caret, with the lines a change removed (`del`, a −) over those it added (`add`, a +): they are read,
    not walked. Lines more than three from a change are hidden behind one row that says how many; a press shows more. A screen reader hears what each line is
    ("Added line 31, after 1 removed line") before the line. Side by side shows the file before beside the file now, both walked, from 576 of code; it is the Diff tab's own
    choice. A new or deleted file is one tinted text. Typing that is not saved is not in Changes, and a line over it says so.
12. ⌃G, or `:12` in ⌘P, goes to a line, opening its fold. Wrap long lines is a button, remembered; ⌥Z does it where
    nothing is typed, because it is a letter on some keyboards.
    **Format file** (⇧⌥F with the caret in the file, and ⌘K) lays the file out as one step of undo, not saved: by the extension that is on for its language, else JSON by the one built in. What it did, by which version,
    or why not, stands in the status bar for six seconds. A file with changes left to review is not formatted ("Review the 3 changes first"), and
    nothing is formatted by itself: laid out anew, what an agent changed could not be told apart. A JSON file's mistakes are marked as it is typed.
    **Format selection** (⌥⇧⌘F, and ⌘K) does it to the lines selected, where the formatter can; where it can't, ⌘K does not have it.
    Both are in the code's right-click menu too, under the same rules. Monaco's own command palette is not: the app has one.
    **Snippets** of the extensions that are on are among the suggestions, each with what it is beside it.
13. **Selected lines.** A bar (`popover`, 28px buttons) stands by where the selecting ended, once the mouse is up: Edit
    ⌘I, Ask ⌘L, Note ⌘⇧M, Copy reference. Each opens the box under the lines, up to 576 wide and past the line numbers; the
    three are one control in it, and what was typed stays through all of them and through Esc. With nothing selected the
    keys take the caret's line. Ask goes to the session at once. A note waits in the composer as a chip. The lines selected
    are a chip there too, which follows the selection and goes with what is typed; removed or sent, it stays away until
    other lines are selected.
14. **Edit** shows what it did in the file's place, under a strip (`card`, the accent rule on its leading edge):
    "Changed since you asked", and how many other files the turn changed. What it did is kept or undone in the review (17).
    On a Host without one the strip has Undo and Keep: Undo takes back only the agent's lines, what the person saved
    meanwhile stays, and where both changed the same lines nothing is written and the strip says so.
15. **An approval of an edit** shows on the code: the change as it would be, "Nothing is written yet", and the
    request's own answers. The card stays and answers the same request, without repeating the change; over a docked
    composer it is one row. Lines that are not found exactly once in the file show apart, never at a guessed place.
    Unsaved typing, an open box and the browser tab are never taken off the screen for it: Show the change does that.
16. **Follow** goes to each file as the agent changes it and to the lines that changed, at most every 1.5s, whether it used its
    edit tool or a terminal command: what counts is the file on disk. Each file gets a tab, the last eight stay. Its button, in
    the files' bar, shows while the agent works; beside it, followed or not, the file and line that changed last (`settle.ts:61`). A click, a scroll or a key in the code, or opening a file, stops it; a
    message from the composer starts it again, an Edit from the code does not. It moves the code, never the focus.
17. **Review.** What an agent changed waits to be kept or undone, whichever agent or tool wrote it; the Host remembers. A file
    with something left opens on that alone, against the file as last kept. Over each change stands a row (`card`, 34px,
    before the lines and never over them), as wide as the code that shows: `Change 2 of 6`, `+3 −1`, Ask, Undo, Keep. The change the
    caret is at has the `brand` rule on its leading edge, its Keep filled (`done`) and its keys shown (no keys side by side, where the
    row is over both sides). Scrolled off, its row stands at the top of the code until the change has gone too. While its Ask box is open
    the buttons go. One bar under the code: the step to the next change,
    what was decided last with Put it back, Undo file, Keep
    file (filled), the next file, and in `⋯` Keep all, Undo all and All changes. With no file open, the code's place offers the first
    file to review.
    J and K step, Y keeps, N undoes, A asks, only where nothing is typed and never under an approval. What is one way out asks
    first: Undo all, and an undo where the person's own lines are among the agent's. K from a file's first change goes to the
    last of the file before. The commit sheet says what is left in a file, and leaves it unticked: always in the Editor, in the Chat
    view for someone who keeps and undoes.
18. **Why.** Off until **Explain each change** is turned on (Settings, Agents & models, Review), since it costs tokens on every turn that
    changes files; off, a row has neither words nor Ask why. Where the agent said what a change does, that line stands in its row in place of `Change 2 of 6`. A chevron before it (W) opens the
    row to the rest: **Claude Code says**, with Why, Instead of and Look at, each only when there is something in it; and apart from
    that **Zwiim checked**, what Zwiim knows itself (for now, which tests are to review too), never the agent's word. A change stepped to opens by
    itself, one only passed or clicked in does not, since opening moves the lines; closing one by hand stops that until one is opened again.
    One is open at a time, at most 240px, and both sides make the room. Words older than the change's last edit say `Before the last edit:`.
    A change nothing was said of has Ask why, once the agent is done. After an undo the bar offers Tell the agent why, which puts the undone
    lines in the composer. The words decide nothing: Keep and Undo never wait for them. Chat and the phone show neither them nor the
    call that brings them.
19. **Watching it written.** The agent's text shows in the file as it comes, under "Claude Code is writing…", and the change to
    review takes its place once it is on disk. It gives way to typing, an open box and an approval. An agent that sends
    nothing before it writes has no preview: text is never typed out for show.

### Shortcuts

Mac only. One registry (`lib/shortcuts.ts`) feeds the ⌘K palette rows, the ⌘/ sheet, the menu bar
accelerators and tooltip hints, and all of them run a command through its one `runCommand`. Focus wins on a clash: the terminal's
⌘K clears, a browser page keeps ⌘T, ⌘W and ⌘P, and ⌘E edits in the file viewer
and dictates in a text field. Over a focused browser page the page keeps its
own keys (⌘L, ⌘T, ⌘W, ⌘R, ⌘F, ⌘P, ⌘[ and ⌘]) and all typing; every other app
shortcut (⌘B, ⌘⇧E, ⌘⇧R, ⌘1…) reaches the app and never the page.

1. ⌘K palette, ⌘P file, ⌘/ sheet
2. ⌘N new in the view shown (a session in the worktree shown, or a chat), ⌥⌘N a new chat from anywhere,
   ⌘T new tab, ⌘W close tab, ⌘⇧T reopen. ⌥⌘1 / ⌥⌘2 show Workspaces / Chats (each is on only while the other
   view shows)
3. ⌘1–9 go to tab, ⌃Tab / ⌃⇧Tab, ⌘⌥↓ / ↑ worktree
4. ⌘J jump to what needs you
5. ⌘B sidebar, ⌘⌥B right panel
6. ⌘⇧E Files, ⌘⇧R review, ⌘⇧G Git, ⌘⇧B Browser, ⌃` terminal. ⌥⌘E the Editor or chat; in the Editor also ⌘⇧F
   search in files, ⌘[ / ⌘] back and forward, F6 / ⇧F6 next and previous area, ⌃G go to line, ⌘E Changes or Edit, ⌘I edit,
   ⌘L ask about and ⌘⇧M note on the selected lines, and in Changes ⌥Z wrap
7. ⌘⇧A agents, ⌘. model picker, ⇧Tab mode, ⌘⇧L task list
8. Effort moves from ⌘⇧/ to ⌘⇧. (⌘? is the macOS Help search)
9. Esc stops the agent when the composer has focus and no approval card is open
10. ⌘U attach, ⌘E dictate

The whole map is built, with ⌘⇧↵ steer or queue, ⌘, settings, ⌘= ⌘- ⌘0 zoom, ⌘F in Settings and
⌘⌥F find in the preview besides.

**⌘K palette.** One box (640 wide, 64px under the window's top, `max-w-palette`) over actions,
chats, worktrees, files and settings rows; each row shows its shortcut as a `Kbd`. It opens at
once and only its close fades (`Dialog instant`). Filter chips All / Actions / Chats / Files /
Worktrees / Settings sit under the box; Tab and ⇧Tab move between them and ⌫ on an empty box goes
back to All. Empty under All it shows "Suggested in <worktree>" (what needs you ⌘J, changes to
review ⌘⇧R) and Recent chats. ⌘P is the same box on Files (`files.find`, at most 50); ⌘↵ adds the
file to the chat. Agent and model, Switch worktree and Editor theme open in place as a chip in the box; ⌫ and
Esc go back. A chat with no workspace is a Chats row whose second line reads "No workspace"; opening one
shows Chats, and ⌘J reaches those that wait after the worktrees' (before them while a chat is shown). In Chats the
box has no files and no Ask: no match offers only "Start a new session with this task" (a new chat). When nothing matches it offers "Ask <agent> in <worktree>" (↵) and "Start a new
session with this task" (⌘↵). The results are a listbox driven by `aria-activedescendant`, with
the count said politely. While it is open it holds the app's other shortcuts.

**⌘/ sheet.** Every shortcut in the registry, 1040 wide (`max-w-sheet`): a header with the title,
a search field and the close button, then three columns of sections (Anywhere and Sessions and
worktrees; Composer, Diff and Editor; Panels and Terminal). Each row is the label, its focus note in small
muted type ("In the terminal", "In the page: closes its tab") and its keys as `Kbd`. A footer says
that shortcuts follow focus. ⌘/ toggles it and it takes the palette's place.

**Menu bar (macOS).** The app menu (About, Open settings ⌘,, Services, Hide, Quit), the system's
Edit menu (undo, redo, cut, copy, paste, select all: text fields need it), then File, View (ending
with the system's Enter Full Screen), Go,
Agent, Window (the system's minimize and zoom; no Close Window, ⌘W closes a tab) and Help. The
items, labels and accelerators come from the registry (`MENU_BAR`), each is on only while
something on screen runs its command, and a click runs it through `runCommand`. Keys stay the
keyboard's: the web view sees a key first, and the dispatcher marks every registry key it takes as
handled, also one its focus rules hold back, so the menu never runs it in the key's place. A menu
event for a command that just ran from its key is dropped as a last guard. A key with no ⌘, ⌃ or ⌥ (Esc for
Stop the agent) carries no native accelerator: AppKit would hand it to the menu before the page. No in-window menu elsewhere.

### Focus

One ring everywhere: `:focus-visible` draws a 2px outline in `--ring` (`brand`
at 55%), offset 2px. Each palette sets its own `--ring`. Disabled buttons keep
their tooltip.

### Screens carried over

These describe the screens as they are today. Later revamp plans rewrite them;
where one disagrees with the sections above, the sections above win.
- A device asking to pair (revision 67) opens a dialog over whatever is on
  screen, on this Mac's window only (never a remote one): "**Pixel 8** wants
  to connect to this Mac", then "Allow only if your phone shows **4821**." with
  the four digits in mono, letter-spaced (without digits: "Allow only if you
  just scanned this Mac's code."). If another phone presented the same code,
  a red line under it: "⚠ Another phone also scanned this code. Deny unless
  you're sure." **Deny** (secondary) · **Allow** (primary); Escape denies.
  Several waiting show one at a time, oldest first; one that times out on the
  Host (90 s) disappears.
- Desktop's composer carries the same context ring beside send (R8.15). Hover
  shows the window and last turn's tokens; a click pins them until Escape or a
  click elsewhere. Same rule as the phone: only reported figures, a missing one
  reads "not reported".
- While a turn runs or follow-ups wait, a turn rail sits on the composer's top
  edge: `Working · 1m 05s` (or "Paused · Send one to carry on" while a held
  queue waits), then `Plan 2/5 · current step` whose tasks open upward,
  `Queue n` and `Context n%`, which open inline under the rail. A newly queued
  follow-up opens the queue. While the rail shows, its Context replaces the
  ring beside send. A plan that stopped part way keeps its resume bar above.
- Desktop's composer carries one options chip, bottom left: the agent's
  current mode's icon and label (accent in its full-access mode), the agent's
  icon, the model, the effort, the agent's speed in muted text when it
  is not the agent's default (its first, such as "Fast"), an accent `⚡`
  while fast mode is on, and `⌄`. Its name reads "Manual mode, Claude,
  Opus 5.5, High effort" (", Fast speed" after the effort when one is set).
  It opens a panel upward, 500px wide (narrower where its column is): a search
  field ("Search models, agents and settings"), a row of agent tabs (icon and
  name; the browsed one `brand-soft`; an unavailable one dims only its icon, its
  reason on hover) that stays put, the browsed agent's models, and under a rule
  the settings. The list scrolls on its own and fades 24px on whichever edge
  has more; it opens centred on the model in use. Every row in the panel,
  model, setting and the new-chat question alike, is one row (`picker-row`):
  32px, 8px inset, `rounded-control`, 13px, `muted` fill on hover and focus,
  and a right-aligned trailing slot (`picker-trail`) for ✓, a shortcut, a
  value and `›`, or a switch. A model row is the agent's icon, the name
  (13/500), the effort a pick runs at in muted text ("Opus 5.5 High"), then
  `★` (shown on favorites, on hover otherwise) and a `brand` `✓` on the model
  in use; what the model is for, and the context window of the one in use,
  are in its tooltip. Favorites come first. Picking another agent's model
  before a session has run moves it to that agent; once it has run, the panel
  asks in place ("Starts a new chat with ⟨agent⟩. This one stays." with Cancel
  and Start) and this chat stays. Search lists every agent's matching models,
  grouped by agent (others marked "new chat"), and the chat's matching
  settings last. The settings, each a row and only where offered: **Thinking**
  `›`, **Mode** `›`, **Speed** `›`, then the switch rows **Fast** and **Plan
  mode**. A `›` row shows the value in effect and opens a side menu on the
  panel's right, always (never flipped; over whatever is beside the panel, or
  over the panel's own right edge where the window ends; level with the row)
  listing every value with a `brand` `✓` on the current one. Thinking
  lists the levels on offer; ones the model can't use are closed, with the
  reason. Mode lists the agent's own modes under its own names, each with a
  24px icon tile and its description on one line; the full-access modes sit
  last, below a rule, in `brand`. The Mode row's value carries the mode's
  icon, in `plan` while planning and `brand` in full access. Speed is the
  adapter's own speeds for the model (codex-acp's Standard / Fast /
  Ultrafast) with their descriptions; a new chat starts at the first unless
  one is picked. Fast shows only for a model that offers fast mode (it starts
  off, each model remembers it, and the chip carries `⚡`); Plan mode is
  Codex's Plan switch. In the session composer the Thinking and Mode rows
  show `⌘⇧.` and `⇧Tab`, the keys that cycle them. A new session starts in
  the agent's own
  start mode (Claude Code: Manual) unless Settings › Models chose one; picking
  the agent's full-access mode takes one click, with no confirmation, and the
  composer keeps its full-access note with **Ask first again** (the agent's
  first ask-first mode). While the agent plans (its plan mode, or Codex's Plan
  switch) the composer wears `plan` (violet, `--lane-2`): a `plan` ring, the
  mode chip in `plan-soft`, and a note "⟨mode⟩ — the agent writes a plan for
  you to approve before it changes anything." with **Leave plan** (the
  ask-first mode, or the switch off); the full-access note wins when both are
  on. Keys: In the session
  composer `⌘.` opens and closes the panel; in it `↑↓` move down the models
  and on through the setting rows and round, `↵` picks, `→` or `↵` opens a
  side menu and `←` or Escape closes only it, Space flips a switch row, `⌘D`
  stars a model, Tab goes round the panel's controls, and Escape clears the
  search, then takes back a new-chat question, then closes. `⌘⇧.` cycles effort and `⇧Tab` cycles the agent's modes. The New Worktree dialog
  has the chip but none of these three keys. Mid-turn the chip is disabled with
  the reason "Options change between turns", and a shortcut press shows the same
  message as an error line above the composer. The phone lists the agent's
  modes too, but asks first before its full-access mode.
- Desktop folds each turn's work (spec §6.3): everything from the user's
  message to the answer (thinking, tool calls, sub-agents and the messages
  between them) sits under one line, `10 tool calls · 2 messages` or `12 tool
  calls · 3 agents · 3 messages` (zero parts dropped, singular for one;
  `Thinking` when that is all there is), with a chevron. Folded, the line
  adds each kind's icon with its count past one, and the counts in words for
  a screen reader. A reply the agent records as several turns (Claude Code
  writes one per message) folds as one. What follows the turn's last step is
  its answer, shown under the line. The running turn stays open, as does a
  turn whose sub-agent still works in the background; when it finishes it
  folds (and a finished one starts folded) unless Settings › General ›
  **Finished turns start folded** is off. A click toggles one turn, and that
  choice holds for the turn, running or finished; ⌥-click folds or opens
  every turn already finished, and never a running one. A turn's fold, rows
  and sub-agents keep their open state while the session is open, and a turn
  opened live stays as it was once the history has it. While a turn the
  history holds is still running, the live reply's work up to its last step
  folds with it there; its answer streams in the live turn. The fold opens
  and closes over 200ms inside the row the transcript measures.
- Desktop's tool rows (spec §6.3): the kind's icon (a + on hover, a − while
  open, swapped at once, never faded), what the call did in plain words ("Read a.rs", "Run cargo", "Ask
  deepwiki"), then the raw path or command in a grey mono chip (`rounded-chip`,
  cut to fit, whole in a tooltip) only when it says more than the words, an
  edit's `+n −n`, an image's thumbnail. The words are built once
  (`lib/tools.ts` `toolWords`), from the tool's name and input in the history
  and from the agent's title and kind live, so a reopened chat reads as it did
  live. Every row starts closed and opens in place over 200ms: a thought in
  full, a read's first lines with its line count and Open file, a command with
  its output, a search's `file:line` matches, an edit's hunk with Open in Diff,
  an image's picture and size, a page's address and excerpt, a connector's
  Sent and Got back. Thinking rows show a brain and the thought's first line
  in a soft chip.
- Desktop's sub-agents (spec §6.4) are rows in the same list, for the agent's
  own sub-agents and for Zwiim's `delegate_to_agent`: a robot (or the
  delegated agent's logo), `Agent · Sonnet 5.5` (or the agent's name), the
  task in the chip, then `tools · tokens · time` on the right. Two or more side
  by side carry an "N agents in parallel" caption. Running, the name shimmers
  (only where motion is allowed), the working mark and a live clock show, and
  a `Now: …` line under the row says its latest step, folded or not. Open, it
  shows "What it was asked" behind its own toggle, its rows under a guide line
  (its own sub-agents nest the same way) and, once it is over, "Its answer" in
  a box. Failed reads `failed` in `destructive`; stopped reads a muted
  `interrupted`. A background sub-agent keeps its running row after the turn.
- An answered approval leaves a one-line receipt at the end of the live chat
  (spec §6.5): a `done` check or a `destructive` cross, what was decided
  ("Allowed:", "Always allowed:", "Denied:", "Answered:", "Approved the plan"),
  what it was about (the command or the connector's tool in a mono chip) and
  the time. It is never saved: a reload, or the next message's turn, shows
  none.
- The approval card docks above the composer, in its column (spec §6.5),
  scrolling inside itself past 60% of the window. Its answers are numbered:
  1–9 pick one, ↑↓ move between them, Enter picks the focused one (a
  question's Enter answers it), Esc denies (declines a question, backs out
  of abandoning a plan). Keys typed in a box (the composer steering) and keys
  from another panel are never taken.
- An **MCP App** a connector showed is a tile in the chat after the turn it
  came in (ADR 0002): a 40px row with a chevron, `AppWindow` and its name,
  on `card` with a `rounded-card` border, folded until opened. Open, the app
  runs in a sandboxed frame under the row, as tall as it asks within bounds,
  with **Expand** (`Maximize2`, ghost icon) at the row's end. Expanded, the
  same frame fills the window less 24px on a `dialog`-radius box with
  `--pop-shadow` over the `--scrim`, a 40px header with its name and
  **Collapse** (`Minimize2`, focused); Collapse, Esc or folding bring it back,
  a click outside doesn't, and the app never reloads. At most three apps are
  open; opening a fourth folds the one open longest that is out of view, or
  else the one open longest. A link the app asks for
  is a row under it (inside it when expanded): "This app wants to open", the
  address in mono, **Don't open** and **Open link**. A message the app sends
  goes into the composer for the person to send. Outside the desktop app the
  slot says "This app shows in the Zwiim desktop app."; connected to
  a Host on another computer, "This app shows on the Host's computer."
- An **Agent UI** an agent showed (a calculator, planner, form or
  comparison, as A2UI) is a card in the chat after the turn it came in, in
  the order shown beside MCP Apps; one the running turn shows sits under it
  at once. Same 40px row as an app (chevron, `LayoutDashboard`, its title),
  but **open by default**: it is light, Zwiim's own parts with no frame. The
  surface sits under the row with `p-4` and `gap-3` between parts. Its parts
  are the shared controls (Button, Input, Select-like pickers) plus:
  **Slider**, a native range in `accent-brand` under a row with its label
  (medium) and current value (`muted-foreground`, tabular); **Stat**, a
  `text-xs` muted label over an `text-lg` semibold tabular value (`—` when
  it can't be worked out), with a `done`/`destructive` arrow for its trend;
  **Chart**, SVG in the series colors `brand`, `done`, `merged`, `warn`,
  `muted-foreground`, `border` gridlines, `text-2xs` muted axis labels, a
  legend of dots below, each point titled with its value; **Table**, a
  `rounded-control` bordered table, `muted/50` header, numbers right-aligned
  and tabular. Images show as their description this phase. A part that
  can't draw is a dashed "This part couldn't be shown." and the rest
  stays. A link it asks for is the app's row: "This UI wants to open",
  **Don't open**, **Open link**. Off the desktop app or on a remote Host the
  card says "This UI shows in the Zwiim desktop app." (The phone draws it
  itself: Screen 5, Transcript.)
- The composer's connectors control is an icon only: the plug, with the count
  of connectors on here as a `rounded-full` `text-2xs` badge on the icon's
  top-right corner. Its name ("Connectors, 3 on") and its tooltip carry the
  count, so the badge is never the only sign. A chat (a session with no
  workspace) has the plug too; its count is the connectors on for every
  workspace.
- The plug opens the Connectors dialog (spec §7.7, mockup v29; redesigned
  2026-12-05), 900 wide on the shared `Dialog`. On the left, on `sidebar`:
  "Connectors", a search box with + beside it, then "In {root}" and "Other
  workspaces", each heading in sentence case with its count in `faint` (no
  caps captions anywhere in the dialog; in a chat the two sections are "In
  chats", the connectors on for every workspace, and "Not on in chats", each
  row saying why: "Only in zwiim, api", "Not allowed anywhere yet"), each connector a 32px tile with its
  initial and a status dot on the corner, its name and one line ("3 tools",
  or what is wrong in its tone: "Needs Node", "Needs a key"), and at the foot
  where keys are kept.
- **A connector's page.** A header: the 40px tile, the name (`lg`/600) and its
  state as one plain sentence with the status dot ("Ready for agents in
  zwiim.", "Waiting for Node.", "Linear refused its key.", "Turned off.
  Agents get none of its tools."), then Check again, ⋯ (Activity, Turn off /
  Turn on, Check again, Disconnect…) and close. Under it, only when something
  stops the connector, one strip with the one thing to do, the most pressing
  only: install failed (Try again), installing, its Node or uv (Install Node
  for Zwiim, the download's progress, Resume, Try again), sign in (the
  browser flow in place), a refused key (the key field and Save), a failed
  connection (Check again), turned off (Turn on). The strip is `brand-soft`
  with a `brand` ring for what needs you and `destructive` 5% for a failure;
  its button is the only primary one on the page. Then the tabs **Reach**,
  Tools (with its count) and Activity, underlined like the panel's.
- **Reach** is the connector's memorable element: everything it can touch on
  one rail. Each lane is a 32px round icon on a 1px `border` rail joining the
  lanes (Folder, Globe, KeyRound, Bot), its name (`sm`/600) and a short
  summary in `muted`, then its items as rows split by hairlines, each with at
  most one action. **Folders** (local): name, path in mono, Read only / Read &
  write, Change; one not chosen yet is open to choose (path, Choose…, a
  Read only / Read & write `SegmentedControl` when the server may write) with
  Approve, which is primary only when nothing else stops the connector.
  **Sites**: a local connector's allowed sites with Remove, then "2 sites
  tried and were blocked" with Review, which unfolds each with Allow; a
  remote connector's addresses ("Gets the key" on the one that does) and its
  MCP server ("Only these, for its server"). Then, for any connector whose
  apps declared sites, **App sites**: "Its apps load from these, as its
  server declares", one host a row, read only, nothing to allow. **Keys**: names only, never values, `••••••••` and **Replace
  key** per key (a local connector's keys are its environment variables,
  each replaced by name); a browser sign-in says where it signed in.
  **Agents**: Allowed in (Nowhere / {root} / All workspaces) and Turned on
  (`Switch`). Under "Allowed in", one `muted` line: "Chats use the connectors
  that are on for every workspace." (shown in a workspace only on a Host with
  chats). In a chat there is no {root}: Nowhere / All workspaces and chats,
  and a connector added or imported there is allowed for every workspace. Under the rail, for a local connector, "Runs ‹package› from npm
  in Zwiim's sandbox on the Host's computer", and the note on open chats.
  **Tools** opens with "8 of 11 tools on" (`sm`/600), the meter and "About
  3,680 of 4,000" at the end, and one line on why tools take room in an
  agent's context; what is on is added up from the same list the groups
  show. Then one 32px row that stays at the top while the list scrolls: the
  search (224 wide) and, at the end, "Up to" with a compact menu (2,000,
  4,000, 8,000, 16,000, a custom amount when one is set, Custom…; one below
  what is on is listed with why and can't be picked). Custom… puts the
  field, Set and Cancel in the menu's place, with the range under them.
  Read / Write / Destructive start open, each a heading with "6 of 7 on,
  about 3,220" beside its name, the way a Reach lane has its summary, and
  Allow all read at the end of Read. Rows split by hairlines: a chevron, the
  name (cut last), its tags, the description, `~estimate` and Off / Ask /
  Allow. Heavy (`warn`) is read out and shown on hover as more than 2,000
  on its own, and an opened heavy tool says so in words. A tool that
  doesn't fit asks under its row with "Raise to …". Activity lists the last
  50 calls. Disconnect… asks
  in a strip under the header, focus on Cancel. With none, the right side is
  the empty state "Give your agents more reach" with **Add connector** and
  Import from your agents.
- **Add connector is one search.** "Add a connector", then one 44px search
  box (`rounded-card`, autofocused) over everything that can be added,
  grouped by source: **In your agents** first (the servers in the agents'
  settings on the Host's computer, each with where it is and which agents
  have it; one Zwiim can't import is dimmed with why; **Import all** at the
  group's end when there are two or more), **Popular** (the Host's catalog;
  "Added" at the end of one already added; "On this computer" tag on one
  that runs locally), then **MCP Registry** as the person types ("Anyone can
  publish here"; a search after a pause; Show more pages). ↑ and ↓ walk from
  the box through the results. The ways out are a quiet line at the end, not
  footer buttons: "Not listed? Paste its address or enter a package name."
  (the second only on a Host that runs packages), carrying what was typed
  when it is an address or a package name. With nothing matching: "Nothing
  matches “…”." and the same line. A Host with none of catalog, Registry or
  import opens the address setup directly.
- **Setup is one sheet for every entry point** (a popular service, a Registry
  server, a package, an address, one server from the agents): ← back to the
  search, the 40px tile, the name, one line on it and its package or
  address in mono; a line on where it comes from when that matters (the
  Registry is unchecked; a local server runs in the sandbox); then its steps;
  at the foot "Agents in {root} can use it once it's added" and one primary
  button that keeps the name of what it does ("Add Filesystem", "Import
  filesystem"). Steps are numbered only when there are two or more (a real
  sequence): a 24px circle with the number, a `done` check when finished.
  Steps Zwiim settles (Get Node, Check the version) are always one line with
  their own action and never hold the person up ("Can wait until after
  adding"). Of the steps that ask something, only the first not yet done is
  open, on `card` with a `border` ring and **Continue**; a done one folds to
  its summary with **Change**; later ones show their title only. The last
  has no Continue: the sheet's button finishes it, and that button works as
  soon as everything is filled. A single step shows as plain fields. Label,
  name, arguments and settings sit under **More options** (open, with "give
  this one its own label", for a service already added).
- **Import all** opens "Import from your agents": the agents' servers that
  can be imported, all ticked (Select none / Select all), each ticked local
  one with its steps inline and "Also remove it from ‹agents›' settings" (off
  by default, "Without this, it shows up twice in ‹agents›."), then Already
  added and Not yet possible with the reasons. **Import N** adds them and each
  row then says how it went; **Done** returns to the list. A remote device
  says "Import on the Host's computer" and asks nothing. A Host without the
  capability hides the group and the buttons.
- An image a tool row read shows as its thumbnail; opened, the picture opens
  the preview panel. A workspace image linked in the agent's text shows
  nothing. An image with no row (a message's own image part, a result's extra
  images) gets the compact chip (image icon and name).
- Desktop shows what the Host downloads (an agent's adapter, the browser
  engine, a Host update, which brings `gh`) the same way everywhere: one row
  per download right above the composer, its width, `card` with a `border`
  and a 12px radius, 40px tall: Download icon in `mut`, **Downloading
  Claude Code…** in `ui` medium (truncated), then the progress in `mut`
  tabular figures, `23 MB / 89 MB`, or `23 MB` when the total is unknown (an
  install of many files). Bytes count as the Mac does (1 MB = 1,000,000).
  Rows fade in and leave when the download ends; there is no bar and no
  cancel. Every later download (a new agent, `gh`) joins this row, not a
  screen of its own.
- Desktop's **Browser** view (Globe) is the fourth view beside Files, Diff
  and Git (spec §7.4.1, mockup v24). Its chrome is two 40px rows. The tab
  row: the chat's agent tabs, a 16px divider, then the person's own; each
  28px tab (`rounded-control`, `accent` when selected) has a 16px mark (the
  site's letter on `foreground` 80%, a 12px badge for whose it is: a bot for
  the agent's, a person for yours; a `brand` spinner round it while it
  loads), the title in `xs`, a 6px `warn` dot when its page asks something,
  and a close X shown on hover and on the selected tab; then + (New tab, ⌘T)
  and, at the end, ⤢ to widen. The address row: Back, Forward and Reload
  (Stop while loading) as ghost icon buttons, the address (28px, `accent`,
  `rounded-control`) with the shield at its start (sign-ins and site access,
  one popover: saved sign-ins with a switch each, "Agent may open" Any site /
  Only listed with the list, and Browser settings), the site in weight and
  the rest `faint` at rest, the whole URL to edit when focused, and a
  "iPhone · 393" chip while previewed; then Pick (`brand-soft` while
  picking) and ⋯: Find in page (⌘F), Zoom − 100% + (the page laid out
  narrower and drawn denser, per tab, for the window's life), Reload when
  files change (a switch), Preview as Desktop / iPhone / Android / iPad,
  Record as playbook (your own tab), Save as PDF (⌘P), Downloads… and Open
  in my browser. Downloads… is a dialog titled "This chat's downloads" (or
  "Downloads" for your own tab): one row per file, newest first, its name
  in mono `xs` (truncated) over its size and time in `mut` `2xs` tabular
  figures, then ghost `xs` buttons: Open (never for a program: an app,
  installer or script), Show in Finder and Copy path with the Host on this
  computer, only Copy name with one elsewhere; empty, "Nothing downloaded
  yet." in `mut`. The page fills the
  rest, drawn as large as fits and centred. Notices sit in the middle in
  `mut` `ui`: no tabs (Globe, "No tabs open.", `secondary` **New tab**),
  starting ("Starting the browser… The first start downloads it, which can
  take a minute."), could not start (`destructive` line, the Host's message,
  **Try again**), crashed and asleep (**Reload**, **Load it again**). The
  page takes the one focus ring when focused. Hidden or collapsed, the view
  streams nothing. Under a chat's own tab, once its agent has a step, the
  steps strip runs along the bottom (spec §7.4): a header with ▶ / ❚❚ (a
  24px round `primary` button), "5 steps" and a `brand` "Live" dot, or "Step
  3 of 5" and "Back to live", then one card per step, oldest on the left: a
  98×60 picture (`rounded-chip`, a `border` ring) and a two-line `2xs`
  caption, the newest spinning while the agent works. The selected card is
  `brand-soft` with a `brand` ring and stays in view; the row scrolls
  sideways with no scrollbar and is one tab stop, the arrows moving the
  selection. ▶ replays the steps over the page at 1.1s a step, a 2px
  `brand` progress line along the strip's top; a card shows its moment with
  a "Replay · 0:09" badge (time since the first step). A replay covers the
  page and the page takes no input under it; acting on the page (a browser
  shortcut, the address bar, history) or leaving the chat's tab returns to
  live first.
- Desktop's Browser opens itself when the chat's agent opens a **new** tab
  while it works (spec §7.4; never on a navigation): a closed docked panel
  opens on the Browser at that tab, an open one switches to it. A person busy
  in the panel (focus in a file editor, focus in a field or terminal of the
  panel, or a press or key in the panel in the last 4s, `BUSY_MS`) keeps
  their tab; the Browser tab gets a 6px `brand` dot
  (ringed in `sidebar`) until it is shown. A drawer never opens by itself.
  Settings › Browser › "When an agent opens a page": Show it / Show it small /
  Don't, on this computer.
- Desktop's browser **picture-in-picture** (spec §7.4.5, mockup v37): when
  the chat's agent opens a tab or works in one of its tabs while the Browser
  tab is not on screen (and the setting is not Don't), the agent's tab shows in a phone-shaped card fixed 16px from the window's
  bottom-right corner: 216×374, `rounded-pip`, `popover` with a `border` ring
  and `--pop-shadow`, under popovers (z-20). It zooms to where the agent
  acts (the Host's `browser.agent.action` point; 432 page px across the
  card), gliding there over 300ms (`ease-drawer`, none under reduced motion);
  a page just loaded fits the card's width from its top. On it: the agent
  badge top-left (its icon and name on `foreground` 70%), a `brand` ring
  where the agent acts, and a 28×20 page map bottom-right with the part in
  view outlined in `brand`; no caption. Hover or focus shows ↗ Open in
  Browser, – Shrink and × Hide for this tab (28px buttons on `foreground`
  70%); × leaves "Hidden for this tab. The Browser tab still shows it." in
  the corner for 2.2s. Shrunk it is a 32px pill: the agent's icon, "**Claude Code** is
  browsing github.com". A page waiting on the person rings it in `brand`
  (2px) with a `brand-soft` bar, "Needs you: sign in to github.com" and
  **Open**. It hides while the Browser tab is on screen and returns on
  leaving it while the agent works; it follows the agent to its other tabs.
  When the agent closes the tab or the turn ends, the last frame stays 5s
  with a "Done" chip. It opens at once and fades toward the corner over
  150ms, streaming nothing while it fades. It belongs to its chat: another
  chat on screen never shows it. It only watches: no input reaches the page from it, and it streams
  only while it shows as a card, at the size the Browser tab last showed
  pages, so the page never reflows.
- Desktop's **Git** tab (spec §7.3) is a commit graph, 28px rows drawn a
  window at a time: each row's band of lanes (`--lane-1` brand, `--lane-2`
  violet, `--lane-3` teal, `--lane-4` muted, in turn; merges a ringed dot),
  ref pills (the checked-out and local branches tinted with their lane,
  remote branches and tags outlined, each with its icon and a spoken kind, so
  color is never the only cue), the subject, a `brand` ↑ when not pushed, the
  author when widened, the short hash in mono and the age (`5h`). The toolbar
  has the branch, `↑n`, Refresh and widen; under it "History" and All
  branches / the branch. Uncommitted changes are a dashed row on top that
  opens the commit sheet, a commit's row its detail sheet (message, author,
  age, parents as links, refs, files changed; a file opens in the Diff tab's
  review with "A commit from the Git tab" as its scope, Copy hash); sheets slide up from the bottom over the list
  (300ms in, 200ms out) and Esc returns focus to the list. The list is one tab
  stop: arrows, Page Up/Down, Home, End and Enter. A Host without
  `git.log_graph` gets the rows without lanes, pills or the scope control.
- Desktop's **Merge card** (spec §7.6) replaces the PR banner: a `card` with
  a 12px radius above the panel tabs, 8px in from the panel's edges. Header:
  the PR icon, `#101` in `faint` and the title (opens the PR), and a chevron
  that folds the checks open (each opens its run). Under it, the state's
  line, a segmented checks bar (`done` passed, `brand` running, `destructive`
  failed) with `3/5`, and one main button: **Auto-merge** while checks run
  (GitHub merges it later, Mac asleep or not), the method's own words
  (`done`, "Squash and merge", the other methods in the menu beside it) once
  GitHub would merge, **Merge anyway** (`destructive` outline) after a failed
  check GitHub doesn't require, or past a required check or review where the
  Host's `can_bypass` says GitHub lets this user (`gh pr merge --admin`). It
  asks first in a dialog with focus on Cancel. Zwiim never blocks a merge
  GitHub would allow, and never offers one it would refuse: there, a disabled
  Merge carries GitHub's reason. **Cancel** while auto-merge is on. Conflicts turn the card amber (`warn` 7% fill, 35% ring):
  the files fold open from the line, **Resolve with agent** (merge the base
  in; the menu beside it rebases instead), then "Resolving conflicts…" with
  **Stop**. Merged turns it `merged` violet: "Merged into main · 5 min ago",
  **Archive** and **Continue on new branch** (`merged` fill), with the inline
  "2 uncommitted changes will be lost." confirm (Cancel focused). GitHub CLI
  signed out reads as the sign-in state with **Sign in to GitHub**. While the
  panel is closed, a pill at the end of the center tab bar keeps the state in
  view, "#101 · Ready" (or `3/5`, Failed, Auto, Conflicts, Fixing, Merged),
  and opens the panel. `--merged` is the lanes' violet.
- Desktop's sidebar (UI refresh, design-shotgun A) stays uncolored. A
  **Workspaces** header folds the whole list and carries `+` to add a folder; a
  chevron on a repository folds its worktrees, and a folded repository still
  shows its worktrees' working dot and selection. Hovering a worktree row shows
  an Archive icon ("Archive worktree"), which opens its confirm with the
  branch's fate. Archived worktrees fold under one `N archived` row, opened
  automatically when one is selected; Desktop says "archived" for what the
  wire calls removed. Worktree rows
  are one line (branch in mono, base in the tooltip); the repository name keeps
  its room and the branch beside it truncates first. Working is a pulsing
  neutral dot, not a color. Folds are remembered on the device.
  Hovering a repository (or plain folder) row shows `⋯` ("{name} actions"),
  a menu: **New worktree** (one click, from the current branch), **New
  worktree from…** (the base picker), **Configuration** (Settings → Repository
  for that repository, kept from tab to tab), a separator, then **Remove** in
  `destructive`. Remove confirms in the row: "Remove zwiim and archive its 2
  worktrees? Files in `~/Projects/zwiim` are not changed. Add the folder again
  to bring it back." · **Cancel** (focused) · **Remove**; the Host's refusals
  read as for Archive (**Discard and remove**). Adding the folder again brings
  back the same workspace with its sessions.
- Desktop's sidebar groups repositories and plain folders, one level deep, in
  one mixed order with ungrouped rows. The layout lives on the Host, so every
  device shows the same organization; folds stay on the device. The header's `+`
  menu is titled "Add" and offers **New group**: a draft row at the end of the
  list, scrolled into view. Enter commits, Esc or an empty name cancels.
  A group row is a chevron, a muted semibold name that truncates with a tooltip,
  and a trailing member count. No icon, `Folder` already means plain folder. The
  whole row folds; folded, it rolls up working and selection the way a folded
  repository does. Hover `⋯`: **Rename**, **Move up**, **Move down**,
  **Delete group**. Members indent at most 12px with no second rule, so worktree
  rows survive the 200px minimum width. An empty group, unfolded, says "Drag
  here, or use Move to group"; it outlives its last repository. Deleting an empty
  group is immediate. Otherwise it confirms in the row: "Delete backend? Its 2
  repositories move to the top level, in place. Nothing on disk changes." ·
  **Cancel** (focused) · **Delete**.
  Dragging uses a hover grip and `cursor-grab`; the drag image is the row alone,
  never an expanded subtree, and Esc cancels. Repositories and plain folders
  drag into, out of and between groups and reorder; groups reorder at top level;
  worktrees reorder inside their repository; sessions do not drag. The top 25%
  of a row inserts above, the bottom 25% below, the middle 50% of a group row
  means into, and a zone under the list means the end of the top level. An
  insertion line indented to its level, or a neutral fill with a 1px `ring`
  outline on a group for "into". Never a `brand` fill, which means selection or
  needs you. An invalid target shows nothing. Reorders settle at once, with no
  animation. Any drop, add or selection inside a folded group unfolds it.
  A move shows at once and reverts on error; errors read in the note row with
  `role="alert"`. A target that went away reads "backend was deleted on another
  device. api stayed put." A move reads "Moved api to backend" · **Undo** in the
  note row (`role="status"`); Undo moves it back on the latest layout, so it
  never erases later work. Rows drag only while online and not mid-write; going
  offline cancels a drag and writes never queue.
  Everything has a menu path. The repository `⋯` adds **Move to group** (the
  groups, **No group**, **New group...**), **Move up**, **Move down**, and
  worktree rows gain a `⋯` with **Move up** and **Move down**. Moves stay within
  their container, a move past a group hops it whole, items disable at the ends,
  and focus returns to the moved row.
- Desktop's Files tree marks files and folders by type with Material Icon Theme
  icons (the pack's own SVGs and name tables, light variants in light theme;
  `third_party/material-icon-theme`), uses its open-folder icon when expanded, and opens a folder whose only entry is a
  folder (not a link) straight through, on one row: `dist / 0.1.0-rc.3`.
- Desktop's chat links: a bare web address reads without its scheme
  (`github.com/…`), in `brand` with no underline until hover and an
  arrow-up-right; the full address is the tooltip.
  A link to a file in the session's workspace (relative, or an absolute path
  inside the workspace's folder) reads the same, without the arrow, and opens
  the file as a tab beside the conversation; the tooltip is its workspace path.
  Files outside the workspace, or in a removed worktree, stay muted and inert.
- Desktop's connection line follows the host-dot rule: connected is a `done`
  dot and a muted label, no pill; connecting / reconnecting a breathing neutral
  dot and the content dims; only a failure (not authorized, error) is a red badge.
- Desktop's terminal dock (spec §7.5, mockup v12) sits at the foot of the right
  panel. With no terminal it is a 36px bar on the panel surface: "Terminal"
  and a **New terminal** button. Folded, the bar lists each terminal: a 6px
  dot (`done` running, `destructive` exited with a code other than 0, `faint`
  ended), its name and, for a failure, `exit N` in `destructive`. Open, the
  bar holds the tabs (an 8px dot, the name, `exit N`, × that stops a running
  one after an inline "Stop zsh?" or closes an ended one; double-click
  renames), +, Run / Stop as icons and ⋯ (Clear, Copy all output, Rename…,
  Run setup again, Preview URLs…, Open as a tab, Stop this terminal). The
  body is a `card`-radius box inset 8px; offline it starts with "Offline ·
  terminals keep running on the Host", and an ended terminal ends with a bar:
  `Exit N` (on `destructive` at 5%) or Done, with Run again for a script.
  Open as a tab moves the terminals to a center tab ("Terminal", after the
  files); the dock then says so with **Bring it back here**. Inside, the Run
  terminal starts with a "Dev server localhost:5173" strip (the Host's
  `workspace.previews`, a `done` dot, the address in mono `done`, **Open in
  browser**). ⌘-click opens an `http(s)` address in the Zwiim browser and a
  `path:line` inside the worktree in the file viewer, with a hint over the
  link; nothing else is a link. ⌘F opens a find bar over the top-right corner
  (count, previous, next, Esc), ⌘K clears. A selection offers Copy and
  **Add to chat** (`brand`) where the pointer let go, and a failed terminal's
  bar offers **Ask agent to fix**: both hand the chat on screen, else the
  worktree's newest, a chip whose text (at most the last 80 lines, 8 KB)
  shows on hover before it is sent. The ⋯ menu adds Find, Always dark and
  Text size (− 12 +, the Appearance setting). A workspace whose
  folder is gone says so in Files ("This folder is no longer on the host") with
  the way back, instead of the host's red "Directory not found".
- Desktop's slash menu (composer, `/name` opening the message) is named in the
  placeholder ("Describe the task. Ask for a task list to track progress, or
  type / for commands", "Send a message, or type / for commands") while it has anything to offer. It splits on the
  agent's own list. What it lists (skills, plugins, prompts) goes into the
  message, as before. A listed command whose screen is the CLI's (`/mcp`,
  `/model`, `/config`, `/status`) runs in the CLI from its own row, marked with
  a terminal icon and "Embedded terminal". A `/name` no listed command starts
  with gets one more row after the matches: a terminal icon, "Run `/name` in
  the embedded terminal" and the agent's name, muted. Both open a card over the
  composer (`card`, `2xl` radius, `terminal` body, `h-72`) with the agent's
  CLI already running the command and focus inside it; the header says
  "Complete `/name` below, then click Done", or "`/name` has finished" once the
  CLI exits. **Done** ends the CLI and closes the card. A new command replaces
  the card and ends the previous CLI; the terminal never shows in the dock.
  Claude Code takes the command as its first prompt; Codex gets it pasted once
  it takes pastes (bracketed paste on) and its output settles, and Enter only
  when the command shows on screen, so a trust, update or sign-in prompt is
  never answered for the user. Offered only
  for agents the Host manages (Claude Code, Codex); the CLI uses its own
  sign-in.
- Desktop's composers (session and new worktree) attach a paste of more than
  5,000 characters as a text file instead of filling the box: a pending chip
  "Pasted text.txt" with its size, uploaded on send like any file. Settings →
  General → **Attach long pastes as a file** (on by default, offered when the
  host takes attachments) turns it off. A paste with files attaches the files.
- Desktop Settings → Appearance (this computer only, applied to the window root):
  1. **Palette** (Warm / Cool, Warm by default): two preview cards. See
     "Palettes and tokens".
  2. **Reduce motion** (off): stops animation even when the system allows
     motion. Every duration becomes instant, and the surface animations
     (tooltip, menu, popover, dialog, drawer) change opacity only, with no
     scale or slide. See "Motion".
  3. **Softer dark theme** (off): with dark on, Cool surfaces lift (`background`
     #1c1f22, `card` #25282b, `sidebar` #212427) and text dims (`foreground`
     #c3c7ca, `muted-foreground` #979b9f), about 9.7:1 instead of 12.6:1. Warm
     lifts the same way (`background` #232220, `card` #2c2b28).
  4. **Color vision** (Default / Red-green / Blue-yellow) remaps only `done`,
     `destructive` and the diff add/del tints. Red-green: done teal (#0b6e5a light,
     #5ccfb0 dark), failed orange (#9e5400 / #f39c3d), chosen by simulating
     protan/deutan vision (42–59 apart vs 10–26 for green/red). The orange is the
     one sanctioned exception to "amber means risk only": in this mode it means
     failed, and needs-you stays the accent. Blue-yellow: done lime (#5f6c00 / #b8e05a) so it
     leaves the blue accent; red stays.
  5. **Code ligatures** (on): off sets `calt`/`liga` 0 on code, kbd, pre and
     `.font-mono`. The terminal (xterm) never draws ligatures.
  6. **Markdown files** (Default / Book): Book sets a markdown file's preview as a
     page (40rem measure, serif, 1.0625rem/1.75, hyphenated). Chat is unchanged.
  7. **Code theme** (Zwiim / GitHub / One / Catppuccin / Vitesse / Solarized /
     Rosé Pine): syntax colors for transcript code blocks, the file viewer and
     diffs. Each theme has a light and a dark variant and follows the window's
     theme. The background stays `code`, and diff tints stay `add-bg`/`del-bg`.
     Zwiim (default) is built from the palette: keywords `accent`, strings teal
     (#8FCFC4 / #11766A), constants violet (#C4A7F0 / #6E46C2), comments `faint`
     (light #767A7E for 4.5:1 on `code`), punctuation `mut`, names `prose-strong`.
     No amber or green in Zwiim's theme, so color still reads as status outside code.
     Code past 5,000 lines or 200k characters draws plain.
  8. **Editor theme** (Same as Code theme, 43 dark, 21 light): a theme for the Editor's code alone, one for a light window
     and one for a dark one. All that stands in the code (`[data-code]`: Monaco, the rows over changes, the box under
     selected lines) takes it whole: page, selection, cursor, line numbers and brackets are the theme's; `card`, `popover`,
     `border` and the rest are steps from its page to its text. Bars, tabs and panels stay the app's. Done, failed and the
     accent keep their hue and move toward white or black until they are 4.5:1 on that theme; so does all other text of
     ours, and line numbers to 3:1. The theme's own colors for code are never changed. In ⌘K, Editor theme opens as a step
     that stands at the window's trailing edge (352 wide, no scrim) and shows each theme in the code as it is highlighted.
     Each theme is listed by name, with a license the app may carry: `aurora-x` is GPL and stays out.
- **Chats** (free sessions, revision 69; desktop). A chat is a session with no workspace, so it has no Files,
  Diff, Git or terminal.
  1. **List.** With Chats chosen in the sidebar's switch: New chat (⌘N), then Pinned, Today and Earlier (Pinned in
     the order pinned, the others newest first). A row is 32px: a main button (the agent's tile, the title, then
     the time as "now", "5m", "2h", the weekday or "Dec 19", or a mark while the chat needs you) and, beside it, a
     ⋯ button; one control never sits inside another. The ⋯ shows on hover, on focus and on the chat shown.
     The menu (also a right-click and ⇧F10) is Pin or Unpin and Delete…; there is no Rename, the Host has no
     operation for it. A pin is a preference of this computer, per Host, never the Host's. Delete asks under the
     row, as a session tab's ×.
  2. **Status** is a shape, a colour and a word, never colour alone (`StatusMark`): working is the snake, a chat
     that waits on you an amber diamond read as "Waiting on you", a failed turn a red dot. Readable metadata uses
     `muted-foreground`, never `faint`.
  3. **Middle.** The open chats are 28px tabs (the agent's tile, or a mark while it works, waits or failed) with a
     × that closes the tab and deletes nothing, a + for a new chat, and a Browser button at the bar's end that
     docks the Browser beside the chat as in a worktree, its tab strip on the top line with no header of its own
     (a drawer, with a "Browser" header and ×, where the panel cannot dock); the bar's button closes it. Docked, its Expand widens it
     beside a 400px chat column and folds the sidebar, as in a worktree; closing the Browser shrinks it back. ⌘N makes a new chat (⌘T New tab is off in
     Chats, so File lists one new-chat item besides ⌥⌘N), ⌘W closes a tab, ⌘1–9 (⌘9 the last) and ⌃Tab walk them,
     ⌘⇧B opens the Browser. The worktree that was shown stays mounted, hidden, so
     typing not yet saved survives, and its commands (Stop, task list, ⌥⌘↑↓, tabs) are off. A chat announces
     politely when it starts working, replies or waits: "<title>: working".
  4. **Landing.** A new chat, and a new session in a worktree, start with the composer in the middle: a 24/600
     heading ("What do you want to work on?", or "New session in <worktree>" with its name in mono), a line under
     it, the composer three lines tall, and four starters under it (Chats: Explain an error, Compare two options,
     Write a shell command, Summarize a page; a worktree: Review my changes, Fix failing tests, Explain this
     code, Write the commit). A starter replaces what the composer holds and focuses it. The first send is the
     Swap (Motion).
  5. **Where it runs** is a chat composer's first control: a 28px chip, dashed while it says "No workspace", that
     opens a menu of No workspace and the six worktrees worked in last. A new chat never starts where the last
     one did. Picking a worktree before the first send makes a regular session there, and the window then shows
     Workspaces. A worktree's landing names its worktree and has no menu. A chat landing takes attachments:
     the first goes up as a draft the Host keeps for the chat, later ones join it, and the first send starts the
     chat in it. A worktree landing's files go to the worktree.
  6. **Move to a worktree.** A chat moves once, into an existing worktree, by `session.fork` (target `worktree`)
     from its last exchange; a new session there carries it on with a summary, and the chat stays. It is
     reachable everywhere: the bar's "Move to worktree…" (outline button, after the tabs), the row's ⋯ menu
     (first item, also on a right-click and ⇧F10), ⌘K "Move chat to worktree…" (for the chat shown), and dragging
     a row onto the Workspaces option, which reads "Drop to move" (dashed, brand) while a chat is dragged. When
     the chat cannot move (the agent works, nothing to move yet, already moved, offline) the entry stays, is
     `aria-disabled`, and says why: a tooltip and a screen-reader line on the button, "unavailable" and the
     reason in the menu item and the palette row. The dialog (modal, 448 wide) starts on its search, a combobox
     over a listbox (`aria-activedescendant`): ↑ ↓ pick, Enter moves, Tab stays inside, Esc closes and returns
     focus to what opened it. It lists each repository's worktrees (mono, with a check on the pick), a "New
     worktree in <repository>…" row that makes one and picks it, and "Continue with" the agents the Host
     offers (a `SegmentedControl`, shown when there is a choice; the new session gets the pick before its first message, and says above its composer that it kept the chat's agent if the Host refused). A refusal
     reads under the list and the dialog stays. After the move the window shows Workspaces with the new
     session open and its composer focused. Scratch files stay behind in the chat's folder; the dialog does not
     warn of them (no cheap count).
  7. **Once moved.** The chat stays, idle: its row is dimmed with an arrow (and reads "moved to <repository ·
     worktree>"), a banner above it says "Moved to <repository · worktree>" with Open, and the new session's
     "Forked from <chat>" link opens the chat in Chats. The move is announced politely, once: "<title>: moved to …".
  8. **Before a Host has it.** Without `session.free` there is no switch and nothing here.
- Desktop Settings → General, for the transcript (this computer only):
  1. **Show every tool call** (off): no run of 3+ calls folds into one row, and
     thinking starts open. Each call's own output still opens on click, so a
     long command stays one row. A row closed by hand stays closed.
  2. **Always show context usage** (on): off, the ring beside send appears only
     from 70% full, when it starts to matter.

## Decisions Log

| Date | Decision | Rationale |
|---|---|---|
| 2026-09-26 | Initial mobile design system | /design-consultation from the mobile brief, research on Claude Code RC, Cursor Mobile, Grass, Tactic, Tailscale iOS |
| 2026-09-26 | Keep Desktop Graphite + violet | Sibling apps should read as one family; the look was approved on 2026-09-24 |
| 2026-09-26 | Geist / Geist Mono "two voices" | Machine output vs human prose becomes readable at a glance; avoids Inter default |
| 2026-09-26 | Amber is the loudest color, reserved for needs-you | The category's core failure is the unseen blocked agent |
| 2026-09-26 | Approve from the list (variant A) | Two-tap unblock; Claude's app removed list approvals on 2026-09-11 and users objected (anthropics/claude-code#93985) |
| 2026-09-26 | Now bar above the composer | Answers "what is it doing right now" without scrolling; puts Stop in the thumb zone |
| 2026-09-26 | Since-you-left tracked on device | Answers "what happened while I was away" without a Host/protocol change |
| 2026-09-26 | No push notifications in V1 design | No push infrastructure exists; a separate backend decision |
| 2026-09-27 | Host → Workspace → Worktree made explicit; Terminal tab folded into Files | Files, Changes and Terminals all act on one selected worktree, so one context bar scopes them; three tabs keep Sessions the attention-first home |
| 2026-09-27 | Sessions stay Host-wide, rows name `workspace · worktree` | Filtering by the selection would hide a blocked agent in another worktree |
| 2026-09-27 | New workspace browses `~` only, by folder names | The phone never sends or sees a Host path; home is where projects live and the jail is simple |
| 2026-09-27 | Browse Mac can make one folder; Git stays optional | Starting a project from the phone needs a folder, not a filesystem API; a plain folder is a full workspace, and only Git features step aside |
| 2026-09-27 | Files drops its segmented control: browse is the page (R8.9) | The chips set the scope and everything under them belongs to it; Changes is one row with the count, terminals a dock that says what runs, so nothing hides behind a segment |
| 2026-09-27 | New session is a pushed screen of rows, not a sheet (R8.10) | Seven settings plus a prompt don't fit a sheet over the keyboard; rows show every choice before Start, and each row's own sheet stays short |
| 2026-09-27 | New session picks where it runs from one workspace tree | A flat list repeated `todo ·` on every worktree and couldn't tell two `test` folders apart; tiles group worktrees under their workspace, keep the sheet short, and carry New workspace / New worktree so a session can start somewhere that doesn't exist yet |
| 2026-09-27 | A session strip under the Session header, not a filtered Sessions tab (R8.11) | A worktree holds many tasks; tabs of its sessions switch in one tap and `+` starts another there, as on Desktop, while the Sessions tab stays Host-wide so nothing needing you hides. Where a session starts never moves Files |
| 2026-09-27 | Stop agent is its own header action; worktree removal shows what blocks it (R8.13) | Stop turn leaves the agent and its background work alive, which keeps a worktree busy; a separate, confirmed Stop agent ends both without losing the session. Removal lists the Host's own blockers and stops only those, so the Host stays the authority and `workspace_busy` is never bypassed |
| 2026-09-27 | New session's Effort follows the picked model (R8.14) | Effort is the model's, not the agent's: Claude has none on Haiku, so an Effort row there was silently dropped by the agent. The Host learns each model's levels from its sessions; the row shows the picked model's, and the Host refuses an effort a known model doesn't offer |
| 2026-09-27 | Session controls on the composer, context only as reported (R8.15) | The mode (above all Unattended) and model were invisible once a session started on the phone; chips keep them in the thumb zone and one sheet changes them the way Desktop does, one option per request so a new model never carries the old model's effort. Context and token figures come from the agent through the Host unchanged; a missing one says so, because an estimate would read as fact |
| 2026-09-27 | Controls inside the composer, options picked in place (R8.15, design-shotgun A) | Chosen over a status line and a mode button: chips beside send match Desktop's composer, the ring keeps context in view without a row of its own, and an amber border plus solid chip make Unattended unmissable. The sheet sets Mode and Effort with one tap instead of a list per row, and folds the token breakdown so the window reads first |
| 2026-09-29 | Sign in becomes a motion orbit (design-shotgun K4) | The text-first screen read as plain. Agents, sessions and workspaces orbiting "your Mac", with status color on their icons, says in one look that agents run on the Mac and are steered from here; copy cut to the name, two lines and the button. Generic nouns, because vendor names aren't ours to show |
| 2026-09-29 | Hosts in cards, matching Sign in | The bare list read unfinished after the Sign in orbit; the Laptop disc repeats "your Mac" from Sign in, and the account card keeps Sign out in reach without the red of a destructive action |
| 2026-10-03 | PR strip, sheet and a green Merge button (V2.3) | User-approved exception: Merge uses `done` green (with `done-ink`), as GitHub's does, so it reads as the PR's finish line rather than another accent action; it appears nowhere else. The phone confirms before merging because a tap from a pocket shouldn't merge, and the confirm names method, base and head so the Host can refuse a moved head |
| 2026-10-03 | Desktop refresh: folding sidebar, typed Files icons, quiet links (design-shotgun A) | The sidebar grew with every worktree and removed ones dominated it; folding at the header, the repository and the removed group keeps it short without hiding work. Color stays out of the sidebar (user call); file-type color goes in Files, where it helps scan a tree. Raw underlined URLs read as noise; the scheme adds nothing and the arrow says it leaves the app |
| 2026-10-03 | Desktop file links open in the workspace; quiet healthy connection | A file the agent names is one click from its contents, like a web link; the host never shares its paths, so an absolute link resolves only past the workspace's own folder and anything else stays inert. A green "Connected" pill and amber "Connecting" broke the status rules: healthy is not news, amber means needs-you |
| 2026-10-04 | Continue after merge is one tap, no confirm (V2.4) | Continue loses nothing: sessions, terminals and the old branch all stay, so a confirm would only ask the user to read the same line twice. The Host is the guard: it refuses while an agent works, with uncommitted changes, or unless GitHub says it merged this branch's head. Merge keeps its confirm on the phone because a merge can't be taken back |
| 2026-10-04 | Slash commands can run in the agent's CLI, embedded over the composer | Many CLI commands (`/mcp`, `/status`, `/login`, plugin commands) do nothing over ACP, and that gap read as broken, so they run in a terminal over the composer. The agent's ACP list decides (user call): what it lists runs over ACP, what it does not only the CLI runs; ACP strips Claude's `builtin` flag, so the listed ones whose screen is the CLI's are named. A terminal in the dock with the command typed made the user move focus and press Enter there (user call); the card runs it in place. Codex gets Enter only when the command shows, so a prompt the CLI asks first is never answered for the user |
| 2026-10-06 | Plain folders become repositories on add; a large folder asks first | Worktrees, Changes and every Git feature need a repository, and a plain folder had none of them. The Host commits the folder as "Initial Commit" with a basic `.gitignore` (written only if none exists) so secrets stay out; over 5,000 files or 500 MB the user confirms the count first, since a huge first commit is slow and easy to regret. A failed init fails the add, so a folder is never half-registered. Supersedes 2026-09-27's "Git stays optional" for new adds |
| 2026-10-17 | Tide accent; amber removed; working is neutral (design-shotgun r2, A3) | One accent reads calmer than violet plus amber; a waiting agent is still the only accent-colored dot with a halo, while working breathes in grey so color means "look here". Desktop loads Inter + JetBrains Mono (the font was named but never loaded), gains a type scale, motion tokens, one focus ring and Material file icons. Supersedes 2026-09-26 "Keep Desktop Graphite + violet" and "Amber is the loudest color" |
| 2026-10-17 | Desktop: Unattended renamed Auto and made the default, no confirmation | User call: approvals on every command slowed normal work. Auto is the label only (the wire keeps `unattended`); a new session starts in it where the agent offers it, and the brand chip plus the Ask first again note keep it visible and one click from leaving. Supersedes the desktop half of R8.15 "Unattended asks first" |
| 2026-10-29 | Desktop: merged worktrees archive on the user's pick, not by themselves | User call: after a merge the banner offers Continue and Archive side by side and the user chooses; every worktree row archives from a hover icon. Desktop says "archive" everywhere (as the archive script already did) |
| 2026-10-29 | Mobile matches: Archive beside Continue in the PR sheet; worktree rows say Archive | User call ("keep the same for the mobile also"): one vocabulary across clients. The worktree row's Archive drops `err` for `mut` since sessions stay readable; the confirm stays `destructive` because the checkout goes |
| 2026-10-29 | Auto-merge: per-PR button, GitHub does the merge | User call: no clicking Merge after CI. GitHub's own auto-merge, not a Host watcher, so it lands with the Mac asleep; pinned to the head shown, then GitHub keeps it across the user's pushes (said in the tooltip / confirm). The per-PR button is the opt-in; a Settings → Git toggle (per device, on by default, user call) hides it, never Cancel. After it lands, the usual Continue or Archive pick |
| 2026-10-29 | Desktop: long pastes attach as a text file | A log or file dump pasted into the box buries the message and is hard to edit around; as a chip it stays one removable item and the agent reads it as a file. 5,000 characters, client-only, a toggle to turn it off |
| 2026-10-29 | Desktop appearance: softer dark, color vision, ligatures toggle, book markdown | Accessibility without a second theme: softer dark trades contrast for glare; color-vision modes recolor only the done/failed pair, picked by simulation rather than taste, so status stays readable for about 1 in 12 men. Orange allowed for failed in red-green mode only. Book style is for reading docs, so it stays out of the transcript. No code-theme picker: Desktop has no syntax colors to theme |
| 2026-10-29 | Desktop code theme: syntax colors, Zwiim default plus six well-known themes | User call (D1 A, D2 A, D3 B): mono code blocks were hard to scan. Shiki with the JS regex engine (no wasm), grammars loaded on first use. Colors in code are exempt from "no amber" because they live only on the `code` surface and never mean status. Supersedes the 2026-10-29 "No code-theme picker" note |
| 2026-10-29 | Desktop: Show every tool call (off) and Always show context usage (on) | Folding runs keeps a long turn readable, so it stays the default; people auditing an agent want every call in view. The ring stays always-on as before (DESIGN R8.15 put it there on purpose); the toggle is for those who only care once the window fills |
| 2026-10-29 | Remove a whole workspace: Desktop ⋯ menu, phone long-press and level two | User call (D2 A): a repository with no worktrees left had no way out of the list. Remove hides the root and archives its worktrees through the Host (`workspace.remove`); the folder on disk is never touched, and re-adding it revives the same workspace and its sessions. The UI says "remove" here because nothing is archived for the root itself |
| 2026-10-30 | Composer options as one chip; Session options as summary rows with pages (design-shotgun C) | Claude Code lists 12 models; the stacked sheet overflowed the phone and Desktop's selects were long flat lists. Three rows keep the sheet short and each list gets a page or submenu with search. Chosen over a Latest/Older split (B) because the Host flattens the agent's groups and nothing should guess which models are latest |
| 2026-10-30 | Phone New session makes a worktree instead of starting in a root | User call (A): the Host refuses sessions in a repository root (`root_workspace`), and the phone showed that error. Desktop never targets a root; the phone now does what Desktop does, a new worktree from the root's branch, and its tree drops the Root row |
| 2026-10-30 | Phone Files, Terminals and the workspace sheet never land in a root | The Host refuses terminals in a root and every session in a plain folder, yet the phone offered both. It now mirrors Desktop's openRoot/newWorktree: choosing a workspace opens a worktree (making a plain folder a repository first, with the large-folder ask), and adding one from Files opens it in a new worktree |
| 2026-11-03 | PR check counts fold under the status on both clients | User call: `Checks running 2 running · 3 passed · 1 skipped` wrapped and crowded the strip. The status alone says how the PR stands; the counts and each check open from it (Desktop toggles them under the status, the phone shows them in the PR sheet). Screen readers still hear the counts on the phone strip |
| 2026-11-03 | Starting composers hint at task lists | User call: nothing told people how to get the tasks strip. The agent makes the list, so the first-prompt placeholders on both clients (Desktop new session and new worktree, phone New session) add "Ask for a task list to track progress"; later replies keep their short placeholders |
| 2026-11-05 | Workspace groups: Host-owned, one level, drag on Desktop, menus on the phone | User call (D1 A, D2 A, D3 A), from feedback asking for a "backend" folder and drag for everything. The word is "group" because "plain folder" already means a non-Git workspace. The layout lives on the Host so Desktop and phone agree; folds stay device-local. No icon or color, so the sidebar stays uncolored and a group never reads as a repository. A drop target is neutral with a `ring`, because `brand` fill means selection or needs you. Long-press on a phone row now opens an actions level instead of jumping to Remove, the only way to give move a home without native gesture dependencies. |
| 2026-11-05 | Fork under each finished turn; older in-place fork confirms on the phone | Plan: both clients offer the Host's `fork_targets` under the turn's footer. A fork in place of an older turn leaves the agent behind the files, and a phone has no tooltip for that, so it asks in a sheet first |
| 2026-11-05 | A fork opens idle and carries the draft | User call: a fork should cost nothing until the user speaks. No automatic turn; the chat reaches the agent natively, or as a transcript file with the first message. The composer draft and options come along, so a fork carries on from where the user was. |
| 2026-11-05 | Fork options sit behind an icon | User call: two text actions under every turn were too loud. A fork icon stands in for them. Desktop opens a popover on hover or click, the phone has no hover so a tap opens the fork sheet, which also carries the older-turn word so two sheets never run in sequence. |
| 2026-11-06 | Every fork carries a visible transcript | User call: the chat should reach the fork the same way for every agent, and the user should see and control it. Agent-native fork is gone from `session.fork`; chat rewind keeps it. The transcript is a chip in the composer, owned by the Host, with an X and a preview. **Fork here** became **Fork to new tab** to say where the fork lands. A worktree fork says what it made |
| 2026-11-06 | A fork's transcript chip is bordered, with its icon in a cell of its own | Asked for by the user, to read as one attached file. An exception to surfaces separating by tone: other chips keep `bg-muted`. Full name, no size; the X always shows, so removing it is a plain click |
| 2026-11-06 | Desktop's fork icon opens on a click only | User call: a menu that opens as the mouse passes gets in the way. A click opens it, and it stays until a second click, Escape, a click elsewhere or a pick. Replaces the hover in the 2026-11-05 row. |
| 2026-11-17 | Model picks the agent; recent & favorites; effort remembered per model (design-shotgun, prototype) | Found in design-shotgun and a prototype (`docs/design/composer-prototype.html`). One panel lists every agent's models, so one pick sets agent and model, and each model keeps the effort last used with it. |
| 2026-11-17 | Agent icons are the one place colored tiles are allowed (user call) | User call. Agents must be told apart at a glance in the chip and the strip. The glyphs are Zwiim's own, not vendor logos. |
| 2026-11-17 | Mobile session redesign: one-row header, desktop-like composer, one-page Agent & model sheet with sliding Effort and Mode switches | The two-row header repeated the open tab's title and kept a red Stop agent on screen; both move to `⋯`. Stop for the turn moves onto send, as on Desktop. The picker's pages became one page a thumb can work. User-approved exception: Effort's highlight heats from blue through violet and pink to fire orange (with glow, shine and edge sparks) so a higher level reads as more; those colours appear only inside that switch and never carry status. "Unattended" reads "Auto", as on Desktop |
| 2026-11-29 | Desktop revamp: Warm default palette, desktop sections rewritten from the revamp spec | Warm (paper-and-ink neutrals, Cool kept as today's Tide) becomes the default, picked in Settings › Appearance. Contrast rules decide values over the mockup: Warm `done` is #2E7350 and Warm light `card` is a step lighter than the sidebar. Amber means risk only; Auto mode stays brand blue by the user's choice. `## Desktop alignment` became `## Desktop`, so later revamp plans cite one source |
| 2026-12-05 | Desktop Connectors redesigned: one search to add, one setup sheet with steps, Reach on a connector's page | The user rejected two passes as not user friendly and scattered. Four unequal ways to add (a list, an inline Import button, three footer buttons acting as navigation) became one search grouped by source, with the address and the package as a quiet line at the end. Every way of adding uses the same sheet with real, numbered steps and one primary button that keeps its name. A connector's page reads as a sentence and one action, then Reach puts everything it can touch (folders, sites, keys, agents) on one rail instead of four settings sections. Deviations from the desktop rules, for the connectors dialog only: no caps captions (section caps 11/600 is not used here; headings are sentence case with the count beside), and the blocker strip uses `brand-soft` for what needs you instead of amber, since amber means risk. No shared token or component changed |
| 2026-12-09 | Every built-in agent's tile is its vendor's brand color (user call) | User call. Only four agents had colors; the rest were gray letter tiles that could not be told apart. Each tile is one solid color taken from the vendor's logo (no gradients), with white or near-black ink, whichever reads better. Black brands (Hermes, Pi, Grok, Cursor) get a black tile and a light dot. The glyphs stay Zwiim's own, as in the 2026-11-17 row |
| 2026-12-05 | Desktop: MCP Apps are sandboxed iframes in the chat, folded until opened, with Expand | The native child webview couldn't scroll, clip or sit under menus with the chat. An iframe is part of the page, so scrolling is smooth and Expand moves only its box into the top layer, never the frame, so the app keeps its state. Folded by default and three open at most keep a long chat light. Links and messages the app sends wait for the person. Apps stay inline in the chat for now (user call, 2026-12-06), not in a side panel |
| 2026-12-06 | Desktop: an MCP App reaches the sites its server declares, with nothing to allow | User call: asking the person to find App sites and allow each refused site (Excalidraw stayed blank until esm.sh was allowed) confused people who had no way to judge it. They trusted the server when they added it, and other hosts build the app's CSP from what it declares. Only secure declared origins; App sites lists them read only. Supersedes the per-site Allow for apps in the 2026-12-05 row |
| 2026-12-06 | Desktop: Agent UI draws agents' A2UI with Zwiim's own parts, open by default | Agents answer "show me a SIP calculator" with a working tool, not text. Drawn natively (no frame, no agent styling) it looks like Zwiim and is light, so it opens by default, unlike MCP Apps. The math runs in the desktop from the person's inputs, so it works after the agent stops; the person's values survive the agent's updates |
| 2026-12-11 | Phone: Agent UI drawn natively from the same logic as the desktop | A web view per chat card is heavy, scrolls inside a scroll and looks like the desktop. Native parts feel like the phone; the A2UI logic moved to one shared package (`clients/agent-ui`) so both apps compute the same answers |
| 2026-12-06 | Mobile: warm graphite, ink actions, a highlight the person picks for needs you | The user found the phone dated and the needs-you blue lost among every link and selected tab. Actions turn ink so the only color left on screen is the one that asks for the person; they choose it (presets or any color) and the app derives readable text, ink, fill and ring per theme. The phone's values differ from the desktop's until the desktop accent picker (queued after the mobile redesign). Supersedes "needs you = accent" and "no amber" for the phone, and Amber as the needs-you color from 2026-09-26 |
| 2026-12-06 | Mobile: floating pill tab bar; the Host tab is labelled Mac | Work hub stage 2. The pill matches the new look and leaves the content full height; "Mac" names the machine being steered. Files keeps its name until the Workspaces tab replaces it (stage 4), so no tab says Workspaces while showing Files |
| 2026-12-06 | Mobile: NEEDS YOU cards become rows that open the Request sheet; a Review-all bar opens a queue | The user went back and forth answering agents one by one. One pass through every waiting request, with the agent's own answers, moving on when the Host resolves each (so an answer from the desktop never leaves a stale card); new requests join the end. Inline Allow on the card gives way to the sheet and the queue |
| 2026-12-07 | Mobile: a session's worktree tools move into a drawer behind a side button | Work hub stage 3. Checking what an agent changed meant leaving the chat for the Files tab and finding the worktree again. A button on the transcript's edge opens Changes, Files, Terminal and the PR over the chat, which stays where it was. It can be dragged off text, but not while the agent works (user rule), so a finger meant for the chat never moves it. Diffs and files open inside the drawer; rendered files still open Preview |
| 2026-12-07 | Mobile: the PR strip gives way to a pill in the session header and the drawer's PR panel | The pill keeps the PR and its checks in sight with one line less above the chat; the panel holds everything the strip's sheet did (Merge with its confirm, auto-merge, Continue, Archive, conflicts) and adds Ask the agent to fix it, which fills the composer and sends nothing. Merge shows only when GitHub would merge now, so the one green button never sits disabled. Supersedes the strip in the 2026-10-03 row; Merge stays the one green button |
| 2026-12-07 | Mobile: the Files tab becomes Workspaces; a worktree's files, changes and terminals live only in its session drawer | Work hub stage 4. With the tools in the drawer, the tab's job is getting to a worktree: cards per workspace with a status line per worktree (what waits on you, what an agent does, else sessions · changes · PR) and one tap to its session on Changes, or an empty worktree screen when it has none. The Files context chips, Terminals dock and workspace sheet's list levels go; New session keeps its own workspace tree. |
| 2026-12-08 | Mobile: a workspace's worktrees hang under its card as a tree | User call: the rows sat at the card's edge like a flat list, so the repository → worktree hierarchy didn't read. A hairline trunk from the letter mark with an elbow per worktree, the last ending in └, and rows indented under the workspace's name make it a directory tree; drawn as lines, not text, so it stays quiet in both themes. New worktree stays the card's last row, outside the tree |
| 2026-12-08 | Mobile: tapping a worktree opens its session without the drawer | User call: opening on Changes covered the chat the person came for; the side button opens the drawer in one tap |
| 2026-12-11 | Mobile: connecting shows a step rail | User call: on mobile data a connect takes 5–15 s, and static grey rows read as stuck; a centred step line over breathing rows still read as vague. Of three mockups (step log, phone ↔ Mac route, step rail) the user picked the rail as the simplest: three parts that fill as connecting reaches the Mac, secures the connection and loads, with the step's name and `n of 3` under it. Its sweep is the one thing moving; skeleton rows stay still |
| 2026-12-14 | Phone without an account; Allow on the Mac with matching digits | User call: no phone sign-in (App Store 4.8 without Sign in with Apple; no same-account rule). The Mac's owner allows each new phone; four digits from the pairing's own handshake show on both screens, so a phone that copied the QR is caught, and a second scan of one code warns |
| 2026-12-24 | Desktop: Chats beside Workspaces, a switch under the sidebar's header; Workspaces loses its New session button | A session with no workspace had no place in a tree of worktrees. A 28px switch keeps one list at a time and its amber count keeps a waiting chat in sight from Workspaces; a session now starts where it runs (a worktree row's +, the tab bar's +, ⌘N) so the button, which acted on whatever was shown, goes. |
| 2026-12-24 | Desktop: a landing for a new chat, with "where it runs" first and never inherited | User call, after Codex #24731 and Claude #101075: a chat that silently starts in the last place is the complaint. The composer sits in the middle with a heading and starters; the chip says No workspace until a worktree is picked, and a picked one makes a regular session. |
| 2026-12-24 | Desktop: the first send is a Swap, not a glide | User call from the prototype. A 460ms glide of the composer to its dock looked like travel and was rejected; the landing fades where it stands (140ms) and the docked composer fades up (220ms), with no movement across the page. Reduced motion has neither. |
| 2026-12-24 | Desktop: a chat's pin is a preference of this computer; rows have no Rename | There is no Host operation for either. Pinning is client taste, so it lives in `lib/prefs.ts` per Host and syncs nowhere; Rename waits for a Host operation instead of being faked in the client. |
| 2026-12-24 | Desktop: a chat tab's × closes the tab, a worktree session tab's × still deletes | A chat lives in a list that is always one click away, so closing a tab is safe and Delete… sits in the row menu, where it is confirmed. A worktree's sessions have no list but their tabs, so their × stays Delete. |
| 2026-12-24 | Desktop: a chat moves once, into an existing worktree, by a fork; the chat stays, marked | The Host moves a free session by forking its last exchange into a worktree (transcript handoff, works for every agent); moving the same session would lose the agent's native context on some agents. The chat stays as a record and says where it went; it does not move again. |
| 2026-12-24 | Desktop: Move is offered everywhere and never hidden | User call after the prototype: it is the feature that makes Chats worth having, so it is a bar button, a menu item, a palette row and a drop target. When it cannot run it stays, `aria-disabled`, and says why, instead of vanishing and leaving the person to guess. |
| 2026-12-24 | Mobile: the Sessions tab has a Workspaces \| Chats switch, as Desktop's sidebar does; this reverses the same day's "chats join the sections" | User call after trying it on the phone: chats mixed into the list, with a "No workspace" row in the worktree picker, was confusing. One list at a time, a view per kind, kept per Host. The segment not shown carries an amber count so a waiting chat is still in sight from Workspaces, and the review bar and Mac tab count both. New chat is the Chats view's `+`, with no Workspace field, so nothing about a chat is picked from a tree of worktrees. |
| 2026-12-24 | Mobile: Move and Delete for a chat are in its `⋯` menu, and Move is never hidden | Same call as Desktop: Move is what makes a chat worth keeping, so it stays and says why when it can't run, instead of vanishing. The header's subtitle is plain `Chat`: the menu is the one place for actions, so no second entry point to explain. |
| 2026-12-24 | Mobile: the Sessions tab has no title or header +; its create button is a start row at the top of each view | User call on the phone: the large "Sessions" heading repeated the tab bar and the + in its corner was far from the thumb and from what it made. The switch now opens the page, and the first row of each list starts there: "New session in zwiim · fix-auth", or "New chat". It is the page's one accent. An empty view keeps the row and says what is missing in a quiet line, so there are never two create buttons. The "n working · n waiting" line under the title went with it: the sections and the switch's count say it. |
| 2026-12-24 | Desktop: the agent's own modes, by its names | Ask/Plan/Auto hid real modes (Claude's Accept edits and Auto read Ask; Codex's Read-only and Auto review were unreachable; Gemini had none, and its yolo read Ask). The picker lists exactly what the agent offers; kind only styles the full-access warning. New chats no longer default to full access. Supersedes 2026-10-17 |
| 2026-12-24 | Phone: the agent's own modes in a list sheet | A three-segment switch can't hold Claude Code's five or Codex's four modes; a list shows each by the agent's name and description. Only the agent's full-access mode asks first and turns the border amber; untagged modes (Gemini's yolo) carry no warning because the agent gave no kind |
| 2026-12-27 | Desktop: Editor, a second view of a worktree; the composer never hides in it | Some people will not ship code they have not read, and a chat with a panel lets them see changes but not work in them. A view per worktree, not an app mode, so the rest of Zwiim stays as it is. Its button sits with Files, Diff, Git and Browser, where people already look for the code. An early mockup hid the composer behind a Chat button in narrow windows, and the user turned it down: driving the agent from the code is the point, so the composer docks under the code instead. A simpler, review-only version was turned down too: review aids are added to the editor, never in place of it |
| 2026-12-27 | Desktop: the Editor's code is CodeMirror, and a file's changes are a document of their own rows | A textarea over colored lines has no several carets, lasting undo or indent of its own. CodeMirror's own diff view was tried and turned down: it colors removed lines only through its own language support, the caret skips them, and it makes a diff that can differ from Git's. As plain rows they can be walked, heard, selected and copied. Its merge view is used only to keep two sides level |
| 2026-12-27 | Desktop: the agent is driven from the code: Edit, Ask and Note on lines, approvals on the file, Follow | People who answer for the code should not have to describe a place in words, or judge an edit away from the file it lands in. The result says "Changed since you asked", not "changed for you": a message can join a turn that has other work, and the app cannot tell them apart. Undo merges by lines and refuses rather than guess, because losing the person's own save would be worse than undoing by hand. Follow gives way to any touch of the code, since being moved off a line one is reading is worse than missing an edit |
| 2026-12-28 | Desktop: an agent's edits land first and wait to be kept or undone, change by change; the Host remembers what was kept | Asking before each write stops the agent at every step, and a list of viewed files says nothing about its lines. The record is of the files, not of what an agent reports, so every agent and every tool gets the same review, and it outlives a restart. What the person writes is never in it: having to approve one's own line would teach people to press Keep without reading |
| 2026-12-28 | Desktop: the Editor has one list of changes and one bar under the code | The files to review stood over the same files again in other rows, and a review bar, a status line, the composer and an empty terminal bar stacked under the code, leaving ten lines of it in a small window. The two lists became a switch, the status moved into the review's bar, and a terminal's bar is there only with a terminal. Words that would be cut to a letter (the mode, the effort, what a branch is compared with) go whole and stay in the control's name and title |
| 2026-12-28 | Desktop: a change's buttons hang under it instead of standing on a row of their own; the docked composer is one plain card | After Cursor, at the user's ask. A row over every change pushed the code apart and drew the eye more than the change did. Covering the end of one line is the cost, so lines can be scrolled clear of the buttons, and they keep a row where that cannot work. Under the code a banner, a line and a box made four strips; the ring and the chip already said what the banner did |
| 2026-12-28 | Desktop: in the Editor sessions are a title with a list, not tabs, and the composer stands under the terminals | People could not tell which session they were in, or find another: tabs in a 400px column showed a word each, and with the conversation hidden its way back was a bare arrow. The composer between the code and a terminal split the work area in two and moved whenever the terminal opened |
| 2026-12-28 | Desktop: the Editor is laid out as a workbench: a title row and a status bar around rail, Explorer, code and conversation; a change has its row over it again | Chosen by the user from four clickable mockups, for parts that stand where VS Code and Cursor put them. The conversation now outlives the Explorer as a window narrows: people had lost sight of their session. The view switch and each part's toggle have one place, where they were spread over three bars. This takes back the same day's buttons hung under a change: over the end of a line they still hid code and read as clutter, and a row says which change it is and how big. Rows push the code apart; reading a change without anything on it is worth that |
| 2026-12-28 | Desktop: Git is a tab of the Editor | The branch in the status bar and ⌘⇧G went to the Chat view, and people who pressed them lost the code they were reading. A tab, like the browser's, has the width the graph needs; the Explorer's column does not |
| 2026-12-28 | Desktop: every change can say why it was made, in the Editor only | Asked for by the user: Keep or Undo is a guess without knowing what a change is for and what else was considered. The agent is asked on every turn that changes files, wherever the message came from, so the reasons are there when the Editor opens; Chat stays as it was. It is a claim, so it is labelled as the agent's and kept apart from what Zwiim checked |
| 2026-12-29 | Desktop: explaining each change is a setting, off at first | User call: a few hundred tokens on every turn that changes files is too much to spend unasked. Off, the agent has neither the tool nor the instruction, so it costs nothing |
| 2026-12-30 | Desktop: the Editor's code and changes are Monaco, not CodeMirror; this reverses 2026-12-27 | User call: most people who open an editor know VS Code, and Monaco brings its habits at once. Its diff takes our own comparison, so what is drawn is still what Keep and Undo act on. Given up: walking removed lines in one column (side by side they can be), and an undo free of the agent's writes, which Monaco cannot do without damaging the text. It costs about 80 MB of memory and loads only when the Editor shows code. Its TypeScript help stays off: it cannot see the project, and called 303 things wrong in one correct file |
| 2026-12-31 | Desktop: the Editor can have a theme of its own, for its code area only | Asked for by the user, who chose the code area over the whole view, to look at first: the window keeps one look, and nothing changes color between Chat and Editor. The code theme stays for the transcript, where a page of another color in each block would be noise |
| 2026-12-31 | Desktop: extensions for the Editor, from a list of ours, run by a bridge of ours | User call, over VS Code's own engine: agents do most of the work, so an extension is a light helper for a person's small edits, and must cost nothing while it is not used. "Extension" is what helps a person in the Editor; "Connector" stays what gives agents tools. Snippets come first, as they are data and run no code |
| 2027-01-01 | Desktop: an extension that is a program (Prettier) asks before it is added, in one dialog with what it can and can't do; a snippet pack does not | The difference that matters to a person is whether something runs on their computer. The sandbox makes the "can't" true, so it is said plainly and there is nothing to choose |
