//! The Zwiim contract for one live MCP endpoint (later also OpenAPI).
//!
//! The rest of the connector platform talks to services only through
//! [`Upstream`] and the plain types here. Protocol libraries stay behind it:
//! rmcp types never cross this boundary, so an SDK upgrade can't change what
//! the executor, policy or audit code sees, and tool hashes are computed on
//! these types rather than on the SDK's.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

/// A tool as a service offers it, after the adapter dropped anything the
/// protocol carries that Zwiim doesn't forward. Serialized with MCP's field
/// names for the Host-to-proxy frames.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub input_schema: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Value>,
    /// The server's own hints (`readOnlyHint`, `destructiveHint`, …). Shown to
    /// the user and forwarded to agents; never used to grant anything.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<Value>,
    /// The tool's MCP App (`_meta.ui`), if it has one. Kept out of the
    /// Host-to-proxy frames: agents never render it.
    #[serde(skip)]
    pub ui: Option<ToolUi>,
}

/// A tool's MCP App, from `_meta.ui` (MCP Apps, 2026-01-26).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolUi {
    /// The app's `ui://` resource. None for a tool only its app calls,
    /// which shows no page of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_uri: Option<String>,
    /// Who may call the tool: `"model"` (agents) and/or `"app"` (its app).
    /// Both when the server doesn't say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visibility: Option<Vec<String>>,
}

impl ToolUi {
    /// Agents may see and call the tool.
    pub fn for_model(&self) -> bool {
        self.allows("model")
    }

    /// The tool's app may call it.
    pub fn for_app(&self) -> bool {
        self.allows("app")
    }

    fn allows(&self, who: &str) -> bool {
        self.visibility
            .as_ref()
            .is_none_or(|v| v.iter().any(|w| w == who))
    }
}

impl ToolDefinition {
    /// Agents may see and call it: it has no MCP App, or its app shares it
    /// with the model (`visibility` has `"model"`). One that isn't is its
    /// app's alone, outside the agents' switch and tool budget.
    pub fn for_agents(&self) -> bool {
        self.ui.as_ref().is_none_or(|ui| ui.for_model())
    }

    /// `sha256:<hex>` over every field, so a changed description, schema or
    /// hint is a changed tool. Object keys are sorted, so the hash doesn't
    /// depend on the order a server sent them in.
    pub fn hash(&self) -> String {
        let mut fields = Map::new();
        fields.insert("name".into(), Value::String(self.name.clone()));
        let optional = [
            ("title", self.title.clone().map(Value::String)),
            ("description", self.description.clone().map(Value::String)),
            ("inputSchema", Some(self.input_schema.clone())),
            ("outputSchema", self.output_schema.clone()),
            ("annotations", self.annotations.clone()),
            (
                "ui",
                self.ui
                    .as_ref()
                    .map(|ui| serde_json::to_value(ui).unwrap_or(Value::Null)),
            ),
        ];
        for (key, value) in optional {
            if let Some(value) = value {
                fields.insert(key.into(), value);
            }
        }
        sha256_of(&Value::Object(fields))
    }
}

/// `sha256:<hex>` over `value` as compact JSON with object keys sorted at
/// every level, so the hash doesn't depend on key order.
pub(crate) fn sha256_of(value: &Value) -> String {
    let mut canonical = String::new();
    write_sorted(value, &mut canonical);
    format!("sha256:{:x}", Sha256::digest(canonical.as_bytes()))
}

/// Compact JSON with object keys sorted at every level.
fn write_sorted(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for (i, key) in keys.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String(key.clone()).to_string());
                out.push(':');
                write_sorted(&map[key], out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_sorted(item, out);
            }
            out.push(']');
        }
        scalar => out.push_str(&scalar.to_string()),
    }
}

/// A service's complete tool list.
#[derive(Clone, Debug, PartialEq)]
pub struct ToolListing {
    pub tools: Vec<ToolDefinition>,
    /// How long the server says the list stays fresh (2026-07-28 `ttlMs`).
    pub ttl: Option<Duration>,
}

/// A text resource a service served (`resources/read`), e.g. an MCP App's
/// HTML.
#[derive(Clone, Debug, PartialEq)]
pub struct ResourceText {
    pub mime_type: Option<String>,
    pub text: String,
    /// For an MCP App, the domains its page says it loads from.
    pub csp: UiCsp,
}

/// The domains an MCP App's page declares (`_meta.ui.csp`, MCP Apps
/// 2026-01-26), as it declared them. Kept in Zwiim's names.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UiCsp {
    /// Where it fetches and opens sockets to.
    pub connect_domains: Vec<String>,
    /// Where its scripts, styles, images, fonts and media come from.
    pub resource_domains: Vec<String>,
    /// What it frames.
    pub frame_domains: Vec<String>,
    /// What its `<base>` may point at.
    pub base_uri_domains: Vec<String>,
}

/// One tool call to send.
#[derive(Clone, Debug, PartialEq)]
pub struct UpstreamCall {
    pub tool: String,
    pub arguments: Map<String, Value>,
}

/// What a service answered to a call that completed. Serialized with MCP's
/// field names for the Host-to-proxy frames.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallOutput {
    /// MCP content blocks as sent, passed on to the agent.
    pub content: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub structured_content: Option<Value>,
    /// The service ran the tool and reports that it failed (`isError`).
    #[serde(default)]
    pub is_error: bool,
}

/// Set by the adapter just before a call's request bytes leave the Host.
/// The executor reads it after a timeout or cancel to tell "never sent"
/// from "may have run".
#[derive(Debug, Default)]
pub struct DispatchMark(AtomicBool);

