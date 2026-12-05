//! The network of MCP Apps (Connector UI design §5.3): each app open on a
//! desktop gets a loopback port of its own on the egress proxy, under its
//! connector's endpoint rules, and the port closes with the app. The proxy
//! is the local connectors' one where this Host runs them, else one started
//! for apps alone on first use.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use super::Connectors;
use crate::connectors::egress::{EndpointRule, SystemResolver};
use crate::connectors::local::children::record_blocked;
use crate::connectors::local::{AppPort, EgressProxy};
use crate::connectors::store::{self, StoreError};

/// The most app ports open at once; opening one more closes the oldest. A
/// desktop shows a few apps at a time and closes each as it leaves the
/// chat; this bounds what a desktop that went away leaves open.
pub(super) const MAX_APP_PORTS: usize = 8;

#[derive(Debug, thiserror::Error)]
pub enum AppPortError {
    #[error("the app's proxy couldn't start: {0}")]
    Proxy(std::io::Error),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// The apps open now, oldest first.
#[derive(Default)]
pub(super) struct AppPorts {
    proxy: tokio::sync::OnceCell<Arc<EgressProxy>>,
    open: Mutex<VecDeque<OpenApp>>,
}

struct OpenApp {
    instance_id: String,
    connector_id: String,
    /// Its connector's rules, as the proxy reads them per request.
    rules: Arc<Mutex<Vec<EndpointRule>>>,
    port: AppPort,
}

impl AppPorts {
    fn open(&self) -> std::sync::MutexGuard<'_, VecDeque<OpenApp>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Connectors {
    /// The proxy URL for app `instance_id` of connector `connector_id`:
    /// `http://127.0.0.1:<port>`. An app already open keeps its port.
    pub async fn open_app_port(
        &self,
        instance_id: &str,
        connector_id: &str,
    ) -> Result<String, AppPortError> {
        if let Some(app) = self
            .app_ports
            .open()
            .iter()
            .find(|app| app.instance_id == instance_id)
        {
            return Ok(app.port.proxy_url());
        }
        let proxy = self.app_proxy().await?;
        let rules = Arc::new(Mutex::new(
            store::endpoint_rules(&self.db, connector_id).await?,
        ));
        let current = rules.clone();
        let port = proxy
            .open_port(
                connector_id,
                Arc::new(move || {
                    current
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .clone()
                }),
            )
            .await
            .map_err(AppPortError::Proxy)?;
        let url = port.proxy_url();
        let mut open = self.app_ports.open();
        // Opened twice at once: the first one stands.
        if let Some(app) = open.iter().find(|app| app.instance_id == instance_id) {
            return Ok(app.port.proxy_url());
        }
        open.push_back(OpenApp {
            instance_id: instance_id.to_string(),
            connector_id: connector_id.to_string(),
            rules,
            port,
        });
        while open.len() > MAX_APP_PORTS {
            open.pop_front();
        }
        Ok(url)
    }

    /// Closes app `instance_id`'s port and its tunnels. False if it wasn't
    /// open.
    pub fn close_app_port(&self, instance_id: &str) -> bool {
        let mut open = self.app_ports.open();
        let before = open.len();
        open.retain(|app| app.instance_id != instance_id);
        open.len() != before
    }

    /// Connector `id`'s open apps follow `rules` from their next request on,
    /// and their tunnels the rules no longer allow close.
    pub(super) fn app_rules_changed(&self, id: &str, rules: &[EndpointRule]) {
        let mut any = false;
        for app in self.app_ports.open().iter() {
            if app.connector_id == id {
                *app.rules.lock().unwrap_or_else(PoisonError::into_inner) = rules.to_vec();
                any = true;
            }
        }
        if let (true, Some(proxy)) = (any, self.app_ports.proxy.get()) {
            proxy.rules_changed(id);
        }
    }

    async fn app_proxy(&self) -> Result<Arc<EgressProxy>, AppPortError> {
        self.app_ports
            .proxy
            .get_or_try_init(|| async {
                if let Some(local) = self.local() {
                    return Ok(local.proxy.clone());
                }
                let changes = self.changes.clone();
                let changed = Arc::new(move |id: &str| {
                    let _ = changes.send(id.to_string());
                });
                EgressProxy::start(Arc::new(SystemResolver), record_blocked(&self.db, changed))
                    .await
                    .map_err(AppPortError::Proxy)
            })
            .await
            .cloned()
    }
}

#[cfg(test)]
mod tests;
