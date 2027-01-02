//! Extensions: small helpers for the code a person types in the Editor, made for VS Code and used here unchanged. Agents
//! do not use them (their tools are connectors). A person adds them from a list of ours ([`catalog`]); the Host keeps them
//! for every device that reaches it.
//!
//! Snippets are data: no code of theirs runs. A formatter is a program, and runs in a sandbox ([`runner`]).

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use sea_orm::DatabaseConnection;
use serde::Serialize;
use tokio::sync::watch;

use crate::adapters::install::Fetch;
use crate::connectors::local::{seatbelt, Runtimes, Seatbelt};
use crate::db::error::DbError;
use crate::db::service::app_metadata_service;

pub mod catalog;
mod install;
pub mod runner;
mod snippets;
#[cfg(test)]
pub(crate) mod tests;

use catalog::{Entry, Kind};
use runner::{Formatted, Request, RunError, Runners};
pub use snippets::Snippet;

/// The most an extension may take on disk.
const MAX_UNPACKED: u64 = 100 * 1024 * 1024;
/// The ids of those turned off, as a JSON list: one that is added is on until then.
const OFF_KEY: &str = "zwiim.extensions.off";
const NEEDS_A_MAC: &str = "Needs a Mac";

#[derive(Debug, thiserror::Error)]
pub enum ExtensionError {
    /// Not in the list, or not added where it has to be.
    #[error("There is no such extension")]
    Unknown,
    #[error("The extension store can't be reached. Check your connection and try again.")]
    Offline,
    #[error("The extension couldn't be downloaded: {0}")]
    Download(String),
    /// The store serves another file than the one we tried.
    #[error("The download isn't the file Zwiim knows, so it wasn't opened.")]
    Changed,
    #[error("The extension can't be read: {0}")]
    Unreadable(String),
    #[error("The extension couldn't be saved: {0}")]
    Disk(String),
    /// None that is on takes files of this language.
    #[error("No formatter is on for this language")]
    NoFormatter,
    #[error("{0} couldn't format: it {1}")]
    Run(String, RunError),
    #[error(transparent)]
    Db(#[from] DbError),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Available,
    On,
    Off,
}

/// An extension of the list, and how it stands here.
#[derive(Clone, Debug, Serialize)]
pub struct Listed {
    pub extension_id: String,
    pub name: String,
    pub description: String,
    pub kind: Kind,
    pub state: State,
    /// It is being downloaded, to be added or for a newer version; `state` is as it was until then.
    pub busy: bool,
    /// The one that is here; before it is added, the one that would be.
    pub version: String,
    /// The version adding it again would bring; null when that is the one here.
    pub update: Option<String>,
    pub size: u64,
    pub license: String,
    pub page: String,
    pub languages: Vec<String>,
    pub line_languages: Vec<String>,
    /// Why it can't run on this computer; null when it can.
    pub unsupported: Option<String>,
}

/// The snippets of one extension.
#[derive(Clone, Debug, Serialize)]
pub struct Pack {
    pub extension_id: String,
    pub name: String,
    pub snippets: Vec<Snippet>,
}

/// Where the Host keeps them, under its data folder.
pub fn root(data_dir: &Path) -> PathBuf {
    data_dir.join("extensions")
}

pub struct Extensions {
    root: PathBuf,
    db: DatabaseConnection,
    entries: Vec<Entry>,
    fetch: Arc<dyn Fetch>,
    /// Held over every change, so two never meet.
    changing: tokio::sync::Mutex<()>,
    adding: Mutex<BTreeSet<String>>,
    changes: watch::Sender<u64>,
    runners: Runners,
}

/// What a formatter made of a file, and its name.
#[derive(Clone, Debug, Serialize)]
pub struct Done {
    pub extension_id: String,
    pub name: String,
    #[serde(flatten)]
    pub formatted: Formatted,
}

/// An extension is being added until this is dropped, however that ends.
struct Adding<'a>(&'a Extensions, String);

impl Drop for Adding<'_> {
    fn drop(&mut self) {
        self.0
            .adding
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&self.1);
        self.0.changed();
    }
}

impl Extensions {
    /// Those in `root`, a folder of the Host's own.
    pub fn new(root: PathBuf, db: DatabaseConnection) -> Self {
        let entries = catalog::entries().to_vec();
        let largest = entries.iter().map(|e| e.size).max().unwrap_or_default();
        let fetch = Arc::new(crate::adapters::HttpFetch::up_to(largest));
        let runners = Runners::new(
            Arc::new(Seatbelt),
            Arc::new(Runtimes::of_this_computer()),
            Default::default(),
        );
        Self::with(root, db, entries, fetch, runners)
    }

    fn with(
        root: PathBuf,
        db: DatabaseConnection,
        entries: Vec<Entry>,
        fetch: Arc<dyn Fetch>,
        runners: Runners,
    ) -> Self {
        Self {
            root,
            db,
            entries,
            fetch,
            changing: Default::default(),
            adding: Default::default(),
            changes: watch::channel(0).0,
            runners,
        }
    }

