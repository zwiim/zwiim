//! Values shared across the Desktop shell.

/// Keychain service for Desktop's account session and device identity.
/// Debug builds use their own, so a dev app never touches (or re-pins) the
/// items the release app trusts: macOS grants an unsigned dev binary access
/// by its exact hash, which changes on every rebuild.
pub const KEYCHAIN_SERVICE: &str = if cfg!(debug_assertions) {
    "com.zwiim.app.dev"
} else {
    "com.zwiim.app"
};
