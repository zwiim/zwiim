// Modified from upstream Apache-2.0 source; see NOTICE.
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};

use super::error::TerminalError;
#[cfg(target_os = "windows")]
use super::shell_flavor::ShellFamily;
use super::types::{TerminalEvent, TerminalInfo, TerminalSnapshot};
use crate::browser::service_url::ServiceScanner;
use crate::browser::services::ServiceWatch;
use crate::browser::types::ServiceSource;
use crate::web::event_bridge::EventEmitter;

/// How much recent PTY output a terminal keeps for re-attaching viewers, in
/// bytes, unless the user chose otherwise. Sized to cover a long compile log,
/// not a whole session: this is a "pick the pane back up where you left it"
/// buffer, not a transcript.
pub const DEFAULT_SCROLLBACK_BYTES: usize = 1024 * 1024;

/// The limit every terminal keeps to, set from the Host's settings. Read on
/// each append, so a change applies to running terminals too.
static SCROLLBACK_LIMIT: AtomicUsize = AtomicUsize::new(DEFAULT_SCROLLBACK_BYTES);

/// Keep `bytes` of output per terminal from now on, or the default for `None`.
pub fn set_scrollback_limit(bytes: Option<usize>) {
    SCROLLBACK_LIMIT.store(bytes.unwrap_or(DEFAULT_SCROLLBACK_BYTES), Ordering::Relaxed);
}

/// Recent output of one terminal, kept so a viewer that mounts after the spawn
/// (or re-mounts after its host view was unmounted — a canvas terminal card
/// crossing a route switch) can redraw instead of showing a blank pane while
/// the shell sits there waiting at a prompt it already printed.
///
/// Whole chunks are evicted from the front rather than characters: the buffer
/// holds raw terminal bytes, and slicing one at an arbitrary offset would cut
/// an escape sequence in half and paint the replay with whatever the truncated
/// tail happens to mean.
#[derive(Default)]
struct Scrollback {
    chunks: VecDeque<String>,
    bytes: usize,
    /// Chunks appended since the terminal spawned — the monotonic cursor the
    /// output events carry. Never reset, so it stays comparable across a
    /// re-attach.
    seq: u64,
}

impl Scrollback {
    /// Record a chunk and return the seq it was assigned (= the seq an event
    /// carrying this chunk must report).
    fn append(&mut self, data: &str) -> u64 {
        self.append_within(data, SCROLLBACK_LIMIT.load(Ordering::Relaxed))
    }

    fn append_within(&mut self, data: &str, limit: usize) -> u64 {
        self.seq += 1;
        self.bytes += data.len();
        self.chunks.push_back(data.to_string());
        while self.bytes > limit && self.chunks.len() > 1 {
            if let Some(old) = self.chunks.pop_front() {
                self.bytes = self.bytes.saturating_sub(old.len());
            }
        }
        self.seq
    }

    fn read(&self) -> (String, u64) {
        (self.chunks.iter().cloned().collect(), self.seq)
    }

    /// The chunks recorded after `seq` that are still held.
    fn since(&self, seq: u64) -> String {
        let newer = usize::try_from(self.seq.saturating_sub(seq)).unwrap_or(usize::MAX);
        let skip = self.chunks.len().saturating_sub(newer);
        self.chunks.iter().skip(skip).map(String::as_str).collect()
    }
}

struct TerminalInstance {
    write_tx: mpsc::Sender<Vec<u8>>,
    master: Box<dyn MasterPty + Send>,
    _child: Box<dyn portable_pty::Child + Send>,
    title: String,
    owner_window_label: String,
    /// Directory the shell was started in. Used by the workspace removal
    /// guard; the shell may `cd` elsewhere afterwards.
    working_dir: String,
    /// Shared with this terminal's reader thread — the thread appends, viewers
    /// read. Held behind its own lock rather than the map's so a chunk of
    /// output never waits on a write / resize / list call.
    scrollback: Arc<Mutex<Scrollback>>,
    /// Temp files (credential store + helper script) to clean up on exit.
    temp_files: Vec<std::path::PathBuf>,
}

/// Exit codes known before a terminal's reader announced its exit: a reap
/// saw its child end (`Some(code)`), or `None` when it was killed. The reader
/// takes its entry, so both announcements carry the same code.
type KnownExits = Arc<Mutex<HashMap<String, Option<i32>>>>;

pub struct TerminalManager {
    terminals: Arc<Mutex<HashMap<String, TerminalInstance>>>,
    exits: KnownExits,
}

/// Channel prefix of the event announcing a newly registered terminal — the
/// counterpart of `terminal://exit/<id>`, so a host-wide projection of the
/// terminal list can follow spawns without polling.
pub(crate) const TERMINAL_SPAWNED_PREFIX: &str = "terminal://spawned/";

/// Channel prefix of the event announcing a terminal's new title, so the
/// host-wide projection re-reads the list.
pub(crate) const TERMINAL_RENAMED_PREFIX: &str = "terminal://renamed/";

/// The longest title a terminal takes, in characters.
pub const TERMINAL_TITLE_MAX_CHARS: usize = 64;

/// How long a reader waits for its child's status once the PTY closed.
const EXIT_STATUS_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

