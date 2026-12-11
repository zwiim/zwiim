//! The catalog's sign-in services, live, as far as their consent screens:
//! what a fake can't show. Not run with the other tests; by hand:
//!
//! `cargo test -p zwiim-host --lib live_sign_ins -- --ignored --nocapture`
//!
//! Each service that registers clients by itself gets a new one per run.

use std::sync::Arc;

use super::service;
use crate::connectors::catalog::{self, CatalogAuth, CatalogEntry};
use crate::connectors::credentials::MemorySecrets;
use crate::connectors::runtime::{Connectors, LocalChoices};
use crate::db::test_helpers::fresh_in_memory_db;

#[tokio::test]
#[ignore = "reaches real services"]
async fn live_sign_ins_reach_the_consent_screen() {
    let db = fresh_in_memory_db().await;
    let secrets = Arc::new(MemorySecrets::default());
    let connectors = Arc::new(service(&db, &secrets));
    let browser = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let mut failed = Vec::new();
    for entry in catalog::entries()
        .iter()
        .filter(|e| matches!(e.auth, CatalogAuth::Oauth))
    {
        let outcome = reach(&connectors, &browser, entry).await;
        match &outcome {
            Ok(how) => println!("ok    {:<12} {how}", entry.id),
            Err(why) => println!("FAIL  {:<12} {why}", entry.id),
        }
        if outcome.is_err() {
            failed.push(entry.id.as_str());
        }
    }
    assert!(failed.is_empty(), "these didn't reach consent: {failed:?}");
}

/// Adds `entry`, starts its sign-in and opens the address as a browser
/// would, without following it. A service that refuses the request sends
/// the browser back to Zwiim with an `error`, or answers with an error.
async fn reach(
    connectors: &Arc<Connectors>,
    browser: &reqwest::Client,
    entry: &CatalogEntry,
) -> Result<String, String> {
    let created = connectors
        .create_from_catalog(entry, "Live", None, LocalChoices::default())
        .await
        .map_err(|e| format!("adding: {e}"))?;
    let started = connectors.sign_in_start(&created.id, None).await;
    connectors.sign_in_cancel(&created.id).await;
    let started = started.map_err(|e| format!("starting: {}: {e}", e.code()))?;
    let page = browser
        .get(&started.authorize_url)
        .send()
        .await
        .map_err(|e| format!("opening: {e}"))?;
    let status = page.status();
    let back = page
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| url::Url::parse(v).ok())
        .filter(|to| to.host_str() == Some("127.0.0.1") || to.host_str() == Some("[::1]"));
    if let Some(back) = back {
        let said = |name: &str| {
            back.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        if let Some(error) = said("error") {
            let description = said("error_description").unwrap_or_default();
            return Err(format!("sent back with {error}: {description}"));
        }
    }
    if status.is_client_error() || status.is_server_error() {
        return Err(format!("the consent address answered {status}"));
    }
    Ok(format!("{status} from {}", started.issuer))
}
