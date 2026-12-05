//! Adding a local connector: what is checked before anything is stored, what
//! the person's choices become, and what a first connection says is missing.
//! Nothing here starts a server.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;

use super::*;
use crate::connectors::credentials;
use crate::connectors::credentials::MemorySecrets;
use crate::connectors::definition::{
    Auth, DefinitionError, EnvVar, FolderSlot, LocalConnector, Package, SourceKind, Trust,
};
use crate::connectors::egress::SystemResolver;
use crate::connectors::local::LocalHost;
use crate::connectors::runtime::{
    Connectors, CreateError, Created, FolderChoice, LocalChoices, McpFactory,
};
use crate::connectors::store;

fn package() -> Package {
    Package::Npm {
        name: "fixture-mcp".into(),
        version: "1.0.0".into(),
        integrity: format!(
            "sha512-{}",
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [7u8; 64])
        ),
    }
}

fn server(edit: impl FnOnce(&mut LocalConnector)) -> LocalConnector {
    let mut server = LocalConnector {
        name: "Fixture".into(),
        description: None,
        package: package(),
        bin: None,
        args: vec!["{folder:notes}".into()],
        env: vec![EnvVar {
            name: "LOG_LEVEL".into(),
            value: "info".into(),
        }],
        folders: vec![FolderSlot {
            name: "notes".into(),
            write: true,
        }],
        keys: vec!["API_TOKEN".into()],
        trust: Trust::User,
        source: SourceKind::User,
        source_ref: None,
    };
    edit(&mut server);
    server
}

fn token() -> HashMap<String, String> {
    HashMap::from([("API_TOKEN".to_string(), "tok-3f9a".to_string())])
}

/// A `node` that says it is new enough, on a `PATH` of its own.
fn node_on_path() -> (tempfile::TempDir, OsString) {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let script = bin.join("node");
    std::fs::write(&script, "#!/bin/sh\necho v24.6.0\n").unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    (dir, std::env::join_paths([bin]).unwrap())
}

struct Rig {
    _tmp: tempfile::TempDir,
    db: AppDatabase,
    secrets: Arc<MemorySecrets>,
    connectors: Connectors,
}

impl Rig {
    async fn new(path: Option<OsString>, sandbox: bool) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let db = fresh_in_memory_db().await;
        let secrets = Arc::new(MemorySecrets::default());
        let local = if sandbox {
            Some(
                LocalHost::for_test(
                    db.conn.clone(),
                    secrets.clone(),
                    tmp.path(),
                    crate::connectors::local::Runtimes::new(tmp.path().join("runtimes"), path),
                )
                .await,
            )
        } else {
            None
        };
        let connectors = Connectors::new(
            db.conn.clone(),
            Arc::new(McpFactory::new(Arc::new(SystemResolver), local)),
            secrets.clone(),
        );
        Self {
            _tmp: tmp,
            db,
            secrets,
            connectors,
        }
    }
}

fn choices(path: Option<PathBuf>) -> LocalChoices {
    LocalChoices {
        folders: vec![FolderChoice {
            name: "notes".into(),
            path,
            write: true,
        }],
        secrets: token(),
    }
}

fn local_error(created: &Created) -> (&'static str, String) {
    match &created.validation {
        Err(ValidateError::Local { code, message }) => (code, message.clone()),
        other => panic!("{:?}", other.as_ref().err()),
    }
}

