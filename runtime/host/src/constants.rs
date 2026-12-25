//! Values shared across the Host.

/// Keychain service for the Host's secrets. Debug builds use their own, so a
/// dev Host never touches (or re-pins) the items a release Host trusts:
/// macOS grants an unsigned dev binary access by its exact hash, which
/// changes on every rebuild.
pub const KEYCHAIN_SERVICE: &str = if cfg!(debug_assertions) {
    "zwiim-dev"
} else {
    "zwiim"
};

/// The directory under the data directory that holds the scratch folders of
/// chats and free sessions: `<data_dir>/chat-sessions/<date>/<uuid>`.
pub const CHAT_SESSIONS_DIR: &str = "chat-sessions";
