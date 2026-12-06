//! rmcp types to Zwiim's. Done through each type's JSON form, which the MCP
//! schema fixes, so an rmcp upgrade that reshapes its Rust types can't change
//! what Zwiim sees or how tools hash.

use std::time::Duration;

use rmcp::model::{CallToolResult, ReadResourceResult, Tool};
use rmcp::service::{ClientInitializeError, ServiceError};
use rmcp::transport::streamable_http_client::StreamableHttpError;
use serde_json::Value;

use crate::connectors::credentials::CredentialError;
use crate::connectors::egress::EgressError;
use crate::connectors::upstream::{
    CallOutput, ConnectorError, ResourceText, ToolDefinition, UiCsp,
};

/// The most domains an app may declare in one list, and the longest one.
const MAX_DOMAINS: usize = 32;
const MAX_DOMAIN_LEN: usize = 256;

pub(super) fn tool(tool: &Tool) -> Result<ToolDefinition, ConnectorError> {
    let value = serde_json::to_value(tool).map_err(|e| ConnectorError::Protocol(e.to_string()))?;
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
    let object = |key: &str| value.get(key).cloned();
    Ok(ToolDefinition {
        name: text("name").ok_or_else(|| ConnectorError::Protocol("a tool has no name".into()))?,
        title: text("title"),
        description: text("description"),
        input_schema: object("inputSchema").unwrap_or(Value::Null),
        output_schema: object("outputSchema"),
        annotations: object("annotations"),
        // A malformed `_meta.ui` is no app, not a broken tool.
        ui: value
            .pointer("/_meta/ui")
            .and_then(|ui| serde_json::from_value(ui.clone()).ok()),
    })
}

/// The first contents of a read resource, which must be text.
pub(super) fn resource_text(result: &ReadResourceResult) -> Result<ResourceText, ConnectorError> {
    let value =
        serde_json::to_value(result).map_err(|e| ConnectorError::Protocol(e.to_string()))?;
    let first = value.pointer("/contents/0");
    let text = first
        .and_then(|c| c.get("text"))
        .and_then(Value::as_str)
        .ok_or_else(|| ConnectorError::Protocol("the resource has no text".into()))?;
    Ok(ResourceText {
        mime_type: first
            .and_then(|c| c.get("mimeType"))
            .and_then(Value::as_str)
            .map(str::to_string),
        text: text.to_string(),
        csp: first
            .and_then(|c| c.pointer("/_meta/ui/csp"))
            .map(ui_csp)
            .unwrap_or_default(),
    })
}

/// An app's declared domains; anything that isn't a short string is dropped.
fn ui_csp(csp: &Value) -> UiCsp {
    let list = |key: &str| -> Vec<String> {
        csp.get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|d| !d.is_empty() && d.len() <= MAX_DOMAIN_LEN)
            .take(MAX_DOMAINS)
            .map(str::to_string)
            .collect()
    };
    UiCsp {
        connect_domains: list("connectDomains"),
        resource_domains: list("resourceDomains"),
        frame_domains: list("frameDomains"),
        base_uri_domains: list("baseUriDomains"),
    }
}

pub(super) fn ttl(ttl_ms: Option<u64>) -> Option<Duration> {
    ttl_ms.map(Duration::from_millis)
}