pub(crate) fn resolve_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        if let Ok(comspec) = std::env::var("COMSPEC") {
            let trimmed = comspec.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        "cmd.exe".to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        // Try common shells in order of preference
        for candidate in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
            if std::path::Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
        "/bin/sh".to_string()
    }
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone, Copy)]
enum WindowsShellFlavor {
    Cmd,
    PowerShell,
    Posix,
}

#[cfg(target_os = "windows")]
fn detect_windows_shell_flavor(shell: &str) -> WindowsShellFlavor {
    // Shares one classifier with the ACP terminal runtime so the two can't
    // drift on what `COMSPEC` means — see `terminal::shell_flavor`.
    match crate::terminal::shell_flavor::classify_shell_family(shell) {
        ShellFamily::PowerShell => WindowsShellFlavor::PowerShell,
        ShellFamily::Posix => WindowsShellFlavor::Posix,
        ShellFamily::Cmd => WindowsShellFlavor::Cmd,
    }
}

/// POSIX-side shell flavor. We only inject the `-l -i` login/interactive
/// flags and the `eval "$ZWIIM_CMD"` wrapping for shells we know speak that
/// dialect — passing those to nu / xonsh / elvish / pwsh would cause spawn
/// failures or weird behavior. Unknown shells get raw spawn (no flags) and,
/// when an `initial_command` is requested, a plain `-c <command>` (the
/// closest thing to a universal "run this and exit" convention).
#[cfg(not(target_os = "windows"))]
#[derive(Debug, Clone, Copy)]
enum PosixShellFlavor {
    /// bash / zsh / sh / dash / ksh / ash / mksh / busybox / fish — accept
    /// `-l -i` and the `eval "$VAR"` pattern.
    BashLike,
    /// Anything else. Don't assume POSIX flag conventions.
    Unknown,
}

#[cfg(not(target_os = "windows"))]
fn detect_posix_shell_flavor(shell: &str) -> PosixShellFlavor {
    let name = crate::terminal::shell_flavor::shell_basename(shell);

    if matches!(
        name.as_str(),
        "bash" | "zsh" | "sh" | "dash" | "ksh" | "ash" | "mksh" | "busybox" | "fish"
    ) {
        PosixShellFlavor::BashLike
    } else {
        PosixShellFlavor::Unknown
    }
}

/// Put the `gh` shipped with this Host last on a terminal's `PATH`: a terminal
/// is the user's own, so their `gh` wins and ours is only there if they have none.
fn append_gh_path(cmd: &mut CommandBuilder, dir: Option<&std::path::Path>) {
    let Some(dir) = dir else { return };
    let path = cmd.get_env("PATH").unwrap_or_default();
    let path = crate::process::gh_last_on_path(path, dir);
    cmd.env("PATH", path);
}

