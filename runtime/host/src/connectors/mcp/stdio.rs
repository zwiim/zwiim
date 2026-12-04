//! [`McpUpstream`] over stdio framing, on streams Zwiim gives it. rmcp never
//! spawns, waits for or kills a process: whoever opened the streams owns the
//! child and its lifecycle.
//!
//! Whoever opens the streams is `connectors::local`, which starts the child
//! under Seatbelt and kills its process group when the upstream is closed.
//! Nothing else may start a stdio server.

use tokio::io::{AsyncRead, AsyncWrite};

use super::McpUpstream;
use crate::connectors::upstream::ConnectorError;

impl McpUpstream {
    /// Connects over one server's stdout (`read`) and stdin (`write`) and
    /// negotiates a version. `open` is called once per attempt: a server that
    /// only speaks a legacy version but answers `server/discover` with
    /// "unsupported version" needs a second, fresh process.
    pub async fn connect_stdio<R, W>(open: impl Fn() -> (R, W)) -> Result<Self, ConnectorError>
    where
        R: AsyncRead + Send + Unpin + 'static,
        W: AsyncWrite + Send + Unpin + 'static,
    {
        Self::connect(open).await
    }
}

#[cfg(test)]
mod tests;
