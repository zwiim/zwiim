//! Agent UI (design `~/zwiim-plans/2026-12-06-agent-ui-a2ui-design.md`):
//! working tools an agent shows in the chat as A2UI 1.0 surfaces, through
//! the `show_ui` tool. The Host checks each surface against Zwiim's catalog
//! before keeping it; the desktop draws it and works out its values.

use serde::ser::{Serialize, SerializeStruct, Serializer};

pub mod calc;
pub mod catalog;
pub mod validate;

/// Zwiim's catalog: an identifier, never fetched.
pub const CATALOG_ID: &str = "https://zwiim.dev/a2ui/catalogs/agent-ui/v1";

/// One mistake in a `show_ui` call, in A2UI 1.0's standard validation
/// error format: `{"error": {"code", "surfaceId", "path", "message"}}`,
/// `path` a JSON Pointer into the call's arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct A2uiError {
    /// `VALIDATION_FAILED`, or `INTEGRITY_ERROR` for a surface made twice.
    pub code: &'static str,
    pub surface_id: String,
    pub path: String,
    pub message: String,
}

impl Serialize for A2uiError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        struct Body<'a>(&'a A2uiError);
        impl Serialize for Body<'_> {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                let mut s = serializer.serialize_struct("error", 4)?;
                s.serialize_field("code", self.0.code)?;
                s.serialize_field("surfaceId", &self.0.surface_id)?;
                s.serialize_field("path", &self.0.path)?;
                s.serialize_field("message", &self.0.message)?;
                s.end()
            }
        }
        let mut s = serializer.serialize_struct("A2uiError", 1)?;
        s.serialize_field("error", &Body(self))?;
        s.end()
    }
}
pub mod service;
pub mod store;