#[tokio::test]
async fn create_package_without_folder_approval_is_folders_needed() {
    let (_node, path) = node_on_path();
    let rig = Rig::new(Some(path), true).await;
    let created = rig
        .connectors
        .create_local(server(|_| {}), "Default", choices(None))
        .await
        .unwrap();
    // Added all the same, waiting for the person to choose where.
    assert_eq!(
        local_error(&created),
        ("folders_needed", "Choose a folder for notes".to_string())
    );
    assert!(store::folders(&rig.db.conn, &created.id)
        .await
        .unwrap()
        .is_empty());
    let connector = store::connector(&rig.db.conn, &created.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(connector.status, store::ConnectorStatus::Error);
}

#[tokio::test]
async fn a_chosen_folder_and_the_keys_are_kept_where_they_belong() {
    // No Node here, so the first connection stops at `runtime_missing`, after
    // everything the person chose has been saved.
    let rig = Rig::new(Some(OsString::new()), true).await;
    let notes = tempfile::tempdir().unwrap();
    let created = rig
        .connectors
        .create_local(
            server(|_| {}),
            "Default",
            choices(Some(notes.path().to_path_buf())),
        )
        .await
        .unwrap();
    assert_eq!(local_error(&created).0, "runtime_missing");

    let folders = store::folders(&rig.db.conn, &created.id).await.unwrap();
    assert_eq!(folders.len(), 1);
    assert_eq!(folders[0].name, "notes");
    assert_eq!(folders[0].path, notes.path().canonicalize().unwrap());
    assert!(folders[0].write);

    let connector = store::connector(&rig.db.conn, &created.id)
        .await
        .unwrap()
        .unwrap();
    let auth = store::definition_auth(&rig.db.conn, &connector.definition_id)
        .await
        .unwrap()
        .unwrap();
    let Auth::Static { fields } = &auth else {
        panic!("a key field");
    };
    assert_eq!(fields[0].env.as_deref(), Some("API_TOKEN"));
    let env = credentials::env_secrets(&*rig.secrets, &created.id, &auth).unwrap();
    assert_eq!(env, [("API_TOKEN".to_string(), "tok-3f9a".to_string())]);
    // Nothing of it is in the stored definition.
    let definition = store::definition(&rig.db.conn, &connector.definition_id)
        .await
        .unwrap()
        .unwrap();
    assert!(!serde_json::to_string(&definition)
        .unwrap()
        .contains("tok-3f9a"));
}

#[tokio::test]
async fn a_folder_that_cannot_be_given_creates_nothing() {
    let rig = Rig::new(Some(OsString::new()), true).await;
    let home = dirs::home_dir().unwrap();
    let err = rig
        .connectors
        .create_local(server(|_| {}), "Default", choices(Some(home)))
        .await
        .map(|_| ())
        .unwrap_err();
    assert!(matches!(err, CreateError::Folder(_)), "{err:?}");
    assert!(store::connectors(&rig.db.conn).await.unwrap().is_empty());

    // Nor does a folder the server never asked for, or a key it doesn't take.
    let mut stray = choices(None);
    stray.folders[0].name = "other".into();
    let err = rig
        .connectors
        .create_local(server(|_| {}), "Default", stray)
        .await
        .map(|_| ())
        .unwrap_err();
    assert!(matches!(err, CreateError::Definition(_)), "{err:?}");
    let mut stray = choices(None);
    stray.secrets.insert("OTHER".into(), "x".into());
    let err = rig
        .connectors
        .create_local(server(|_| {}), "Default", stray)
        .await
        .map(|_| ())
        .unwrap_err();
    assert!(matches!(err, CreateError::Credential(_)), "{err:?}");
    assert!(store::connectors(&rig.db.conn).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_key_left_empty_creates_nothing() {
    let rig = Rig::new(Some(OsString::new()), true).await;
    let mut empty = choices(None);
    empty.secrets.insert("API_TOKEN".into(), "  ".into());
    let err = rig
        .connectors
        .create_local(server(|_| {}), "Default", empty)
        .await
        .map(|_| ())
        .unwrap_err();
    assert!(matches!(err, CreateError::Credential(_)), "{err:?}");
    assert!(store::connectors(&rig.db.conn).await.unwrap().is_empty());
}

#[tokio::test]
async fn without_a_sandbox_a_local_connector_is_not_made() {
    let rig = Rig::new(None, false).await;
    let err = rig
        .connectors
        .create_local(server(|_| {}), "Default", choices(None))
        .await
        .map(|_| ())
        .unwrap_err();
    assert!(
        matches!(
            err,
            CreateError::Definition(DefinitionError::StdioRequiresSandbox)
        ),
        "{err:?}"
    );
    assert!(store::connectors(&rig.db.conn).await.unwrap().is_empty());
}
