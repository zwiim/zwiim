//! The extensions a person can add: a list of ours, each tried with this version of Zwiim. It ships inside the Host as
//! `catalog.json`. A client names an entry by id and never sends an address, so only what is pinned here is downloaded.

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

const FILE: &str = include_str!("catalog.json");
/// Where people read about an extension.
const PAGES: &str = "https://open-vsx.org/extension";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    entries: Vec<Entry>,
}

/// What an extension does in Zwiim, whatever else it has.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Ready-made pieces of code. Data only: none of its code runs.
    Snippets,
    /// Sets a file out. A program, run in the sandbox while something is formatted.
    Formatter,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    /// Ours, stable: also its folder's name.
    pub id: String,
    /// `publisher.name` at the store.
    pub store_id: String,
    pub name: String,
    pub description: String,
    pub kind: Kind,
    pub version: String,
    pub url: String,
    pub sha256: String,
    /// The download, in bytes.
    pub size: u64,
    pub license: String,
    /// What a formatter takes, by VS Code's ids.
    #[serde(default)]
    pub languages: Vec<String>,
    /// Those it can set out some lines of, rather than the whole file.
    #[serde(default)]
    pub line_languages: Vec<String>,
}

impl Entry {
    pub fn page(&self) -> String {
        format!("{PAGES}/{}", self.store_id.replacen('.', "/", 1))
    }
}

/// Every entry, in the order they are shown.
pub fn entries() -> &'static [Entry] {
    static ENTRIES: OnceLock<Vec<Entry>> = OnceLock::new();
    ENTRIES.get_or_init(|| {
        serde_json::from_str::<File>(FILE)
            .expect("catalog.json is valid")
            .entries
    })
}
