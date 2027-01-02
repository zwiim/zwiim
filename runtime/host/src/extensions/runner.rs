//! Runs extensions that are programs: one process for an extension in a worktree, started by the first thing asked of it
//! and stopped when nothing was for a while. It runs in the connectors' sandbox, with less: it may read the extension and
//! the worktree, and can write nothing there, reach no network and start no program. It is handed a text and gives back
//! another; what is done with that is not its to say.
//!
//! What runs is `runner.mjs`, which loads the extension's own code.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::connectors::local::seatbelt;
use crate::connectors::local::{
    Child, Launch, LaunchError, LaunchSpec, RuntimeKind, RuntimeState, Runtimes,
};

const SCRIPT: &str = include_str!("runner.mjs");
/// The most its answer may hold.
const MAX_ANSWER: u64 = 32 * 1024 * 1024;
/// The most of its reason for failing that is passed on, in characters.
const MAX_WHY: usize = 300;

#[derive(Clone, Copy)]
pub(super) struct Limits {
    /// For starting and the first answer, and for each one after.
    pub first: Duration,
    pub next: Duration,
    /// How long it stays when nothing is asked of it.
    pub idle: Duration,
    pub memory: u64,
    /// How many run at once.
    pub running: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            first: Duration::from_secs(30),
            next: Duration::from_secs(10),
            idle: Duration::from_secs(5 * 60),
            memory: 512 * 1024 * 1024,
            running: 2,
        }
    }
}
/// How often its memory is looked at, and whether it is still needed.
const CHECK_EVERY: Duration = Duration::from_millis(500);

#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error("can't run here: {0}")]
    Unsupported(#[from] seatbelt::Unsupported),
    #[error("needs {0}")]
    NoNode(String),
    #[error("took too long and was stopped")]
    Slow,
    #[error("used too much memory and was stopped")]
    Memory,
    /// It ended, or answered with something else than an answer.
    #[error("stopped working: {0}")]
    Broken(String),
}

/// A file to set out, as it is typed.
#[derive(Clone, Debug, Serialize)]
pub struct Request {
    /// Absolute.
    pub path: PathBuf,
    /// VS Code's id.
    pub language: String,
    pub text: String,
    /// From where to where, counted as JavaScript counts; the whole file when none.
    pub range: Option<(u32, u32)>,
}

