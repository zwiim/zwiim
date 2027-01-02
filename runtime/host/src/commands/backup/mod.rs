// Modified from upstream Apache-2.0 source; see NOTICE.
//! Data backup & restore engine.
//!
//! Layered so the `*_core` functions in [`core`] (and, from M2, `restore`) are
//! runtime-agnostic — they take a `&DatabaseConnection` + `&EventEmitter` +
//! `&CancellationToken` and contain no Tauri coupling, so they are shared by
//! the desktop Tauri commands, the Axum web handlers, and (later) a headless
//! scheduler. See `.claude/plans/shimmying-tumbling-forest.md`.

pub mod archive;
pub mod core;
pub mod crypto;
pub mod external;
pub mod manifest;
pub mod restore;
pub mod sections;
pub mod source;

use std::collections::BTreeMap;

use crate::app_error::{
    AppCommandError, BACKUP_I18N_KEY_CANCELLED, BACKUP_I18N_KEY_CORRUPTED,
    BACKUP_I18N_KEY_DISK_SPACE, BACKUP_I18N_KEY_UNKNOWN_FORMAT,
};
#[cfg(test)]
use crate::app_error::BACKUP_I18N_KEY_NEWER_VERSION;

/// Map an I/O error to a friendlier "out of disk space" error when it is an
/// `ENOSPC` (Unix 28) / `ERROR_DISK_FULL` (Windows 112) / `ERROR_HANDLE_DISK_FULL`
/// (39); otherwise fall through to the generic I/O mapping. Used at the bulk
/// write boundaries (archive assembly, archive delivery) where running out of
/// space is the most likely failure on large backups.
pub(crate) fn map_disk_full(e: std::io::Error) -> AppCommandError {
    if matches!(e.raw_os_error(), Some(28) | Some(39) | Some(112)) {
        return AppCommandError::io_error("Not enough disk space")
            .with_i18n(BACKUP_I18N_KEY_DISK_SPACE, BTreeMap::new());
    }
    AppCommandError::io(e)
}

/// User cancelled the operation mid-flight.
pub(crate) fn cancelled_error() -> AppCommandError {
    AppCommandError::task_execution_failed("Backup operation cancelled")
        .with_i18n(BACKUP_I18N_KEY_CANCELLED, BTreeMap::new())
}

/// The file is not a Zwiim backup, or its layout version is too new.
pub(crate) fn unknown_format_error() -> AppCommandError {
    AppCommandError::invalid_input("Not a recognized Zwiim backup archive")
        .with_i18n(BACKUP_I18N_KEY_UNKNOWN_FORMAT, BTreeMap::new())
}

/// An entry's bytes did not match the manifest checksum.
pub(crate) fn corrupted_error() -> AppCommandError {
    AppCommandError::invalid_input("Backup archive is corrupted (checksum mismatch)")
        .with_i18n(BACKUP_I18N_KEY_CORRUPTED, BTreeMap::new())
}

/// The backup was taken by a newer app version whose schema we can't represent.
#[cfg(test)]
pub(crate) fn newer_version_error(backup_version: &str, app_version: &str) -> AppCommandError {
    let mut params = BTreeMap::new();
    params.insert("backupVersion".to_string(), backup_version.to_string());
    params.insert("appVersion".to_string(), app_version.to_string());
    AppCommandError::invalid_input("Backup was created by a newer version of zwiim")
        .with_i18n(BACKUP_I18N_KEY_NEWER_VERSION, params)
}

// ─── Desktop Tauri commands ──────────────────────────────────────────────
//
// Thin wrappers over the runtime-agnostic engine: resolve the data dir /
// uploads root from the Tauri path resolver, build a `Tauri` event emitter,
// and register the op with the shared transfer manager for cancellation. The
// frontend picks `dest_path` / `src_path` via the native file dialog.