fn configure_shell_command(cmd: &mut CommandBuilder, shell: &str, initial_command: Option<&str>) {
    #[cfg(target_os = "windows")]
    {
        // Force UTF-8 output for all Windows shell flavors
        cmd.env("PYTHONUTF8", "1");
        cmd.env("PYTHONIOENCODING", "utf-8");

        match detect_windows_shell_flavor(shell) {
            WindowsShellFlavor::Cmd => {
                if let Some(command) = initial_command {
                    cmd.env("ZWIIM_CMD", command);
                    // Set UTF-8 code page before running the actual command
                    cmd.args(["/D", "/S", "/C", "chcp 65001 >nul & %ZWIIM_CMD%"]);
                } else {
                    // /K runs the command then stays open for interactive use
                    cmd.args(["/D", "/S", "/K", "chcp 65001 >nul"]);
                }
            }
            WindowsShellFlavor::PowerShell => {
                if let Some(command) = initial_command {
                    cmd.env("ZWIIM_CMD", command);
                    cmd.args([
                        "-NoLogo",
                        "-NoProfile",
                        "-Command",
                        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop'; Invoke-Expression $env:ZWIIM_CMD",
                    ]);
                } else {
                    // -NoExit runs the command then stays open for interactive use
                    cmd.args([
                        "-NoLogo",
                        "-NoProfile",
                        "-NoExit",
                        "-Command",
                        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $host.UI.RawUI.WindowTitle = 'zwiim'",
                    ]);
                }
            }
            WindowsShellFlavor::Posix => {
                cmd.env("TERM", "xterm-256color");
                cmd.env("COLORTERM", "truecolor");
                cmd.env("TERM_PROGRAM", "zwiim");
                cmd.env("LANG", "C.UTF-8");
                if let Some(command) = initial_command {
                    cmd.env("ZWIIM_CMD", command);
                    cmd.args(["-l", "-i", "-c", "eval \"$ZWIIM_CMD\""]);
                } else {
                    cmd.args(["-l", "-i"]);
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        // GUI app environments often miss TERM; force a sane terminal type so
        // readline/zle can redraw lines correctly (history navigation, etc.).
        // Locale env (LANG/LC_ALL) is intentionally NOT injected — interactive
        // PTYs should respect whatever the user's shell rc files set up.
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "zwiim");

        match detect_posix_shell_flavor(shell) {
            PosixShellFlavor::BashLike => {
                if let Some(command) = initial_command {
                    // Indirection via env var avoids quoting/escaping bugs
                    // for arbitrary commands (and keeps long commands off
                    // argv for readability in `ps`).
                    cmd.env("ZWIIM_CMD", command);
                    cmd.args(["-l", "-i", "-c", "eval \"$ZWIIM_CMD\""]);
                } else {
                    cmd.args(["-l", "-i"]);
                }
            }
            PosixShellFlavor::Unknown => {
                // No-flag spawn for nu/xonsh/elvish/pwsh on Linux/etc. Most
                // modern shells default to interactive when stdin is a TTY,
                // so we get a usable session without guessing flag syntax.
                if let Some(command) = initial_command {
                    cmd.args(["-c", command]);
                }
            }
        }
    }
}

/// Options for spawning a new terminal session.
pub struct SpawnOptions {
    pub terminal_id: String,
    pub working_dir: String,
    pub owner_window_label: String,
    pub shell: Option<String>,
    pub initial_command: Option<String>,
    pub extra_env: Option<HashMap<String, String>>,
    pub temp_files: Vec<std::path::PathBuf>,
    /// What clients call the terminal; `Terminal` when not given.
    pub title: Option<String>,
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            terminals: Arc::new(Mutex::new(HashMap::new())),
            exits: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Returns a shallow clone sharing the same underlying terminal map.
    pub fn clone_ref(&self) -> Self {
        Self {
            terminals: self.terminals.clone(),
            exits: self.exits.clone(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn_with_id(
        &self,
        opts: SpawnOptions,
        emitter: EventEmitter,
    ) -> Result<String, TerminalError> {
        // Reject duplicate IDs to prevent orphaning an existing PTY process.
        {
            let terminals = self.terminals.lock().unwrap();
            if terminals.contains_key(&opts.terminal_id) {
                return Err(TerminalError::SpawnFailed(format!(
                    "terminal id '{}' already exists",
                    opts.terminal_id
                )));
            }
        }

        let pty_system = native_pty_system();

        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;

        let shell = opts
            .shell
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(resolve_shell);
        let mut cmd = CommandBuilder::new(&shell);
        configure_shell_command(&mut cmd, &shell, opts.initial_command.as_deref());
        cmd.cwd(&opts.working_dir);

        // Inject extra environment variables (e.g. git credential helper config)
        if let Some(env) = &opts.extra_env {
            for (key, value) in env {
                cmd.env(key, value);
            }
        }
        append_gh_path(&mut cmd, crate::process::shipped_gh_dir());

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;

        drop(pair.slave);

        let writer = pair
            .master
            .take_writer()
            .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;

        let terminal_id = opts.terminal_id;
        // Boundary-, length-, and NUL-safe prefix for the PTY thread names; see
        // `thread_name_prefix`. `terminal_id` is caller-supplied.
        let short_id = thread_name_prefix(&terminal_id);

        let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>();
        let scrollback = Arc::new(Mutex::new(Scrollback::default()));

        let owner_window = opts.owner_window_label.clone();
        let instance = TerminalInstance {
            write_tx,
            master: pair.master,
            _child: child,
            title: opts.title.unwrap_or_else(|| "Terminal".to_string()),
            owner_window_label: opts.owner_window_label,
            working_dir: opts.working_dir.clone(),
            scrollback: scrollback.clone(),
            temp_files: opts.temp_files,
        };

        self.terminals
            .lock()
            .unwrap()
            .insert(terminal_id.clone(), instance);
        crate::web::event_bridge::emit_event(
            &emitter,
            &format!("{TERMINAL_SPAWNED_PREFIX}{terminal_id}"),
            TerminalEvent {
                terminal_id: terminal_id.clone(),
                data: String::new(),
                seq: 0,
            },
        );

        // Named writer thread
        std::thread::Builder::new()
            .name(format!("pty-writer-{short_id}"))
            .spawn(move || {
                write_loop(writer, write_rx);
            })
            .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;

        // Named reader thread — emits per-terminal events
        let id_for_reader = terminal_id.clone();
        let terminals_ref = self.terminals.clone();
        let exits_ref = self.exits.clone();
        // The watch that notices a dev server announcing itself in this
        // terminal's output. Built here because this is where the owning
        // window is known; it probes and emits on threads of its own, so the
        // reader below never waits on a socket.
        let watch = ServiceWatch::new(emitter.clone(), owner_window, ServiceSource::Terminal);
        std::thread::Builder::new()
            .name(format!("pty-reader-{short_id}"))
            .spawn(move || {
                read_loop(
                    reader,
                    id_for_reader,
                    &emitter,
                    &terminals_ref,
                    &exits_ref,
                    &scrollback,
                    &watch,
                );
            })
            .map_err(|e| TerminalError::SpawnFailed(e.to_string()))?;

        Ok(terminal_id)
    }

    pub fn write(&self, terminal_id: &str, data: &[u8]) -> Result<(), TerminalError> {
        let terminals = self.terminals.lock().unwrap();
        let instance = terminals
            .get(terminal_id)
            .ok_or_else(|| TerminalError::NotFound(terminal_id.to_string()))?;
        instance
            .write_tx
            .send(data.to_vec())
            .map_err(|e| TerminalError::WriteFailed(e.to_string()))?;
        Ok(())
    }

    pub fn resize(&self, terminal_id: &str, cols: u16, rows: u16) -> Result<(), TerminalError> {
        let terminals = self.terminals.lock().unwrap();
        let instance = terminals
            .get(terminal_id)
            .ok_or_else(|| TerminalError::NotFound(terminal_id.to_string()))?;
        instance
            .master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::ResizeFailed(e.to_string()))?;
        Ok(())
    }

    /// Recent output of a live terminal, for a viewer attaching to a PTY that
    /// was spawned before it mounted.
    ///
    /// Never an error: "no such terminal" is the answer that tells the caller
    /// to spawn one instead, and a caller that has to distinguish that from a
    /// transport failure would have to parse the error string to do it. Note
    /// the map lock is taken only to find the instance — the buffer has its own,
    /// so a large scrollback is never copied while output is blocked.
    pub fn snapshot(&self, terminal_id: &str) -> TerminalSnapshot {
        let buffer = {
            let terminals = self.terminals.lock().unwrap();
            match terminals.get(terminal_id) {
                Some(instance) => instance.scrollback.clone(),
                None => {
                    return TerminalSnapshot {
                        alive: false,
                        data: String::new(),
                        seq: 0,
                    }
                }
            }
        };
        let (data, seq) = buffer
            .lock()
            .map(|s| s.read())
            .unwrap_or_else(|_| (String::new(), 0));
        TerminalSnapshot {
            alive: true,
            data,
            seq,
        }
    }

    /// Seq of a live terminal's last output chunk (0 before any); `None` when
    /// it is not live. The cheap check for whether output is still arriving.
    pub fn output_seq(&self, terminal_id: &str) -> Option<u64> {
        let buffer = self
            .terminals
            .lock()
            .unwrap()
            .get(terminal_id)?
            .scrollback
            .clone();
        let seq = buffer.lock().map(|s| s.seq).unwrap_or(0);
        Some(seq)
    }

    /// Output of a live terminal after `seq` (what scrollback still holds);
    /// `None` when it is not live.
    pub fn output_since(&self, terminal_id: &str, seq: u64) -> Option<String> {
        let buffer = self
            .terminals
            .lock()
            .unwrap()
            .get(terminal_id)?
            .scrollback
            .clone();
        let data = buffer.lock().map(|s| s.since(seq)).unwrap_or_default();
        Some(data)
    }

    /// Give a live terminal a new title. Script terminals keep theirs (their
    /// title is how a run finds the one it replaces), and no other terminal
    /// takes a script's title.
    pub fn rename(
        &self,
        terminal_id: &str,
        title: &str,
        emitter: &EventEmitter,
    ) -> Result<String, TerminalError> {
        let title = title.trim();
        if title.is_empty()
            || title.chars().count() > TERMINAL_TITLE_MAX_CHARS
            || title.chars().any(char::is_control)
        {
            return Err(TerminalError::InvalidTitle(format!(
                "a title is 1 to {TERMINAL_TITLE_MAX_CHARS} characters on one line"
            )));
        }
        use crate::workspace::scripts::Script;
        let reserved = |t: &str| [Script::Setup, Script::Run].iter().any(|s| s.title() == t);
        {
            let mut terminals = self.terminals.lock().unwrap();
            let instance = terminals
                .get_mut(terminal_id)
                .ok_or_else(|| TerminalError::NotFound(terminal_id.to_string()))?;
            if reserved(&instance.title) {
                return Err(TerminalError::InvalidTitle(
                    "a script's terminal keeps its title".to_string(),
                ));
            }
            if reserved(title) {
                return Err(TerminalError::InvalidTitle(format!(
                    "{title} is the title of a script's terminal"
                )));
            }
            instance.title = title.to_string();
        }
        crate::web::event_bridge::emit_event(
            emitter,
            &format!("{TERMINAL_RENAMED_PREFIX}{terminal_id}"),
            TerminalEvent {
                terminal_id: terminal_id.to_string(),
                data: String::new(),
                seq: 0,
            },
        );
        Ok(title.to_string())
    }

    pub fn kill(&self, terminal_id: &str) -> Result<(), TerminalError> {
        let mut instance = self
            .terminals
            .lock()
            .unwrap()
            .remove(terminal_id)
            .ok_or_else(|| TerminalError::NotFound(terminal_id.to_string()))?;
        terminate_terminal(&mut instance);
        Ok(())
    }

    /// THE liveness gate. Drops terminals whose child has exited and returns
    /// their ids so the caller can announce them.
    ///
    /// Every "is this terminal still running" question routes through here.
    /// A second copy of the `try_wait` logic is how a close confirmation ends
    /// up claiming three terminals will die while the kill that follows
    /// reports two.
    ///
    /// Reaped instances get their temp files removed. Dropping a
    /// `TerminalInstance` releases the PTY but not the credential store and
    /// helper script on disk — only [`terminate_terminal`] did that, and it is
    /// not on this path.
    fn reap_exited(
        terminals: &mut HashMap<String, TerminalInstance>,
        exits: &KnownExits,
    ) -> Vec<(String, Option<i32>)> {
        let mut exited: Vec<(String, Option<i32>)> = Vec::new();

        // Windows ConPTY may not always surface EOF promptly; reconcile exited
        // child processes here so frontend running-state can recover reliably.
        for (id, instance) in terminals.iter_mut() {
            match instance._child.try_wait() {
                Ok(Some(status)) => exited.push((id.clone(), exit_code_of(&status))),
                Ok(None) => {}
                Err(err) => {
                    tracing::error!(
                        "[TERM] failed to query child status for terminal {}: {}",
                        id,
                        err
                    );
                    exited.push((id.clone(), None));
                }
            }
        }

        let mut known = exits.lock().unwrap();
        for (terminal_id, code) in &exited {
            if let Some(mut instance) = terminals.remove(terminal_id) {
                cleanup_temp_files(&mut instance.temp_files);
            }
            known.insert(terminal_id.clone(), *code);
        }

        exited
    }

    pub fn list_with_exit_check(&self, emitter: Option<&EventEmitter>) -> Vec<TerminalInfo> {
        let mut terminals = self.terminals.lock().unwrap();
        let exited = Self::reap_exited(&mut terminals, &self.exits);

        let infos = terminals
            .iter()
            .map(|(id, inst)| TerminalInfo {
                id: id.clone(),
                title: inst.title.clone(),
                working_dir: inst.working_dir.clone(),
            })
            .collect();

        drop(terminals);

        if let Some(emitter) = emitter {
            for (terminal_id, code) in exited {
                emit_terminal_exit_event(emitter, &terminal_id, code);
            }
        }

        infos
    }

    /// How many of `owner_window_label`'s terminals are still running.
    ///
    /// Shares [`Self::reap_exited`] with `list_with_exit_check` so a finished
    /// build is never counted as work in progress — the close confirmation
    /// this feeds is ignored the moment it cries wolf.
    pub fn count_live_by_owner_window(
        &self,
        owner_window_label: &str,
        emitter: Option<&EventEmitter>,
    ) -> usize {
        let mut terminals = self.terminals.lock().unwrap();
        let exited = Self::reap_exited(&mut terminals, &self.exits);

        let live = terminals
            .values()
            .filter(|instance| instance.owner_window_label == owner_window_label)
            .count();

        drop(terminals);

        if let Some(emitter) = emitter {
            for (terminal_id, code) in exited {
                emit_terminal_exit_event(emitter, &terminal_id, code);
            }
        }

        live
    }

    /// Kill every terminal started inside any of `dirs` (one directory's path
    /// spellings, itself or any descendant) and return how many there were.
    /// Each terminal's reader thread announces its exit once the PTY closes.
    pub fn kill_under_dir(&self, dirs: &[&std::path::Path]) -> usize {
        let mut instances: Vec<TerminalInstance> = {
            let mut terminals = self.terminals.lock().unwrap();
            let ids: Vec<String> = terminals
                .iter()
                .filter(|(_, instance)| {
                    let wd = std::path::Path::new(&instance.working_dir);
                    dirs.iter().any(|dir| wd.starts_with(dir))
                })
                .map(|(id, _)| id.clone())
                .collect();
            ids.iter().filter_map(|id| terminals.remove(id)).collect()
        };
        let killed = instances.len();
        for instance in &mut instances {
            terminate_terminal(instance);
        }
        killed
    }

    pub fn kill_by_owner_window(&self, owner_window_label: &str) -> usize {
        let mut instances = {
            let mut terminals = self.terminals.lock().unwrap();
            let ids: Vec<String> = terminals
                .iter()
                .filter_map(|(id, instance)| {
                    if instance.owner_window_label == owner_window_label {
                        Some(id.clone())
                    } else {
                        None
                    }
                })
                .collect();

            let mut removed = Vec::with_capacity(ids.len());
            for id in ids {
                if let Some(instance) = terminals.remove(&id) {
                    removed.push(instance);
                }
            }
            removed
        };

        let killed = instances.len();
        for instance in &mut instances {
            terminate_terminal(instance);
        }
        killed
    }

    pub fn kill_all(&self) -> usize {
        let mut instances: Vec<TerminalInstance> = {
            let mut terminals = self.terminals.lock().unwrap();
            terminals.drain().map(|(_, inst)| inst).collect()
        };
        let killed = instances.len();
        for instance in &mut instances {
            terminate_terminal(instance);
        }
        tracing::info!("[TERM] kill_all killed_terminals={}", killed);
        killed
    }
}

fn terminate_terminal(instance: &mut TerminalInstance) {
    let _ = instance._child.kill();
    let _ = instance._child.wait();
    cleanup_temp_files(&mut instance.temp_files);
}

fn cleanup_temp_files(files: &mut Vec<std::path::PathBuf>) {
    for path in files.drain(..) {
        let _ = std::fs::remove_file(&path);
    }
}

fn write_loop(mut writer: Box<dyn Write + Send>, rx: mpsc::Receiver<Vec<u8>>) {
    while let Ok(data) = rx.recv() {
        if writer.write_all(&data).is_err() {
            break;
        }
        while let Ok(more) = rx.try_recv() {
            if writer.write_all(&more).is_err() {
                return;
            }
        }
        if writer.flush().is_err() {
            break;
        }
    }
}

fn read_loop(
    mut reader: Box<dyn Read + Send>,
    terminal_id: String,
    emitter: &EventEmitter,
    terminals: &Arc<Mutex<HashMap<String, TerminalInstance>>>,
    exits: &KnownExits,
    scrollback: &Arc<Mutex<Scrollback>>,
    watch: &ServiceWatch,
) {
    let output_event = format!("terminal://output/{}", terminal_id);
    let mut buf = [0u8; 8192];
    // Thread-confined, so the carry buffer and the rate limit need no lock.
    let mut services = ServiceScanner::new();

    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let data = String::from_utf8_lossy(&buf[..n]).to_string();
                // Record BEFORE emitting, and take the seq from the same
                // critical section: a snapshot read concurrent with this chunk
                // either sees it (and reports a seq at least this high) or does
                // not (and reports one below it). Either way the receiving
                // client can tell overlap from new output — see `TerminalEvent`.
                // A poisoned lock is not fatal here: the buffer is an
                // optimisation, so fall back to an un-deduplicable seq of 0
                // rather than killing the reader thread and the terminal with it.
                let seq = scrollback
                    .lock()
                    .map(|mut s| s.append(&data))
                    .unwrap_or_default();
                // Before the emit, not after: this is the only place a
                // terminal's output passes through in one piece, and a viewer
                // that is not mounted (the mobile drawer, a canvas card on
                // another route) never sees it at all.
                watch.feed(&mut services, &data, &terminal_id);
                let event = TerminalEvent {
                    terminal_id: terminal_id.clone(),
                    data,
                    seq,
                };
                crate::web::event_bridge::emit_event(emitter, &output_event, event.clone());
            }
            Err(_) => break,
        }
    }

    // Terminal exited — remove from map and clean up temp files. Still in
    // the map, its child's status is read here; otherwise a reap saw it end,
    // or a kill ended it (no code).
    let instance = terminals.lock().unwrap().remove(&terminal_id);
    let code = match instance {
        Some(mut instance) => {
            cleanup_temp_files(&mut instance.temp_files);
            wait_for_exit(instance._child.as_mut())
        }
        None => exits.lock().unwrap().remove(&terminal_id).flatten(),
    };

    emit_terminal_exit_event(emitter, &terminal_id, code);
}

/// A closed PTY's child status, read within [`EXIT_STATUS_WAIT`]; `None`
/// when it does not say in time or was ended by a signal.
fn wait_for_exit(child: &mut (dyn portable_pty::Child + Send)) -> Option<i32> {
    let deadline = std::time::Instant::now() + EXIT_STATUS_WAIT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return exit_code_of(&status),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            _ => return None,
        }
    }
}

