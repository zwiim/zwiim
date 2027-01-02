# Cross-platform plan

Built on [AUDIT.md](AUDIT.md) (281 findings). Status: **Stage A approved**
on 2027-01-02, with decisions 1 to 3 accepted. Decisions 4 to 14 are still open.
Row ids such as `BCN-01` point there.

## Where we stand

1. The Host, Cloud and Desktop type-check for Windows x64 after three edited
   lines and an icon. The Host and Cloud type-check for Linux x64 unchanged.
   This is "compiles only": nothing has run there.
2. Tauri does not block any platform, so there is no reason to replace it.
3. On Linux most features should work after moderate fixes. The hard parts are
   the sandbox for local connectors, the file watcher, and packaging.
4. On Windows several core features do not work today: the three managed agents
   cannot be installed, setup and run scripts do not run, the browser has no
   engine, and the Host's start, stop and update paths are incomplete.

## Proposed platform layer

### Where it lives

A new small crate, `runtime/platform` (`zwiim-platform`), used by the Host and
the Desktop shell. Both need the same knowledge today and each has its own copy:
process liveness, starting programs without a console window, opening files, data
folders, credentials. CLAUDE.md asks for a new crate only when a real boundary
needs it. Two callers that cannot import each other are that case (decision 1).

Each module has one interface and up to three adapters
(`macos.rs`, `linux.rs`, `windows.rs`). Code outside the crate has no
`cfg(target_os)`, OS command or OS path. A module exists only where behavior
really differs between systems.

### Modules

| Module | Hides | Copies it replaces | Rows it settles |
|---|---|---|---|
| `process` | No-window spawn, `.exe`/`.cmd` lookup, process groups and Job Objects, polite stop then kill, "is this process alive" with start time | 5 `kill_tree` set-ups, 5 process-group sites, 3 liveness checks, 10+ suffix rules | CORE-02, 03, 16, 28; AGT-14, 31, 34, 35; FGT-08, 14, 18; DSK-07, 08, 09; BCN-01 |
| `inspect` | Process tree, memory, listening ports, owner of a port, memory pressure, priority | 4 sets in the browser and sandbox code | BCN-11, 12, 13, 14 |
| `paths` | Data, cache, log and runtime folders; home; one identity for a path; the `/` form sent to clients; names Windows refuses | 5 path comparisons, 8+ separator replacements, 8 home lookups | CORE-24, 25, 26; FGT-01, 02, 29, 30, 31; BCN-16, 28, 38; AGT-20, 38 |
| `files` | Owner-only files and folders, replace with retry, remove a tree with retry, link a folder, mark as downloaded | 9+ private-file writers, 4 "replace safely" versions | CORE-08, 09, 13; FGT-15, 34, 36; AGT-05, 06, 11, 44; BCN-15, 17 |
| `secrets` | The OS credential store, splitting values over the Windows limit, and why a store is unavailable | 3 users of `keyring` with their own errors | CORE-10, 11; DSK-27, 28; AGT-09, 10; FGT-41 |
| `shell` | Finding shells, the default, arguments per dialect, running a script, the login PATH | 4 places with shell knowledge, 4 quoting functions | FGT-03, 09, 10, 11, 12; AGT-07, 08, 22, 24 |
| `endpoint` | Unix socket or named pipe limited to the current user | Companion transport | CORE-14; AGT-16, 17, 18 |
| `opener` | Open a link, open a file, show it in the file manager | 3 in the Desktop | DSK-39, 51 |
| `host_info` | OS, arch, device name, and the words for this OS: file manager, credential store | 4 device-name lookups | CORE-31; DSK-29, 49, 50, 51 |

Kept where they are, because a good seam already exists and only adapters are
missing:

1. **Power:** `PowerBackend` in `runtime/host/src/power/backend.rs` gets Windows
   and Linux adapters.