pub(super) fn call_output(result: &CallToolResult) -> Result<CallOutput, ConnectorError> {
    let value =
        serde_json::to_value(result).map_err(|e| ConnectorError::Protocol(e.to_string()))?;
    Ok(CallOutput {
        content: value
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        structured_content: value.get("structuredContent").cloned(),
        is_error: value
            .get("isError")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

/// The egress refusal behind an rmcp error, if that is what stopped it.
pub(super) fn egress_refusal(error: &(dyn std::error::Error + 'static)) -> Option<EgressError> {
    let mut source = Some(error);
    while let Some(cause) = source {
        if let Some(refusal) = cause.downcast_ref::<EgressError>() {
            return Some(refusal.clone());
        }
        // rmcp's own error holds the client's error without chaining to it.
        if let Some(StreamableHttpError::Client(refusal)) =
            cause.downcast_ref::<StreamableHttpError<EgressError>>()
        {
            return Some(refusal.clone());
        }
        source = cause.source();
    }
    None
}

/// Whether nothing of the request can have left the Host.
pub(super) fn never_sent(error: &EgressError) -> bool {
    matches!(
        error,
        EgressError::NotAllowed { .. }
            | EgressError::RefusedAddress { .. }
            | EgressError::CredentialsNotAllowed { .. }
            | EgressError::CredentialHeader(_)
            | EgressError::InvalidRule { .. }
            | EgressError::Resolve { .. }
            | EgressError::Connect(_)
            | EgressError::Credential(_)
    )
}

/// A 401 or 403 with `challenge`: one pointing to OAuth metadata (RFC 9728)
/// asks for a sign-in, any other for a key.
fn refused(challenge: &str) -> ConnectorError {
    if challenge.contains("resource_metadata=") {
        ConnectorError::SignInRequired
    } else {
        ConnectorError::KeyRefused
    }
}

/// What a credential that couldn't be had means for the connector.
fn credential_failure(error: &CredentialError) -> ConnectorError {
    match error {
        CredentialError::NeedsReauth => ConnectorError::NeedsReauth,
        CredentialError::StoreUnavailable(_) => ConnectorError::CredentialStore,
        other => ConnectorError::Transport(other.to_string()),
    }
}

/// The failure of a transport error whose cause is the credential, if so.
fn credential_cause(error: &(dyn std::error::Error + 'static)) -> Option<ConnectorError> {
    match egress_refusal(error) {
        Some(EgressError::Credential(cause)) => Some(credential_failure(&cause)),
        _ => None,
    }
}

pub(super) fn service_error(error: ServiceError) -> ConnectorError {
    if let Some(challenge) = error.auth_challenge() {
        return refused(challenge);
    }
    match error {
        ServiceError::McpError(error) => ConnectorError::Rpc {
            code: i64::from(error.code.0),
            message: error.message.to_string(),
        },
        ServiceError::TransportClosed => ConnectorError::Closed,
        ServiceError::TransportSend(error) => credential_cause(error.error.as_ref())
            .unwrap_or_else(|| {
                ConnectorError::Transport(
                    egress_refusal(error.error.as_ref())
                        .map(|refusal| refusal.to_string())
                        .unwrap_or_else(|| chain(error.error.as_ref())),
                )
            }),
        other => ConnectorError::Protocol(other.to_string()),
    }
}

pub(super) fn init_error(error: ClientInitializeError) -> ConnectorError {
    if let Some(challenge) = error.auth_challenge() {
        return refused(challenge);
    }
    match error {
        ClientInitializeError::NoCompatibleProtocolVersion {
            server_supported, ..
        } => ConnectorError::UnsupportedVersion {
            supported: server_supported
                .iter()
                .map(|v| v.as_str().to_string())
                .collect(),
        },
        ClientInitializeError::JsonRpcError(error) => ConnectorError::Rpc {
            code: i64::from(error.code.0),
            message: error.message.to_string(),
        },
        ClientInitializeError::ConnectionClosed(_) => ConnectorError::Closed,
        ClientInitializeError::TransportError { error, .. } => {
            credential_cause(error.error.as_ref()).unwrap_or_else(|| {
                ConnectorError::Transport(
                    egress_refusal(error.error.as_ref())
                        .map(|refusal| refusal.to_string())
                        .unwrap_or_else(|| chain(error.error.as_ref())),
                )
            })
        }
        // Neither era worked; the legacy attempt says more about why.
        ClientInitializeError::LegacyFallbackFailed { fallback, .. } => init_error(*fallback),
        other => ConnectorError::Protocol(other.to_string()),
    }
}

fn chain(error: &(dyn std::error::Error + 'static)) -> String {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        message = format!("{message}: {cause}");
        source = cause.source();
    }
    message
}