/// The formatter that did it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct By {
    pub version: Option<String>,
    /// The one installed in the worktree.
    pub own: bool,
    /// The project names one of its own, which is not installed.
    pub wanted: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum Formatted {
    /// `text` is all of the file, the same when there was nothing to do.
    Formatted { text: String, by: By },
    /// The project tells the formatter to leave this file alone.
    Ignored { by: By },
    Failed {
        why: String,
        /// The line of the file it is about, from 1.
        line: Option<u32>,
        by: Option<By>,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Answer {
    Ready {
        #[allow(dead_code)]
        ready: bool,
    },
    Done(Formatted),
    /// The project's code is another than the one it loaded.
    Stale {
        #[allow(dead_code)]
        outcome: String,
    },
}

/// A running extension. Dropping it kills it.
struct Process {
    child: Child,
    answers: BufReader<ChildStdout>,
    ask: ChildStdin,
    /// Its home: the one place it may write.
    _home: tempfile::TempDir,
    _permit: OwnedSemaphorePermit,
}

impl Process {
    async fn start(
        of: &Runners,
        permit: OwnedSemaphorePermit,
        dir: &Path,
        root: &Path,
    ) -> Result<Self, RunError> {
        let node = match of.runtimes.state(RuntimeKind::Node).await {
            RuntimeState::Ready(node) => node,
            _ => return Err(RunError::NoNode(RuntimeKind::Node.need().into())),
        };
        let broken = |e: std::io::Error| RunError::Broken(e.to_string());
        let home = tempfile::Builder::new()
            .prefix("zwiim-extension-")
            .tempdir()
            .map_err(broken)?;
        // The sandbox goes by where things really are.
        let at = zwiim_platform::paths::resolve(home.path()).map_err(broken)?;
        let [dir, root] = [dir, root].map(|p| zwiim_platform::paths::resolve(&p));
        let (dir, root) = (dir.map_err(broken)?, root.map_err(broken)?);
        let text = |p: &Path| p.to_string_lossy().into_owned();
        let spec = LaunchSpec {
            program: node.bin.clone(),
            args: [
                // Half the memory for a format that is a little slower.
                "--optimize-for-size",
                "--input-type=module",
                "--eval",
                SCRIPT,
                "--",
            ]
            .map(String::from)
            .into_iter()
            .chain([text(&dir), text(&root)])
            .collect(),
            cwd: at.clone(),
            read: vec![node.root],
            read_write: vec![at.clone()],
            read_only_folders: vec![dir, root],
            proxy_port: None,
            env: [
                ("HOME", text(&at)),
                ("TMPDIR", text(&at)),
                ("PATH", String::new()),
                ("LANG", "en_US.UTF-8".into()),
            ]
            .map(|(name, value)| (name.to_string(), value))
            .to_vec(),
            allow_subprocesses: false,
        };
        let mut child = of.launcher.launch(&spec).map_err(|e| match e {
            LaunchError::Unsupported(why) => RunError::Unsupported(why),
            e => RunError::Broken(e.to_string()),
        })?;
        let (answers, ask) = child.stdio();
        let mut process = Self {
            child,
            answers: BufReader::new(answers),
            ask,
            _home: home,
            _permit: permit,
        };
        match process.answer(of.limits.first, of.limits.memory).await? {
            Answer::Ready { .. } => Ok(process),
            _ => Err(RunError::Broken("it answered before it was asked".into())),
        }
    }

    async fn request(
        &mut self,
        request: &Request,
        within: Duration,
        memory: u64,
    ) -> Result<Answer, RunError> {
        let mut line = serde_json::to_vec(request).map_err(|e| RunError::Broken(e.to_string()))?;
        line.push(b'\n');
        // Written while the answer is waited for: one that reads nothing would hold this up for good.
        let Self {
            ask,
            answers,
            child,
            ..
        } = self;
        let write = async {
            let _ = ask.write_all(&line).await;
            std::future::pending::<()>().await
        };
        tokio::select! {
            answer = read(answers, child, within, memory) => answer,
            () = write => unreachable!("it waits for good"),
        }
    }

    async fn answer(&mut self, within: Duration, memory: u64) -> Result<Answer, RunError> {
        read(&mut self.answers, &self.child, within, memory).await
    }
}

/// The next answer, unless it takes longer than `within` or the process grows past `memory`.
async fn read(
    answers: &mut BufReader<ChildStdout>,
    child: &Child,
    within: Duration,
    memory: u64,
) -> Result<Answer, RunError> {
    let mut line = Vec::new();
    let mut limited = answers.take(MAX_ANSWER);
    let next = limited.read_until(b'\n', &mut line);
    let grown = async {
        let mut tick = tokio::time::interval(CHECK_EVERY);
        loop {
            tick.tick().await;
            if child.rss_bytes().is_some_and(|used| used > memory) {
                return;
            }
        }
    };
    tokio::select! {
        read = next => read.map_err(|e| RunError::Broken(e.to_string()))?,
        () = grown => return Err(RunError::Memory),
        () = tokio::time::sleep(within) => return Err(RunError::Slow),
    };
    if line.is_empty() {
        // Its last words are written by another task.
        tokio::time::sleep(Duration::from_millis(100)).await;
        return Err(RunError::Broken(child.stderr_tail()));
    }
    serde_json::from_slice(&line).map_err(|e| RunError::Broken(e.to_string()))
}

/// An extension in a worktree: its process, when one runs. The process is out of here while it is at a request, and comes
/// back only with its whole answer: when the request is given up, it goes with it, and what it still says is nobody's.
struct Slot {
    id: String,
    root: PathBuf,
    process: tokio::sync::Mutex<Option<Process>>,
    used: Mutex<Instant>,
}

impl Slot {
    fn used(&self) -> Instant {
        *self.used.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn touch(&self) {
        *self.used.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
    }
}

/// Those that may be used. One that is stopped is taken out first: nobody starts a process in it after that.
type Slots = Arc<Mutex<Vec<Arc<Slot>>>>;

fn lock(slots: &Slots) -> std::sync::MutexGuard<'_, Vec<Arc<Slot>>> {
    slots.lock().unwrap_or_else(PoisonError::into_inner)
}

fn is_listed(slots: &Slots, slot: &Arc<Slot>) -> bool {
    lock(slots).iter().any(|s| Arc::ptr_eq(s, slot))
}

pub(super) struct Runners {
    slots: Slots,
    /// One for each process there may be.
    permits: Arc<Semaphore>,
    launcher: Arc<dyn Launch>,
    runtimes: Arc<Runtimes>,
    limits: Limits,
}

impl Runners {
    pub fn new(launcher: Arc<dyn Launch>, runtimes: Arc<Runtimes>, limits: Limits) -> Self {
        Self {
            slots: Slots::default(),
            permits: Arc::new(Semaphore::new(limits.running)),
            launcher,
            runtimes,
            limits,
        }
    }

    fn slot(&self, id: &str, root: &Path) -> Arc<Slot> {
        let mut slots = lock(&self.slots);
        if let Some(slot) = slots.iter().find(|s| s.id == id && s.root == root) {
            slot.touch();
            return slot.clone();
        }
        let slot = Arc::new(Slot {
            id: id.into(),
            root: root.into(),
            process: Default::default(),
            used: Mutex::new(Instant::now()),
        });
        slots.push(slot.clone());
        tokio::spawn(watch(self.slots.clone(), slot.clone(), self.limits));
        slot
    }

    /// Leave for one more process. With none left, the one unused longest is stopped; while all are at work, the first to be
    /// done is.
    async fn permit(&self) -> OwnedSemaphorePermit {
        loop {
            if let Ok(permit) = self.permits.clone().try_acquire_owned() {
                return permit;
            }
            let mut slots = lock(&self.slots).clone();
            slots.sort_by_key(|s| s.used());
            let stopped = slots
                .iter()
                .find_map(|s| s.process.try_lock().ok().and_then(|mut p| p.take()));
            if stopped.is_none() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }

    /// Has extension `id`, which is in `dir`, set out a file of the worktree at `root`.
    pub async fn format(
        &self,
        id: &str,
        dir: &Path,
        root: &Path,
        request: &Request,
    ) -> Result<Formatted, RunError> {
        let mut again = true;
        loop {
            let slot = self.slot(id, root);
            // One at a time: a second request waits for the first.
            let mut place = slot.process.lock().await;
            if !is_listed(&self.slots, &slot) {
                continue;
            }
            let (mut process, within) = match place.take() {
                Some(process) => (process, self.limits.next),
                None => {
                    let permit = self.permit().await;
                    let started = Process::start(self, permit, dir, root).await?;
                    (started, self.limits.first)
                }
            };
            let answer = process.request(request, within, self.limits.memory).await?;
            slot.touch();
            match answer {
                Answer::Done(done) => {
                    *place = Some(process);
                    return Ok(short(done));
                }
                // A fresh one loads the project's code as it is now.
                Answer::Stale { .. } if again => again = false,
                _ => return Err(RunError::Broken("it answered something else".into())),
            }
        }
    }

    /// Stops extension `id` wherever it runs; one at a request, after that.
    pub fn stop(&self, id: &str) {
        let mut slots = lock(&self.slots);
        let (gone, left): (Vec<_>, _) = std::mem::take(&mut *slots)
            .into_iter()
            .partition(|s| s.id == id);
        *slots = left;
        for slot in gone {
            tokio::spawn(async move { slot.process.lock().await.take() });
        }
    }

    #[cfg(test)]
    pub fn running(&self) -> usize {
        lock(&self.slots).len()
    }

    #[cfg(test)]
    pub fn alive(&self) -> usize {
        self.limits.running - self.permits.available_permits()
    }
}

/// Stops the slot's process once nothing was asked of it for long enough, or when it grows past what it may have between
/// two requests: a project's code can go on after its answer.
async fn watch(slots: Slots, slot: Arc<Slot>, limits: Limits) {
    loop {
        tokio::time::sleep(CHECK_EVERY).await;
        if !is_listed(&slots, &slot) {
            return;
        }
        // At a request it is watched there.
        let Ok(mut process) = slot.process.try_lock() else {
            continue;
        };
        if slot.used().elapsed() >= limits.idle {
            lock(&slots).retain(|s| !Arc::ptr_eq(s, &slot));
            *process = None;
            return;
        }
        if process
            .as_ref()
            .is_some_and(|p| p.child.rss_bytes().is_some_and(|used| used > limits.memory))
        {
            *process = None;
        }
    }
}

/// A reason is shown to a person, and can hold anything.
fn short(mut done: Formatted) -> Formatted {
    if let Formatted::Failed { why, .. } = &mut done {
        *why = why.chars().take(MAX_WHY).collect();
    }
    done
}

#[cfg(all(test, target_os = "macos"))]
mod tests;