2. **Sandbox:** the `Launch` trait in `runtime/host/src/connectors/local/`. It
   must first stop exposing `seatbelt::Child`.
3. **Browser engine:** `Cdp::new` already takes any stream. Only the launcher
   needs a Windows adapter.

Not in the layer: **notifications**. The Tauri plugin already covers all three
systems, so a seam there would have one adapter.

### Capability registry

Two questions have to be answered separately, because a Desktop or phone can
steer a Host on another OS:

1. **What can this Host do?** `host.hello` gains the Host's OS and arch, and a
   `support` map from a capability id to "supported" or a reason code with text
   for people. The existing flat `capabilities` list stays, so older phones and
   desktops keep working. It needs a protocol revision (78 to 79) and a matching
   change in `clients/sdk`.
2. **What can this Desktop do?** The shell reports its own list: login item,
   share sheet, menu bar, pairing links, MCP Apps.

The UI asks one function for both, and shows the reason when something is off.
It never checks an OS name to decide if a feature exists. Key labels and words
still depend on the OS, through `src/lib/platform.ts` and `host_info`.
This settles BCN-32 to 35, REL-01, REL-03, DSK-36 and DSK-53.

### Keeping it that way

`scripts/platform/check.mjs` runs in CI. It fails on platform checks, OS
commands and OS paths outside the platform layer, with an allowlist file that
gives a reason per entry. It starts with today's list frozen, so the number can
only go down. Dead `tauri-runtime` code would fill that list (decision 2).

## Branches

Decided 2027-01-02: none of this work goes to `master` until it has been tested
on all three systems.

1. `cross-platform` is the integration branch. Each step gets its own branch from
   it and a pull request back into it, never into `master`.
2. `master` is merged into `cross-platform` often, at least before each new step,
   so the two do not drift apart. New OS-specific code that arrives this way is
   moved behind the platform layer in the same merge or right after it.
3. CI already runs on pull requests into any branch. The release rehearsal runs
   only on pushes, and only for `master`, so step A3 adds `cross-platform`.
4. One final pull request takes `cross-platform` to `master`, after CI passes and
   the smoke test has passed on real macOS, Windows and Linux machines.
5. Test installers come from `cross-platform`. They are never published as a
   release.

## Order of work

Each step is one or more small commits, each leaving macOS green. "Needs" is the
real dependency.

### Stage A: foundation (Phase 2)

| # | Step | Needs | Rows |
|---|---|---|---|
| A1 (done) | Compile everywhere: the three lines, the icon, power helper on macOS only, `.gitattributes` | none | BCN-01, CMP-01, CORE-01, DSK-01, 03, REL-17, 26 |
| A2 (done) | Tests compile everywhere, through `runtime/host/src/test_support.rs`. The fake program that replaces `/bin/sh` scripts comes with the first module that needs it on Windows; A3 shows which tests those are | A1 | CMP-02, 03, CORE-35, FGT-45, BCN-41, AGT-52 |
| A3 (done) | CI on three systems. Tests known to fail off macOS are listed with a reason, not skipped silently | A2 | REL-25, DSK-61 |
| A4 (done) | Remove dead `tauri-runtime` code | none | FGT-46, CORE-37, AGT-50, BCN-40 |
| A5 (started: `process`) | The platform crate. macOS code moves first, one module per commit, tests before the move | A3 | table above |
| A6 | Capability registry, Host OS in `host.hello` | A5 | BCN-32 to 35, REL-01 |
| A7 | The CI check with its frozen allowlist | A5 | |

### Stage B: port the modules (Phase 3)

