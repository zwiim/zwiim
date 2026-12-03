//! A fake service behind sign-in, its authorization server and the egress
//! rules of a connector for it, shared by the OAuth tests.

use std::sync::Arc;

use url::Url;

use super::{discover, Discovered};
use crate::connectors::egress::{
    EgressGuard, EgressHttpClient, EndpointRule, NetworkClass, SystemResolver,
};
use crate::connectors::fake_mcp::{Era, FakeAuthServer, FakeMcp};

pub(super) struct Rig {
    pub(super) fake: FakeMcp,
    pub(super) auth: FakeAuthServer,
    /// The connector's own rules: its MCP origin.
    pub(super) guard: EgressGuard,
}

pub(super) async fn rig() -> Rig {
    let fake = FakeMcp::new(Era::Modern);
    let auth = FakeAuthServer::start(&fake).await;
    let rule = EndpointRule::new(&auth.resource_origin(), true, NetworkClass::Local).unwrap();
    let guard = EgressGuard::new(vec![rule], Arc::new(SystemResolver));
    Rig { fake, auth, guard }
}

impl Rig {
    pub(super) fn mcp_url(&self) -> Url {
        Url::parse(&self.auth.mcp_url()).unwrap()
    }

    /// What the service's 401 says when asked without a token.
    pub(super) async fn challenge(&self) -> String {
        let response = reqwest::Client::new()
            .post(self.auth.mcp_url())
            .json(&serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 401);
        response.headers()["www-authenticate"]
            .to_str()
            .unwrap()
            .to_string()
    }

    pub(super) async fn discovered(&self) -> Discovered {
        let challenge = self.challenge().await;
        discover(
            &self.guard,
            NetworkClass::Local,
            &self.mcp_url(),
            Some(&challenge),
        )
        .await
        .unwrap()
    }

    /// An egress client for the rest of a sign-in: the connector's rules and
    /// what discovery found.
    pub(super) fn egress(&self, discovered: &Discovered) -> EgressHttpClient {
        let rules = discovered.rules(NetworkClass::Local).unwrap();
        EgressHttpClient::new(Arc::new(self.guard.with_discovery(rules))).unwrap()
    }
}
