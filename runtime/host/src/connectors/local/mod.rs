//! Local (stdio) connectors: servers that run as child processes on this Mac.
//! Design: `~/zwiim-plans/2026-12-04-connector-stdio-sandbox-design.md` §6.
//!
//! A child has no network of its own. Its only way out is the Host's egress
//! proxy, which applies the connector's endpoint rules.

pub mod package;
pub mod proxy;
pub mod runtimes;
pub mod seatbelt;

pub use package::{install, resolve, ConnectorDir, Installed, PackageError, PackageKind, Resolved};
pub use proxy::{EgressProxy, ProxyLease};
pub use runtimes::{FoundRuntime, RuntimeError, RuntimeKind, RuntimeState, Runtimes};
pub use seatbelt::{Child, Launch, LaunchError, LaunchSpec, Seatbelt};