| # | Module | Needs | Main rows | Hardest part |
|---|---|---|---|---|
| B1 | Data folders, path identity, private files | A5 | CORE-08, 13, 24, 25; FGT-01, 02 | Must be right before the first Windows release; later it is a migration |
| B2 | Secrets | A5 | CORE-10, 11; DSK-27, 28; AGT-09, 10 | macOS items must keep their format |
| B3 | Host lifecycle: start, stop, supervise, login start, single instance | B1 | CORE-02, 03, 04, 15; DSK-07, 09, 11 to 14 | The supervisor must leave the install folder |
| B4 | Companion endpoint | A5 | AGT-16 to 18 | Access limited to the current user |
| B5 | Terminal and shells | A5 | FGT-03 to 12 | Exit detection with ConPTY; scripts on Windows |
| B6 | Files, watcher, Git, worktrees | B1 | FGT-13 to 39; RUN-01, 03 | Linux watch limit; locked files on Windows |
| B7 | Agents | B1, B5 | AGT-01 to 08, 22, 23, 31 to 41 | Managed install on Windows; Codex with an API key |
| B8 | Agent instructions | A6 | AGT-25 to 27 | Screen capture on Wayland needs a Host tool |
| B9 | Browser | A5 | BCN-02 to 19 | Windows launcher; Chrome's sandbox on Ubuntu |
| B10 | Sandbox: formatter first, then local connectors | A5, `inspect` | BCN-20 to 27 | The largest security risk in the plan |
| B11 | Power, sleep and wake | A6 | CORE-17 to 19 | Lid-closed may stay unsupported |
| B12 | Desktop integration: links, opener, downloads, voice, window web view | B3 | DSK-15 to 40 | MCP App isolation on Windows (ADR 0002) |
| B13 | Desktop UI: keys, words, paths, DESIGN.md | A6 | DSK-41 to 63 | A key map without AltGr clashes |
| B14 | Phone and SDK | A6 | REL-02 to 09 | Needs a store release |
| B15 | LAN and discovery | B3 | CORE-21, 22; DSK-60 | Firewalls |

B4, B5, B9, B10 and B13 do not depend on each other, so a blocked one does not
stop the rest.

### Stage C: ship and lock in (Phase 3.15 and Phase 4)

| # | Step | Needs | Rows |
|---|---|---|---|
| C1 | One targets table for all release scripts; `gh`, Node and `uv` pins per target | A1 | REL-10 to 14, 24; FGT-22; DSK-02; BCN-22 |
| C2 | Installers: NSIS; AppImage, deb, rpm | C1, B3 | DSK-04, 05, 06, 38; REL-16 |
| C3 | Updates: Desktop and Host, rollback, uninstall | C2 | CORE-04 to 07; DSK-37; REL-27 |
| C4 | Release pipeline: one build job per target, one publish job; signing | C2 | REL-15, 18, 19 |
| C5 | Licence notices for every target | C1 | REL-20 to 23 |
| C6 | Rules in CLAUDE.md, PR checklist, `SUPPORT.md`, setup docs, smoke test list | all | REL-33, 34 |

C1 and C2 can start early so that testers get real installers during Stage B.

## Risks

| # | Risk | What we do |
|---|---|---|
| 1 | A macOS regression while moving code | Tests before each move; no behavior change in a move commit; your live check at the end of Stage A |
| 2 | Lost user data on macOS | No folder, database path or keychain format changes on macOS. Any migration is asked first |
| 3 | A sandbox that looks safe but is not | Shared tests that try to escape (read `~/.ssh`, reach the network, outlive the stop). No pass, no support: it stays off with a reason |
| 4 | No Windows or Linux machine here | CI proves build and tests only. Manual checklists are marked "not verified" until someone runs them |
| 5 | ConPTY, locked files and junctions behave differently from what was inferred | Small tests on a Windows runner before building on them. Most urgent: whether removing a worktree deletes through a junction (FGT-36) |
| 6 | CI time. macOS jobs already get cancelled in long queues | Full matrix on `master` and releases; on pull requests, one arch per OS |
| 7 | Protocol changes break older phones | Fields are only added. The flat capability list stays |
| 8 | Changed adapter locks make macOS reinstall its agents once | Put all lock changes into one release and say so in the changelog |

