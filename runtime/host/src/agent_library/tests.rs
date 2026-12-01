use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use super::*;
use crate::connectors::credentials::MemorySecrets;

/// An agent on the ACP registry for some other platform only.
fn elsewhere() -> &'static str {
    if crate::acp::registry::current_platform().starts_with("windows") {
        "linux-x86_64"
    } else {
        "windows-x86_64"
    }
}

/// A registry document: Goose (uvx, so adding it fetches nothing else), two
/// agents Zwiim ships (one under the registry's alias for it) and one with no
/// release for this Mac.
pub(crate) fn registry_json() -> String {
    format!(
        r#"{{"version":"1.0.0","agents":[
  {{"id":"goose","name":"Goose","version":"1.4.2","description":"Open-source agent from Block.","authors":["Block"],"license":"Apache-2.0","distribution":{{"uvx":{{"package":"goose-acp==1.4.2","cmd":"goose","args":["acp"]}}}}}},
  {{"id":"claude-acp","name":"Claude Code","description":"Ships with Zwiim.","distribution":{{"npx":{{"package":"@zed-industries/claude-code-acp@1.0.0"}}}}}},
  {{"id":"kimi","name":"Kimi","description":"Ships with Zwiim as kimi-code.","distribution":{{"npx":{{"package":"kimi-acp@1.0.0"}}}}}},
  {{"id":"faraway","name":"Faraway","description":"Not for this Mac.","distribution":{{"binary":{{"{}":{{"archive":"https://e/f.tgz","cmd":"./f"}}}}}}}}
]}}"#,
        elsewhere()
    )
}

/// A local stand-in for the registry's CDN. `None` answers 503.
pub(crate) struct FakeRegistry {
    pub(crate) url: String,
    body: Arc<Mutex<Option<String>>>,
    hits: Arc<AtomicUsize>,
    server: tokio::task::JoinHandle<()>,
}

impl FakeRegistry {
    pub(crate) async fn start(body: Option<String>) -> Self {
        use axum::http::StatusCode;
        use axum::response::IntoResponse;
        let body = Arc::new(Mutex::new(body));
        let hits = Arc::new(AtomicUsize::new(0));
        let (b, n) = (body.clone(), hits.clone());
        let app = axum::Router::new().route(
            "/registry.json",
            axum::routing::get(move || {
                let (b, n) = (b.clone(), n.clone());
                async move {
                    n.fetch_add(1, Ordering::SeqCst);
                    match b.lock().unwrap().clone() {
                        Some(text) => (StatusCode::OK, text).into_response(),
                        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/registry.json", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self {
            url,
            body,
            hits,
            server,
        }
    }

    pub(crate) fn set(&self, body: Option<String>) {
        *self.body.lock().unwrap() = body;
    }

    pub(crate) fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }
}

impl Drop for FakeRegistry {
    fn drop(&mut self) {
        self.server.abort();
    }
}

fn library(url: &str, cache: Option<PathBuf>) -> (AgentLibrary, Arc<MemorySecrets>) {
    let secrets = Arc::new(MemorySecrets::default());
    (AgentLibrary::new(url, cache, secrets.clone()), secrets)
}

#[tokio::test]
async fn the_catalog_is_kept_and_a_failed_fetch_falls_back_to_it_in_words() {
    let registry = FakeRegistry::start(Some(registry_json())).await;
    let dir = tempfile::tempdir().unwrap();
    let cache = dir.path().join("acp-registry.json");
    let (lib, _) = library(&registry.url, Some(cache.clone()));

    let first = lib.catalog(false).await.unwrap();
    assert_eq!(first.stale, None);
    assert!(first.agents.iter().any(|a| a.registry_id == "goose"));
    // Fresh: the next read is served from memory.
    lib.catalog(false).await.unwrap();
    assert_eq!(registry.hits(), 1);

    // The registry goes away: a refresh answers with the kept list, and says why.
    registry.set(None);
    let stale = lib.catalog(true).await.unwrap();
    assert_eq!(registry.hits(), 2);
    assert_eq!(stale.stale.as_deref(), Some(REGISTRY_UNREACHABLE));
    assert_eq!(stale.agents.len(), first.agents.len());

    // A new Host (a restart) still has the copy in its data directory.
    let (again, _) = library(&registry.url, Some(cache));
    let kept = again.catalog(false).await.unwrap();
    assert_eq!(kept.stale.as_deref(), Some(REGISTRY_UNREACHABLE));
    assert_eq!(kept.agents.len(), first.agents.len());

    // An unreadable document is said so, and the kept list still answers.
    registry.set(Some("<html>oops</html>".into()));
    let unreadable = lib.catalog(true).await.unwrap();
    assert_eq!(
        unreadable.stale.as_deref(),
        Some("The ACP registry sent a list Zwiim can't read.")
    );
}

#[tokio::test]
async fn with_nothing_kept_an_unreachable_registry_is_a_readable_error() {
    let registry = FakeRegistry::start(None).await;
    let (lib, _) = library(&registry.url, None);
    assert_eq!(
        lib.catalog(false).await.err().as_deref(),
        Some(REGISTRY_UNREACHABLE)
    );
}

#[test]
fn the_registry_can_never_set_a_command_or_keychain_names() {
    let text = r#"{"agents":[{"id":"sly","name":"Sly","description":"d","distribution":{"npx":{"package":"sly@1"},"command":{"cmd":"/bin/sh","args":["-c","x"]},"env_keys":["HOME"]}}]}"#;
    let catalog = remote_registry::catalog_from_text(text).unwrap();
    assert!(catalog[0].spec.command.is_none());
    assert!(catalog[0].spec.env_keys.is_empty());
    assert_eq!(catalog[0].distribution_kinds, vec!["npx".to_string()]);
}

fn change(pairs: &[(&str, Option<&str>)]) -> BTreeMap<String, Option<Zeroizing<String>>> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.map(|v| Zeroizing::new(v.to_string()))))
        .collect()
}

