//! A fake service behind sign-in, its authorization server and the egress
//! rules of a connector for it, shared by the OAuth tests. [`Rig::sign_in`]
//! does what a person does in the browser, so tests can start from tokens.

use std::sync::Arc;
use std::time::Duration;

use sea_orm::DatabaseConnection;
use url::Url;

use super::{
    choose_client, discover, exchange, new_state, registration, save_tokens, CallbackListener,
    Client, Discovered, Pkce, Stored,
};
use crate::connectors::credentials::SecretStore;
use crate::connectors::egress::{
    EgressGuard, EgressHttpClient, EndpointRule, NetworkClass, SystemResolver,
};
use crate::connectors::fake_mcp::{Era, FakeAuthServer, FakeMcp};
use crate::connectors::store;

pub(crate) struct Rig {
    pub(crate) fake: FakeMcp,
    pub(crate) auth: FakeAuthServer,
    /// The connector's own rules: its MCP origin.
    pub(crate) guard: EgressGuard,
}

/// A finished sign-in.
pub(crate) struct SignedIn {
    pub(crate) found: Discovered,
    pub(crate) client: Client,
    pub(crate) stored: Stored,
}

pub(crate) async fn rig() -> Rig {
    let fake = FakeMcp::new(Era::Modern);
    let auth = FakeAuthServer::start(&fake).await;
    let rule = EndpointRule::new(&auth.resource_origin(), true, NetworkClass::Local).unwrap();
    let guard = EgressGuard::new(vec![rule], Arc::new(SystemResolver));
    Rig { fake, auth, guard }
}

impl Rig {
    pub(crate) fn mcp_url(&self) -> Url {
        Url::parse(&self.auth.mcp_url()).unwrap()
    }

    /// What the service's 401 says when asked without a token.
    pub(crate) async fn challenge(&self) -> String {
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

    pub(crate) async fn discovered(&self) -> Discovered {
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

    /// Signs in as a person would: discovers, picks a client, opens the
    /// authorization URL, lets the browser's redirect reach the callback and
    /// trades the code for tokens. Nothing is saved.
    pub(crate) async fn sign_in(
        &self,
        db: &DatabaseConnection,
        secrets: &dyn SecretStore,
    ) -> SignedIn {
        let found = self.discovered().await;
        let egress = self.egress(&found);
        // The port a client was registered for, if it is free.
        let preferred = registration(db, &found.issuer)
            .await
            .unwrap()
            .and_then(|registered| Url::parse(&registered.redirect_uri).ok()?.port());
        let listener = CallbackListener::bind_preferring(preferred).await.unwrap();
        let redirect = listener.redirect_uri().to_string();
        let client = choose_client(db, secrets, &egress, &found.metadata, &redirect, None)
            .await
            .unwrap();
        let (pkce, state) = (Pkce::new(), new_state());
        let mut authorize = Url::parse(&found.metadata.authorization_endpoint).unwrap();
        authorize
            .query_pairs_mut()
            .append_pair("response_type", "code")
            .append_pair("client_id", &client.client_id)
            .append_pair("redirect_uri", &redirect)
            .append_pair("code_challenge", &pkce.challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", &state)
            .append_pair("resource", &found.resource);
        let issuer = found.issuer.clone();
        let iss_required = found.metadata.iss_required();
        let waiting = tokio::spawn(async move {
            listener
                .wait(&state, &issuer, iss_required, Duration::from_secs(10))
                .await
        });
        let back = self.auth.consent(authorize.as_str()).await;
        // The page comes once the sign-in has ended.
        let page = tokio::spawn(reqwest::get(back));
        let (code, browser) = waiting.await.unwrap().unwrap();
        browser.answer(None).await;
        page.await.unwrap().unwrap();
        let tokens = exchange(
            &egress,
            &client,
            &found.metadata.token_endpoint,
            &code,
            &pkce.verifier,
            &redirect,
            &found.resource,
        )
        .await
        .unwrap();
        let stored = Stored {
            issuer: found.issuer.clone(),
            token_endpoint: found.metadata.token_endpoint.clone(),
            revocation_endpoint: found.metadata.revocation_endpoint.clone(),
            resource: found.resource.clone(),
            client_id: Some(client.client_id.clone()),
            client_secret_ref: client.secret_ref.clone(),
            client_auth: Some(client.auth),
            tokens,
        };
        SignedIn {
            found,
            client,
            stored,
        }
    }

    /// An egress client for the rest of a sign-in: the connector's rules and
    /// what discovery found.
    pub(crate) fn egress(&self, discovered: &Discovered) -> EgressHttpClient {
        let rules = discovered.rules(NetworkClass::Local).unwrap();
        EgressHttpClient::new(Arc::new(self.guard.with_discovery(rules))).unwrap()
    }
}

impl SignedIn {
    /// What finishing a sign-in leaves behind for connector `connector_id`:
    /// its tokens, its issuer, and the origins discovery found.
    pub(crate) async fn keep(
        &self,
        db: &DatabaseConnection,
        secrets: &dyn SecretStore,
        connector_id: &str,
    ) {
        save_tokens(secrets, connector_id, &self.stored).unwrap();
        store::set_oauth_issuer(db, connector_id, Some(&self.stored.issuer))
            .await
            .unwrap();
        store::save_discovered_endpoints(db, connector_id, &self.found.origins)
            .await
            .unwrap();
    }
}