Three findings also affect macOS or security today, and are worth fixing first
whatever you decide: characters split across terminal reads (FGT-07), folder
names with spaces leaking part of a path to devices (BCN-30), and, before any
Windows build is shared, a stored Git password that `cmd` could run as a command
(FGT-20).

## Decisions needed from you

The first five block Stage A or cannot be undone later. My recommendation comes
first in each.

1. **Platform crate.** *Accepted.* Add `runtime/platform`, shared by Host and Desktop?
   The other way is a module in the Host and a second copy in the Desktop.
2. **Dead code.** *Accepted.* Delete the `tauri-runtime` code that never compiles (five whole
   modules, 6,095 lines, plus gated blocks)? Recommended: yes, as its own commits.
3. **Host OS in the protocol.** *Accepted.* May `host.hello` tell paired devices the Host's
   OS and arch, and why a feature is off (revision 79)? Recommended: yes.
4. **Windows data folder.** Local AppData, not Roaming, for database, binaries
   and voice models? Recommended: Local. Hard to change after release.
5. **First release targets.** Windows x64 and Linux x64 first, then arm64 and
   Intel Mac? Recommended: yes, with arm64 built in CI from the start. A
   published release cannot gain files later.
6. **Linux without a keyring.** Turn off account, remote access and saved keys
   with a clear reason, and let the person choose the owner-only key file?
   Recommended: yes, never by itself.
7. **Local connectors on Windows.** The closest match to today's sandbox
   (AppContainer) needs an administrator step at install so connectors can reach
   the Host's proxy. Recommended: ship Windows first with remote connectors and
   the formatter only, and local ones marked unsupported with a reason.
8. **Local connectors on Linux.** Depend on `bubblewrap`, and install an AppArmor
   profile with the deb? Recommended: yes. Where it is missing, they stay off
   with a reason.
9. **Linux packages.** You asked for AppImage, deb and rpm. An AppImage would
   likely carry WebKitGTK, which is LGPL, against the no-copyleft rule.
   Recommended: deb and rpm first, AppImage only if you grant an exception.
10. **Signing.** Releases are signed on your Mac today, and the brief says CI
    only. Windows also needs a paid certificate or signing service. Recommended:
    move signing to CI, and share unsigned Windows builds with testers only.
11. **Windows shells.** PowerShell 7, then Windows PowerShell, then cmd, for
    terminals and scripts; one optional script per OS in repository settings; Git
    for Windows required with install help, not shipped (it is GPL)?
    Recommended: yes.
12. **Keys off macOS.** Ctrl+Alt shortcuts collide with AltGr, so they need new
    combos. In the terminal, Ctrl+C copies only when text is selected on Windows,
    and always interrupts on Linux. Recommended: yes; I would bring you the key
    map before building it.
13. **Background Host.** Add a tray icon on Windows and Linux so people can see
    and stop the Host? Recommended: Windows yes; Linux later, since stock GNOME
    shows no tray icons.
14. **MCP Apps on Windows.** Keep them off until the isolation gap in ADR 0002 is
    closed and tested? Recommended: yes.

Assumed unless you object: clients keep using loopback TCP with the token, and
only the companion uses a socket or pipe; the x64 browser engine runs under
emulation on Windows arm64; musl Linux is out of scope; the stored value `mac`
and the code `run_start_requires_mac` stay, and only the shown text changes.

## What I can and cannot verify

- **Here:** macOS arm64, live.
- **In CI, once approved:** build and tests on Windows, Linux and Intel macOS.
- **Not here:** real windows, tray, notifications, installers, sleep, firewalls,
  Wayland and voice on Windows and Linux. You get numbered checklists for these,
  marked "not verified" until they are run.

## Resuming in a new session

Read AUDIT.md and this file. Take the first step above whose rows are not all
`done`. After each step, update the rows with their evidence label and commit.