impl DispatchMark {
    pub fn mark(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn dispatched(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// Why a listing, probe or connection attempt failed. Nothing ran on the
/// service.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ConnectorError {
    #[error("could not reach the service: {0}")]
    Transport(String),
    #[error(
        "the service doesn't support a protocol version Zwiim speaks (it supports {supported:?})"
    )]
    UnsupportedVersion { supported: Vec<String> },
    #[error("the service sent something Zwiim couldn't use: {0}")]
    Protocol(String),
    #[error("the service answered with an error {code}: {message}")]
    Rpc { code: i64, message: String },
    #[error("the connection to the service is closed")]
    Closed,
    /// It answered 401 or 403: the key is wrong, expired or lacks access.
    #[error("the service refused the key")]
    KeyRefused,
    /// It answered 401 pointing to its OAuth metadata (`resource_metadata`)
    /// and was sent no key: it wants a sign-in.
    #[error("the service needs a sign-in")]
    SignInRequired,
    /// The sign-in has ended: Sign in again.
    #[error("the sign-in has ended; sign in again")]
    NeedsReauth,
    /// The keychain wouldn't give up the credential.
    #[error(
        "the keychain on the Host's computer is locked, so the connector's credential can't be \
         read. Unlock it and try again"
    )]
    CredentialStore,
    /// A local connector that can't start, for a reason the person can act
    /// on. `code` is the stable name clients see.
    #[error("{message}")]
    Local { code: &'static str, message: String },
}

/// Why a call has no [`CallOutput`].
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum CallFailure {
    /// Nothing left the Host; safe to report as not run.
    #[error("not sent: {0}")]
    NotSent(ConnectorError),
    /// The service answered with a JSON-RPC error: it got the call and refused or failed it.
    #[error("the service answered with an error {code}: {message}")]
    Rejected { code: i64, message: String },
    /// The request left the Host and no answer came back. The call may have
    /// run; it is never retried.
    #[error("outcome unknown: {0:?}")]
    OutcomeUnknown(UnknownCause),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnknownCause {
    Timeout,
    CancelledAfterDispatch,
    ConnectionLost,
    HostShutdown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShutdownReason {
    SessionEnded,
    Idle,
    Revoked,
    HostShutdown,
}

/// A live MCP endpoint. Implemented once per protocol kind, never per
/// service. Callers bound every method with their own timeout and may drop
/// the future at any point; implementations must not retry on their own.
#[async_trait]
pub trait Upstream: Send + Sync {
    async fn list_tools(&self) -> Result<ToolListing, ConnectorError>;

    /// Sends one call. Marks `dispatch` immediately before the request is
    /// handed to the transport.
    async fn call(
        &self,
        call: UpstreamCall,
        dispatch: &DispatchMark,
    ) -> Result<CallOutput, CallFailure>;

    /// Reads one text resource (`resources/read`), its first contents.
    async fn read_resource(&self, uri: &str) -> Result<ResourceText, ConnectorError> {
        let _ = uri;
        Err(ConnectorError::Protocol(
            "this connector serves no resources".into(),
        ))
    }

    /// Liveness: `server/discover` (modern) or `ping` (legacy).
    async fn probe(&self) -> Result<(), ConnectorError>;

    /// Bumps each time the service reports that its tool list changed.
    fn tool_changes(&self) -> watch::Receiver<u64>;

    /// Orderly close: cancel in-flight requests, close streams, end the
    /// legacy session where the transport has one. Idempotent.
    async fn shutdown(&self, reason: ShutdownReason) -> Result<(), ConnectorError>;
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::ToolDefinition;

    fn tool() -> ToolDefinition {
        ToolDefinition {
            name: "create_issue".into(),
            title: Some("Create issue".into()),
            description: Some("Creates an issue".into()),
            input_schema: json!({ "type": "object", "properties": { "title": { "type": "string" } } }),
            output_schema: None,
            annotations: Some(json!({ "readOnlyHint": false })),
            ui: None,
        }
    }

    /// Holds even if `serde_json`'s `preserve_order` feature gets switched on
    /// by another crate, which would keep keys in arrival order.
    #[test]
    fn hash_ignores_key_order() {
        let a = tool();
        let mut b = tool();
        b.input_schema =
            serde_json::from_str(r#"{"properties":{"title":{"type":"string"}},"type":"object"}"#)
                .unwrap();
        assert_eq!(a.hash(), b.hash());
    }

    #[test]
    fn hash_changes_with_any_field() {
        let base = tool().hash();
        assert!(base.starts_with("sha256:") && base.len() == 7 + 64);
        let changes: [fn(&mut ToolDefinition); 6] = [
            |t| t.name.push('2'),
            |t| t.title = None,
            |t| t.description = Some("Deletes the repository".into()),
            |t| t.input_schema["properties"]["body"] = json!({ "type": "string" }),
            |t| t.output_schema = Some(json!({ "type": "object" })),
            |t| t.annotations = Some(json!({ "readOnlyHint": true })),
        ];
        for change in changes {
            let mut changed = tool();
            change(&mut changed);
            assert_ne!(changed.hash(), base, "{changed:?}");
        }
    }

    #[test]
    fn missing_and_null_optional_fields_differ() {
        let mut absent = tool();
        absent.output_schema = None;
        let mut null = tool();
        null.output_schema = Some(serde_json::Value::Null);
        assert_ne!(absent.hash(), null.hash());
    }
}