/// The code a process exited with; `None` when a signal ended it. portable-pty
/// 0.8 has no accessor for the signal and only tells it in its text, which
/// `exit_code_of_reads_portable_ptys_text` pins. A Windows NTSTATUS above
/// `i32::MAX` keeps its bits, as a negative code.
fn exit_code_of(status: &portable_pty::ExitStatus) -> Option<i32> {
    if !status.success() && status.to_string().starts_with("Terminated by") {
        return None;
    }
    Some(status.exit_code() as i32)
}

fn emit_terminal_exit_event(emitter: &EventEmitter, terminal_id: &str, exit_code: Option<i32>) {
    let exit_event = format!("terminal://exit/{}", terminal_id);
    crate::web::event_bridge::emit_event(
        emitter,
        &exit_event,
        serde_json::json!({
            "terminal_id": terminal_id,
            "data": "",
            "seq": 0,
            "exit_code": exit_code,
        }),
    );
}

/// Build a thread-name-safe short prefix from a caller-supplied `terminal_id`.
///
/// `terminal_id` arrives from the frontend (Tauri/web spawn paths) and is not
/// guaranteed to be ASCII, at least 8 bytes long, or free of NUL bytes. Naive
/// `&terminal_id[..8]` panics on a short id or a multibyte char straddling
/// byte 8, and `std::thread::Builder::spawn` panics if the resulting thread
/// name contains an interior NUL. Take the first 8 Unicode scalar values
/// (boundary- and length-safe) and replace NUL with `_`.
fn thread_name_prefix(terminal_id: &str) -> String {
    terminal_id
        .chars()
        .take(8)
        .map(|c| if c == '\0' { '_' } else { c })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{append_gh_path, thread_name_prefix, CommandBuilder, Scrollback};
    #[cfg(not(target_os = "windows"))]
    use super::{Arc, EventEmitter, SpawnOptions, TerminalManager};

    const LIMIT: usize = 64 * 1024;

    #[cfg(unix)]
    #[test]
    fn a_terminals_path_ends_with_the_shipped_gh() {
        let mut cmd = CommandBuilder::new("sh");
        cmd.env("PATH", "/opt/homebrew/bin:/usr/bin");
        append_gh_path(&mut cmd, Some(std::path::Path::new("/data/bin")));
        assert_eq!(
            cmd.get_env("PATH").unwrap(),
            "/opt/homebrew/bin:/usr/bin:/data/bin"
        );
    }

    #[test]
    fn a_terminals_path_is_untouched_without_a_shipped_gh() {
        let mut cmd = CommandBuilder::new("sh");
        cmd.env("PATH", "/usr/bin");
        append_gh_path(&mut cmd, None);
        assert_eq!(cmd.get_env("PATH").unwrap(), "/usr/bin");
    }

    #[test]
    fn scrollback_since_returns_only_newer_chunks() {
        let mut buffer = Scrollback::default();
        buffer.append("a");
        let seq = buffer.append("b");
        buffer.append("c");
        buffer.append("d");
        assert_eq!(buffer.since(seq), "cd");
        assert_eq!(buffer.since(0), "abcd");
        assert_eq!(buffer.since(buffer.seq), "");
    }

    #[test]
    fn scrollback_seq_counts_every_chunk_and_never_rewinds() {
        // The seq is what a re-attaching client uses to tell "already in the
        // snapshot" from "arrived after it". A repeated or reset value would
        // make the replay either double-print or swallow output.
        let mut buffer = Scrollback::default();
        assert_eq!(buffer.append("a"), 1);
        assert_eq!(buffer.append("b"), 2);
        assert_eq!(buffer.read(), ("ab".to_string(), 2));
    }

    #[test]
    fn scrollback_evicts_whole_chunks_and_keeps_counting() {
        // Whole chunks, never a character slice: the buffer holds raw terminal
        // bytes, and cutting one mid-escape paints the replay with whatever the
        // truncated tail happens to mean.
        let mut buffer = Scrollback::default();
        let chunk = "x".repeat(LIMIT / 2 + 1);
        buffer.append_within(&chunk, LIMIT);
        buffer.append_within(&chunk, LIMIT);
        let seq = buffer.append_within("tail", LIMIT);
        let (data, read_seq) = buffer.read();
        assert_eq!(read_seq, seq, "eviction must not rewind the cursor");
        assert!(data.ends_with("tail"));
        assert!(data.len() <= LIMIT, "kept {} bytes", data.len());
    }

    #[test]
    fn scrollback_keeps_the_last_chunk_even_when_it_alone_is_too_big() {
        // A single chunk over the cap must not evict itself into an empty
        // buffer — the newest output is the part worth keeping.
        let mut buffer = Scrollback::default();
        let huge = "y".repeat(LIMIT * 2);
        buffer.append_within(&huge, LIMIT);
        let (data, seq) = buffer.read();
        assert_eq!(seq, 1);
        assert_eq!(data.len(), huge.len());
    }

    #[test]
    fn scrollback_counts_bytes_not_characters() {
        // The setting is in bytes, so wide characters count for what they
        // weigh: 3 bytes each here, over a limit 2 characters would fit.
        let mut buffer = Scrollback::default();
        buffer.append_within("€€", 8);
        buffer.append_within("€€", 8);
        assert_eq!(buffer.read().0, "€€");
    }

    #[test]
    fn exit_code_of_reads_portable_ptys_text() {
        use portable_pty::ExitStatus;
        assert_eq!(super::exit_code_of(&ExitStatus::with_exit_code(0)), Some(0));
        assert_eq!(super::exit_code_of(&ExitStatus::with_exit_code(3)), Some(3));
        // The text a signal leaves: if portable-pty changes it, this fails rather than codes going wrong.
        let killed = ExitStatus::with_signal("Killed: 9");
        assert!(killed.to_string().starts_with("Terminated by"), "{killed}");
        assert_eq!(super::exit_code_of(&killed), None);
        // A Windows NTSTATUS (STATUS_CONTROL_C_EXIT) keeps its bits.
        assert_eq!(
            super::exit_code_of(&ExitStatus::with_exit_code(0xC000_013A)),
            Some(0xC000_013A_u32 as i32)
        );
    }

    #[test]
    fn a_missing_terminal_reports_not_alive_rather_than_failing() {
        // "No such terminal" is the answer that tells a caller to spawn one;
        // an error would force it to parse a string to tell that apart from a
        // transport failure.
        let manager = super::TerminalManager::new();
        let snapshot = manager.snapshot("nope");
        assert!(!snapshot.alive);
        assert!(snapshot.data.is_empty());
        assert_eq!(snapshot.seq, 0);
    }

    #[test]
    fn keeps_short_ascii_id() {
        assert_eq!(thread_name_prefix("abc"), "abc");
        assert_eq!(thread_name_prefix(""), "");
    }

    #[test]
    fn truncates_to_first_eight_chars() {
        assert_eq!(thread_name_prefix("0123456789"), "01234567");
    }

    #[test]
    fn is_char_boundary_safe() {
        // '密' occupies bytes 7..10, so `&s[..8]` would slice inside it and
        // panic; taking 8 scalar values keeps the whole char.
        assert_eq!(thread_name_prefix("abcdefg密钥"), "abcdefg密");
    }

    #[test]
    fn sanitizes_interior_nul_so_thread_spawns() {
        assert_eq!(thread_name_prefix("ab\0cd"), "ab_cd");
        // The result must be usable as a real thread name without panicking.
        std::thread::Builder::new()
            .name(thread_name_prefix("ab\0cdefghij"))
            .spawn(|| {})
            .expect("spawn with sanitized name")
            .join()
            .expect("join");
    }

    /// Every `terminal://exit/<id>` payload seen until `count` arrived, or 10s.
    #[cfg(not(target_os = "windows"))]
    async fn exit_codes(
        events: &mut tokio::sync::broadcast::Receiver<crate::web::event_bridge::WebEvent>,
        id: &str,
        count: usize,
    ) -> Vec<serde_json::Value> {
        let channel = format!("terminal://exit/{id}");
        let mut seen = Vec::new();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while seen.len() < count {
                let event = events.recv().await.expect("event bus");
                if event.channel == channel {
                    seen.push(event.payload["exit_code"].clone());
                }
            }
        })
        .await;
        seen
    }

    #[cfg(not(target_os = "windows"))]
    fn spawn_sh(
        manager: &TerminalManager,
        emitter: EventEmitter,
        id: &str,
        command: &str,
        title: Option<&str>,
    ) {
        manager
            .spawn_with_id(
                SpawnOptions {
                    terminal_id: id.to_string(),
                    working_dir: std::env::temp_dir().to_string_lossy().to_string(),
                    owner_window_label: "main".to_string(),
                    shell: Some("/bin/sh".to_string()),
                    initial_command: Some(command.to_string()),
                    extra_env: None,
                    temp_files: vec![],
                    title: title.map(str::to_string),
                },
                emitter,
            )
            .expect("spawn");
    }

    /// A reap that sees the child end first and the reader that announces it
    /// after both say the same code: a replayed exit never turns 3 into null.
    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn a_reaped_and_a_read_exit_carry_the_same_code() {
        use crate::web::event_bridge::WebEventBroadcaster;

        let broadcaster = Arc::new(WebEventBroadcaster::new());
        let mut events = broadcaster.subscribe();
        let emitter = EventEmitter::test_web_only(broadcaster);
        let manager = TerminalManager::new();
        // Holds the PTY open a moment after the shell ends, so a reap can see
        // the exit before the reader does.
        spawn_sh(
            &manager,
            emitter.clone(),
            "exit-3",
            "(sleep 1 &) ; exit 3",
            None,
        );
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while manager.snapshot("exit-3").alive && std::time::Instant::now() < deadline {
            manager.list_with_exit_check(Some(&emitter));
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let codes = exit_codes(&mut events, "exit-3", 2).await;
        assert!(!codes.is_empty(), "no exit announced");
        assert!(codes.iter().all(|c| c == 3), "{codes:?}");
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn a_killed_terminal_exits_with_no_code() {
        use crate::web::event_bridge::WebEventBroadcaster;

        let broadcaster = Arc::new(WebEventBroadcaster::new());
        let mut events = broadcaster.subscribe();
        let emitter = EventEmitter::test_web_only(broadcaster);
        let manager = TerminalManager::new();
        spawn_sh(&manager, emitter, "killed", "sleep 30", None);
        manager.kill("killed").expect("kill");
        let codes = exit_codes(&mut events, "killed", 1).await;
        assert_eq!(codes, vec![serde_json::Value::Null]);
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn a_scripts_terminal_keeps_its_title() {
        use crate::web::event_bridge::WebEventBroadcaster;

        let emitter = EventEmitter::test_web_only(Arc::new(WebEventBroadcaster::new()));
        let manager = TerminalManager::new();
        spawn_sh(&manager, emitter.clone(), "run", "sleep 30", Some("Run"));
        assert!(manager.rename("run", "dev", &emitter).is_err());
        spawn_sh(&manager, emitter.clone(), "shell", "sleep 30", None);
        assert_eq!(manager.rename("shell", " dev ", &emitter).unwrap(), "dev");
        let titles: Vec<String> = manager
            .list_with_exit_check(None)
            .into_iter()
            .map(|t| t.title)
            .collect();
        assert!(titles.contains(&"dev".to_string()) && titles.contains(&"Run".to_string()));
        manager.kill_all();
    }

    /// The whole local-server path over a REAL pty: a real shell prints a real
    /// banner, the watch reads it out of the output stream, connects to the
    /// socket, and the frontend's event arrives naming the window that owns
    /// the terminal.
    ///
    /// The pieces have unit tests of their own; what only an end-to-end run
    /// can show is that the watch is wired into the reader at all, and that a
    /// banner survives a real PTY (its line endings, its echo, its shell).
    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn a_server_announced_in_a_terminal_reaches_the_frontend() {
        use crate::browser::types::SERVICE_DETECTED_EVENT;
        use crate::web::event_bridge::WebEventBroadcaster;
        use std::time::Duration;

        // Something really listening, so the probe has something to find.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().unwrap().port();

        let broadcaster = Arc::new(WebEventBroadcaster::new());
        // Subscribed before the spawn: the broadcaster drops what it sends
        // with no receivers, and a shell prints fast.
        let mut events = broadcaster.subscribe();
        let emitter = EventEmitter::test_web_only(broadcaster);

        let manager = TerminalManager::new();
        manager
            .spawn_with_id(
                SpawnOptions {
                    terminal_id: "svc-e2e".to_string(),
                    working_dir: std::env::temp_dir().to_string_lossy().to_string(),
                    owner_window_label: "main".to_string(),
                    shell: Some("/bin/sh".to_string()),
                    initial_command: Some(format!(
                        "printf '  ➜  Local:   http://127.0.0.1:{port}/\\n'"
                    )),
                    extra_env: None,
                    temp_files: vec![],
                    title: None,
                },
                emitter,
            )
            .expect("spawn");

        let detected = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                let event = events.recv().await.expect("event bus");
                if event.channel == SERVICE_DETECTED_EVENT {
                    return event;
                }
            }
        })
        .await
        .expect("the service event");

        let payload = detected.payload;
        assert_eq!(payload["origin"], format!("http://127.0.0.1:{port}"));
        assert_eq!(payload["url"], format!("http://127.0.0.1:{port}/"));
        assert_eq!(payload["authority"], format!("127.0.0.1:{port}"));
        assert_eq!(payload["ownerWindow"], "main");
        assert_eq!(payload["source"], "terminal");
        assert_eq!(payload["terminalId"], "svc-e2e");

        let _ = manager.kill("svc-e2e");
    }
}