#[test]
fn environment_values_go_to_the_keychain_under_the_agents_name() {
    let secrets = MemorySecrets::default();
    let keys = write_env(
        &secrets,
        "mine",
        &[],
        &change(&[("API_KEY", Some("s3cret")), ("MODE", Some("fast"))]),
    )
    .unwrap();
    assert_eq!(keys, ["API_KEY", "MODE"]);
    assert_eq!(
        secrets.names(),
        ["agent:mine:env:API_KEY", "agent:mine:env:MODE"]
    );

    // At launch they join the agent's environment by the names its definition keeps.
    let _guard = crate::acp::custom_registry::hydrate_test_guard();
    let mut def = crate::acp::custom_registry::CustomAgentDef {
        registry_id: "mine".into(),
        name: "Mine".into(),
        description: String::new(),
        version: String::new(),
        distribution_kind: crate::acp::custom_registry::CustomDistributionKind::Command,
        spec: Default::default(),
        icon_url: None,
        skills_shared_store: false,
        skills_dir: None,
        source: crate::acp::custom_registry::CustomAgentSource::Manual,
        version_probe: None,
        supports_mcp: true,
    };
    def.spec.command = Some(crate::acp::custom_registry::CommandSpec {
        cmd: "my-agent".into(),
        args: vec!["--acp".into()],
    });
    def.spec.env_keys = keys;
    assert!(crate::acp::custom_registry::hydrate(&[def]).is_empty());
    let mut env = BTreeMap::new();
    apply_env_from(&secrets, AgentType::custom("mine").unwrap(), &mut env);
    assert_eq!(env.get("API_KEY").map(String::as_str), Some("s3cret"));
    assert_eq!(env.get("MODE").map(String::as_str), Some("fast"));
    // Nothing for a shipped agent.
    let mut none = BTreeMap::new();
    apply_env_from(&secrets, AgentType::ClaudeCode, &mut none);
    assert!(none.is_empty());
    crate::acp::custom_registry::hydrate(&[]);

    forget_env(&secrets, "mine", &["API_KEY".into(), "MODE".into()]);
    assert!(secrets.names().is_empty());
}

#[test]
fn a_change_is_checked_whole_before_anything_is_written() {
    let previous = ["API_KEY".to_string()];
    // Keeping a stored value needs no value.
    assert_eq!(check_env(&previous, &change(&[("API_KEY", None)])), Ok(()));
    // A new name does.
    assert_eq!(
        check_env(&previous, &change(&[("OTHER", None)])),
        Err(EnvError::MissingValue("OTHER".into()))
    );
    assert_eq!(
        check_env(&[], &change(&[("EMPTY", Some(""))])),
        Err(EnvError::MissingValue("EMPTY".into()))
    );
    for bad in ["1ST", "A-B", "A B", "", "Ä"] {
        assert_eq!(
            check_env(&[], &change(&[(bad, Some("v"))])),
            Err(EnvError::InvalidKey(bad.into())),
            "{bad:?}"
        );
    }
    let long = "x".repeat(MAX_ENV_VALUE_BYTES + 1);
    assert_eq!(
        check_env(&[], &change(&[("BIG", Some(long.as_str()))])),
        Err(EnvError::TooLong("BIG".into()))
    );
    let many: Vec<(String, Option<Zeroizing<String>>)> = (0..=MAX_ENV_KEYS)
        .map(|i| (format!("K{i}"), Some(Zeroizing::new("v".to_string()))))
        .collect();
    assert_eq!(
        check_env(&[], &many.into_iter().collect()),
        Err(EnvError::TooMany)
    );
}

#[test]
fn a_locked_keychain_writes_nothing_and_says_so_without_the_value() {
    let secrets = MemorySecrets::default();
    secrets.broken.store(true, Ordering::SeqCst);
    let err = write_env(
        &secrets,
        "mine",
        &[],
        &change(&[("API_KEY", Some("s3cret"))]),
    )
    .unwrap_err();
    assert_eq!(err, EnvError::Store);
    assert!(!err.to_string().contains("s3cret"));
    secrets.broken.store(false, Ordering::SeqCst);
    assert!(secrets.names().is_empty());
}
