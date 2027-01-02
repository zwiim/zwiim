// Modified from upstream Apache-2.0 source; see NOTICE.
//! Configuration sync: a small, config-only snapshot of this machine's
//! settings that can be exported to a file or pushed to the user's own WebDAV
//! share, and pulled back on another machine.
//!
//! Deliberately NOT the backup engine (`commands::backup`): that one packs
//! conversations, uploads, and transcripts into an encrypted archive measured
//! in gigabytes, which is the wrong unit for something that runs on a timer.
//! This snapshot is tens of KB of configuration and nothing else.
//!
//! ## Shape of the feature
//!
//! * [`domains`] — the single table of what a snapshot contains.
//! * [`portable_keys`] — which `app_metadata` preferences may travel.
//! * [`snapshot`] — collect / validate / apply, plus local rollback copies.
//! * [`local_io`] — single-file export and import.
//! * [`webdav_sync`] — settings, remote layout, upload/download.
//! * [`auto_sync`] — the periodic hash-compare uploader and its suppression.
//!
//! ## Two rules that shape everything else
//!
//! **Uploads are automatic; downloads never are.** A timer that pulled would
//! be indistinguishable from another machine silently overwriting local
//! settings, so every download is an explicit user action with a confirmation
//! that shows what is about to change.
//!
//! **The snapshot is plaintext.** The security boundary is the user's own
//! authenticated WebDAV endpoint. API keys therefore travel in the clear and
//! the sync's own credentials are excluded from the snapshot entirely — a
//! machine can never overwrite another machine's credentials, which is what
//! would turn two clients into a sync loop.
//!
//! **Secrets stay out of the snapshot AND out of the settings row.** The
//! WebDAV password and the optional snapshot passphrase live in the OS keyring
//! (the `0600` token store on a server) — see [`credentials`]. A settings row
//! is plaintext in the SQLite file, and that file is inside every backup
//! archive; neither credential is portable, so neither belongs there.
//!
//! Layering mirrors the backup engine: `*_core` functions take plain
//! references (`&DatabaseConnection`, `&EventEmitter`) so desktop commands,
//! the Axum handlers in `web::handlers::config_sync`, and the background
//! scheduler share one implementation.

pub mod auto_sync;
pub mod credentials;
pub mod crypto;
pub mod domains;
pub mod local_io;
pub mod portable_keys;
pub mod snapshot;
pub mod webdav_sync;

/// Shared by the Tauri commands and the HTTP handlers, so "which version
/// wrote this snapshot" is the same answer in both runtimes.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

// ─── Desktop Tauri commands ──────────────────────────────────────────────
//
// Thin wrappers only. The frontend picks paths with the native file dialog
// and passes them in, exactly as the backup commands do — except in a browser,
// which has no path to pass and posts the bytes instead (`*_content`).