    /// Moves whenever [`Extensions::list`] may have.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    fn changed(&self) {
        self.changes.send_modify(|n| *n += 1);
    }

    fn entry(&self, id: &str) -> Result<&Entry, ExtensionError> {
        self.entries
            .iter()
            .find(|e| e.id == id)
            .ok_or(ExtensionError::Unknown)
    }

    fn version_here(&self, entry: &Entry) -> Option<String> {
        install::installed(&self.root.join(&entry.id))
    }

    async fn off(&self) -> Result<BTreeSet<String>, ExtensionError> {
        let value = app_metadata_service::get_value(&self.db, OFF_KEY).await?;
        Ok(value
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    async fn turn(&self, id: &str, on: bool) -> Result<(), ExtensionError> {
        let mut off = self.off().await?;
        let moved = if on {
            off.remove(id)
        } else {
            off.insert(id.to_string())
        };
        if moved {
            let value = serde_json::to_string(&off).expect("a list of ids");
            app_metadata_service::upsert_value(&self.db, OFF_KEY, &value).await?;
        }
        Ok(())
    }

    pub async fn list(&self) -> Result<Vec<Listed>, ExtensionError> {
        let off = self.off().await?;
        let adding = self
            .adding
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        Ok(self
            .entries
            .iter()
            .map(|e| {
                let here = self.version_here(e);
                let state = match &here {
                    None => State::Available,
                    Some(_) if off.contains(&e.id) => State::Off,
                    Some(_) => State::On,
                };
                Listed {
                    extension_id: e.id.clone(),
                    name: e.name.clone(),
                    description: e.description.clone(),
                    kind: e.kind,
                    state,
                    busy: adding.contains(&e.id),
                    update: here
                        .as_ref()
                        .filter(|v| **v != e.version)
                        .map(|_| e.version.clone()),
                    version: here.unwrap_or_else(|| e.version.clone()),
                    size: e.size,
                    license: e.license.clone(),
                    page: e.page(),
                    languages: e.languages.clone(),
                    line_languages: e.line_languages.clone(),
                    unsupported: (e.kind == Kind::Formatter)
                        .then(|| seatbelt::supported().err().map(|_| NEEDS_A_MAC.into()))
                        .flatten(),
                }
            })
            .collect())
    }

    /// Adds an extension, on, or brings one that is here to the list's version, on or off as it was.
    pub async fn add(&self, id: &str) -> Result<(), ExtensionError> {
        let entry = self.entry(id)?;
        let _changing = self.changing.lock().await;
        if self.version_here(entry).as_ref() == Some(&entry.version) {
            return Ok(());
        }
        self.adding
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(entry.id.clone());
        let _adding = Adding(self, entry.id.clone());
        self.changed();
        install::install(&self.root, entry, &*self.fetch).await?;
        // One that runs is the version before.
        self.runners.stop(id);
        Ok(())
    }

    pub async fn remove(&self, id: &str) -> Result<(), ExtensionError> {
        let entry = self.entry(id)?;
        let _changing = self.changing.lock().await;
        self.runners.stop(id);
        install::uninstall(&self.root, &entry.id)?;
        self.turn(id, true).await?;
        self.changed();
        Ok(())
    }

    /// Turns one that is added on or off.
    pub async fn set(&self, id: &str, on: bool) -> Result<(), ExtensionError> {
        let entry = self.entry(id)?;
        let _changing = self.changing.lock().await;
        self.version_here(entry).ok_or(ExtensionError::Unknown)?;
        self.turn(id, on).await?;
        if !on {
            self.runners.stop(id);
        }
        self.changed();
        Ok(())
    }

    /// The file `path` of the worktree at `root`, or some lines of it, set out by the formatter that is on for its
    /// language. Nothing is written: the text is handed back.
    pub async fn format(
        &self,
        root: &Path,
        path: &Path,
        language: String,
        text: String,
        range: Option<(u32, u32)>,
    ) -> Result<Done, ExtensionError> {
        let off = self.off().await?;
        let takes = |e: &&Entry| {
            let languages = match range {
                Some(_) => &e.line_languages,
                None => &e.languages,
            };
            e.kind == Kind::Formatter && languages.contains(&language)
        };
        let entry = self
            .entries
            .iter()
            .filter(takes)
            .find(|e| !off.contains(&e.id) && self.version_here(e).is_some())
            .ok_or(ExtensionError::NoFormatter)?;
        // It is told of places as the sandbox knows them.
        let root = zwiim_platform::paths::resolve(root)
            .map_err(|e| ExtensionError::Disk(e.to_string()))?;
        let request = Request {
            path: root.join(path),
            language,
            text,
            range,
        };
        let formatted = self
            .runners
            .format(&entry.id, &self.root.join(&entry.id), &root, &request)
            .await
            .map_err(|e| ExtensionError::Run(entry.name.clone(), e))?;
        Ok(Done {
            extension_id: entry.id.clone(),
            name: entry.name.clone(),
            formatted,
        })
    }

    /// The snippets of every extension that is on.
    pub async fn snippets(&self) -> Result<Vec<Pack>, ExtensionError> {
        let off = self.off().await?;
        let on: Vec<_> = self
            .entries
            .iter()
            .filter(|e| {
                e.kind == Kind::Snippets && !off.contains(&e.id) && self.version_here(e).is_some()
            })
            .map(|e| (e.id.clone(), e.name.clone(), self.root.join(&e.id)))
            .collect();
        tokio::task::spawn_blocking(move || {
            on.into_iter()
                .map(|(extension_id, name, dir)| Pack {
                    extension_id,
                    name,
                    snippets: snippets::read(&dir),
                })
                .collect()
        })
        .await
        .map_err(|e| ExtensionError::Disk(e.to_string()))
    }
}
