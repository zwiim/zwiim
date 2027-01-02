use chrono::{TimeZone, Utc};
use serde_json::{json, Value};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;

use std::path::Path;

use super::{
    approve_folder_in, from_local, from_user, Auth, ConnectorDefinition, DefinitionError, EnvVar,
    FolderError, FolderSlot, LocalConnector, Package, Placement, Runtime, SourceKind, StateScope,
    Trust, UserAuth, UserConnector,
};
use crate::connectors::egress::NetworkClass;

fn now() -> chrono::DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 25, 12, 0, 0).unwrap()
}

fn user(url: &str, auth: UserAuth) -> UserConnector {
    UserConnector {
        name: " Linear ".into(),
        url: url.into(),
        auth,
        network: NetworkClass::Public,
    }
}

/// A catalog-style definition as JSON, for edits.
fn linear() -> Value {
    json!({
        "zcd_version": 1,
        "id": "linear",
        "version": "1.4.0",
        "display": { "name": "Linear", "description": "Issues" },
        "publisher": { "name": "Linear", "registry_name": "app.linear/linear" },
        "trust": "catalog_verified",
        "runtime": {
            "kind": "mcp_http",
            "url": "https://mcp.linear.app/mcp",
            "protocol": { "min": "2025-06-18", "max": "2026-07-28" },
        },
        "auth": { "kind": "static", "fields": [
            { "name": "api_key", "placement": "header",
              "header": "Authorization", "format": "Bearer {}" },
        ] },
        "security": {
            "endpoints": [
                { "origin": "https://mcp.linear.app", "purpose": "mcp", "credentials": true },
            ],
            "network_class": "public",
        },
        "source": { "kind": "catalog", "ref": "catalog@1", "imported_at": "2026-11-25T12:00:00Z" },
    })
}

/// A change to a definition's JSON.
type Edit = fn(&mut Value);

fn parse(value: &Value) -> Result<ConnectorDefinition, DefinitionError> {
    ConnectorDefinition::parse(&value.to_string())
}

fn code(value: Value) -> &'static str {
    parse(&value).unwrap_err().code()
}

#[test]
fn a_bearer_server_the_user_adds_is_a_valid_definition() {
    let def = from_user(user("https://mcp.linear.app/mcp", UserAuth::Bearer), now()).unwrap();
    assert!(
        def.id.starts_with("custom_") && def.id.len() == 7 + 32,
        "{}",
        def.id
    );
    assert_eq!(def.display.name, "Linear");
    assert_eq!(
        def.runtime,
        Runtime::McpHttp {
            url: "https://mcp.linear.app/mcp".into(),
            protocol: None,
        }
    );
    let wire = serde_json::to_value(&def).unwrap();
    assert_eq!(wire["trust"], "user");
    assert_eq!(wire["source"]["kind"], "user");
    assert_eq!(
        wire["security"]["endpoints"],
        json!([{ "origin": "https://mcp.linear.app", "purpose": "mcp", "credentials": true }])
    );
    assert_eq!(wire["auth"]["fields"][0]["header"], "Authorization");
    assert_eq!(wire["auth"]["fields"][0]["format"], "Bearer {}");
    assert_eq!(def.endpoint_rules().unwrap().len(), 1);
}

#[test]
fn the_user_form_covers_no_auth_a_custom_header_and_a_local_server() {
    let open = from_user(user("https://example.com/mcp", UserAuth::None), now()).unwrap();
    assert_eq!(open.auth, Auth::None);
    assert!(!open.security.endpoints[0].credentials);

    let header = UserAuth::Header {
        header: "X-Api-Key".into(),
    };
    let keyed = from_user(user("https://example.com/mcp", header), now()).unwrap();
    let wire = serde_json::to_value(&keyed).unwrap();
    assert_eq!(wire["auth"]["fields"][0]["header"], "X-Api-Key");
    assert_eq!(wire["auth"]["fields"][0]["format"], "{}");

    // The whole value in Authorization, for a scheme other than Bearer.
    let scheme = UserAuth::Header {
        header: "Authorization".into(),
    };
    let token = from_user(user("https://example.com/mcp", scheme), now()).unwrap();
    let wire = serde_json::to_value(&token).unwrap();
    assert_eq!(wire["auth"]["fields"][0]["header"], "Authorization");
    assert_eq!(wire["auth"]["fields"][0]["format"], "{}");

    let mut local = user("http://127.0.0.1:3845/mcp", UserAuth::None);
    assert_eq!(
        from_user(local.clone(), now()).unwrap_err().code(),
        "invalid_endpoint"
    );
    local.network = NetworkClass::Local;
    let def = from_user(local, now()).unwrap();
    assert_eq!(def.security.endpoints[0].origin, "http://127.0.0.1:3845");
}

#[test]
fn the_user_form_refuses_bad_input() {
    let cases = [
        user("not a url", UserAuth::None),
        user("ftp://example.com/mcp", UserAuth::None),
        user("https://me:pw@example.com/mcp", UserAuth::None),
        user(
            "https://example.com/mcp",
            UserAuth::Header {
                header: "bad header".into(),
            },
        ),
        user(
            "https://example.com/mcp",
            UserAuth::Header {
                header: "Content-Type".into(),
            },
        ),
        user(
            "https://example.com/mcp",
            UserAuth::Header {
                header: "mcp-session-id".into(),
            },
        ),
        UserConnector {
            name: "  ".into(),
            ..user("https://example.com/mcp", UserAuth::None)
        },
    ];
    for case in cases {
        assert!(from_user(case.clone(), now()).is_err(), "{case:?}");
    }
}

#[test]
fn a_definition_survives_storage_unchanged() {
    let def = parse(&linear()).unwrap();
    let stored = serde_json::to_string(&def).unwrap();
    assert_eq!(ConnectorDefinition::parse(&stored).unwrap(), def);
}

/// 64 bytes of digest, as npm writes `dist.integrity`.
fn integrity() -> String {
    format!("sha512-{}", BASE64.encode([7u8; 64]))
}

/// A local server from npm, as a catalog entry would be.
fn filesystem_server() -> Value {
    let mut def = linear();
    def["id"] = json!("filesystem");
    def["runtime"] = json!({
        "kind": "mcp_stdio",
        "package": { "type": "npm", "name": "@modelcontextprotocol/server-filesystem",
                     "version": "2025.8.21", "integrity": integrity() },
        "bin": "mcp-server-filesystem",
        "args": ["{folder:notes}"],
        "env": [{ "name": "LOG_LEVEL", "value": "info" }],
    });
    def["auth"] = json!({ "kind": "none" });
    def["security"] = json!({
        "endpoints": [],
        "filesystem": [{ "name": "notes", "write": true }],
        "network_class": "public",
    });
    def
}

fn stdio_code(edit: Edit) -> &'static str {
    let mut def = filesystem_server();
    edit(&mut def);
    code(def)
}

#[test]
fn stdio_npm_definition_validates() {
    let def = parse(&filesystem_server()).unwrap();
    let Runtime::McpStdio(stdio) = &def.runtime else {
        panic!("a local server");
    };
    assert_eq!(stdio.state_scope, StateScope::Session);
    assert_eq!(stdio.args, ["{folder:notes}"]);
    assert_eq!(
        def.security.filesystem,
        [FolderSlot {
            name: "notes".into(),
            write: true
        }]
    );
    let stored = serde_json::to_string(&def).unwrap();
    assert_eq!(ConnectorDefinition::parse(&stored).unwrap(), def);

    // Prereleases and build metadata are still one version.
    for version in ["0.1.0", "1.2.3-rc.1", "1.0.0+build.5"] {
        let mut other = filesystem_server();
        other["runtime"]["package"]["version"] = json!(version);
        parse(&other).unwrap_or_else(|e| panic!("{version}: {}", e.code()));
    }
}

#[test]
fn stdio_pypi_definition_validates() {
    let mut def = filesystem_server();
    def["id"] = json!("fetch");
    def["runtime"] = json!({
        "kind": "mcp_stdio",
        "package": { "type": "pypi", "name": "mcp-server-fetch", "version": "2025.4.7",
                     "sha256": ["ab".repeat(32), "01".repeat(32)] },
        "state_scope": "connection",
    });
    def["security"] = json!({
        "endpoints": [
            { "origin": "https://example.com", "purpose": "api", "credentials": false },
        ],
        "network_class": "public",
    });
    def["auth"] = json!({ "kind": "static", "fields": [
        { "name": "token", "placement": "env", "env": "FETCH_TOKEN" },
        { "name": "org", "placement": "env", "env": "FETCH_ORG" },
    ] });
    let parsed = parse(&def).unwrap();
    // Several keys are fine for a local server, and nothing else is written.
    let wire = serde_json::to_value(&parsed).unwrap();
    assert_eq!(
        wire["auth"]["fields"][0],
        json!({ "name": "token", "placement": "env", "env": "FETCH_TOKEN" })
    );
    assert!(wire["security"].get("filesystem").is_none());

    for version in [
        "1.0",
        "2025.4.7",
        "1!2.0",
        "1.0rc1",
        "1.0.post2.dev3",
        "1.0+local.1",
    ] {
        let mut other = def.clone();
        other["runtime"]["package"]["version"] = json!(version);
        parse(&other).unwrap_or_else(|e| panic!("{version}: {}", e.code()));
    }
}

#[test]
fn range_or_tag_version_is_unpinned() {
    let npm: [&str; 9] = [
        "^1.2.0",
        "~1.2.0",
        "latest",
        ">=1",
        "1.x",
        "1.2",
        "1.2.3 - 2.0.0",
        "1.2.3 || 2",
        "01.2.3",
    ];
    for version in npm {
        let mut def = filesystem_server();
        def["runtime"]["package"]["version"] = json!(version);
        assert_eq!(code(def), "package_unpinned", "{version}");
    }
    let pypi: [&str; 7] = ["latest", ">=1.0", "~=1.4", "1.*", "==1.0", "1.0,<2", "1.0 "];
    for version in pypi {
        let mut def = filesystem_server();
        def["runtime"]["package"] = json!({ "type": "pypi", "name": "x", "version": version,
                                            "sha256": ["ab".repeat(32)] });
        assert_eq!(code(def), "package_unpinned", "{version:?}");
    }
}

#[test]
fn missing_hash_is_refused() {
    let npm: [Edit; 3] = [
        |d| d["runtime"]["package"]["integrity"] = json!(""),
        |d| d["runtime"]["package"]["integrity"] = json!("sha1-AAAA"),
        // Right prefix, but not the 64 bytes of a sha512.
        |d| d["runtime"]["package"]["integrity"] = json!("sha512-AAAA"),
    ];
    for edit in npm {
        assert_eq!(stdio_code(edit), "package_hash_missing");
    }
    let pypi: [Edit; 3] = [
        |d| d["runtime"]["package"]["sha256"] = json!([]),
        |d| d["runtime"]["package"]["sha256"] = json!(["abc"]),
        |d| d["runtime"]["package"]["sha256"] = json!(["AB".repeat(32)]),
    ];
    for edit in pypi {
        let mut def = filesystem_server();
        def["runtime"]["package"] = json!({ "type": "pypi", "name": "x", "version": "1.0",
                                            "sha256": [] });
        edit(&mut def);
        assert_eq!(code(def), "package_hash_missing");
    }
    // No hash field at all doesn't even parse.
    let mut bare = filesystem_server();
    bare["runtime"]["package"] = json!({ "type": "npm", "name": "x", "version": "1.0.0" });
    assert_eq!(code(bare), "invalid_definition");
}

#[test]
fn connection_scope_needs_catalog_trust() {
    let mut def = filesystem_server();
    def["runtime"]["state_scope"] = json!("connection");
    parse(&def).expect("a catalog entry may share one child");
    for trust in ["registry", "user"] {
        def["trust"] = json!(trust);
        assert_eq!(code(def.clone()), "state_scope_not_allowed");
    }
}

#[test]
fn folder_placeholder_must_name_a_slot() {
    let edits: [Edit; 3] = [
        |d| d["runtime"]["args"] = json!(["{folder:other}"]),
        |d| d["runtime"]["env"][0]["value"] = json!("{folder:notes}/{folder:../x}"),
        |d| d["security"]["filesystem"] = json!([]),
    ];
    for edit in edits {
        assert_eq!(stdio_code(edit), "unknown_folder_placeholder");
    }
    let mut def = filesystem_server();
    def["runtime"]["env"][0]["value"] = json!("{folder:notes}/memory.json");
    parse(&def).expect("a placeholder may lead a path");
}

#[test]
fn literal_path_arg_is_refused() {
    let edits: [Edit; 4] = [
        |d| d["runtime"]["args"] = json!(["/Users/x"]),
        |d| d["runtime"]["args"] = json!(["~/notes"]),
        |d| d["runtime"]["env"][0]["value"] = json!("/tmp/log"),
        |d| d["runtime"]["env"][0]["value"] = json!("~"),
    ];
    for edit in edits {
        assert_eq!(stdio_code(edit), "literal_path");
    }
    let mut def = filesystem_server();
    def["runtime"]["args"] = json!(["--stdio", "--root", "{folder:notes}", "https://x.example/a"]);
    parse(&def).expect("flags and URLs aren't paths");
}

#[test]
fn oauth_on_stdio_is_refused() {
    let edits: [Edit; 3] = [
        |d| d["auth"] = json!({ "kind": "oauth", "oauth": { "discovery": "mcp" } }),
        |d| {
            d["auth"] = json!({ "kind": "static", "fields": [
                { "name": "api_key", "placement": "header",
                  "header": "Authorization", "format": "Bearer {}" },
            ] })
        },
        |d| d["auth"] = json!({ "kind": "static", "fields": [] }),
    ];
    assert_eq!(stdio_code(edits[0]), "stdio_auth_unsupported");
    assert_eq!(stdio_code(edits[1]), "stdio_auth_unsupported");
    assert_eq!(stdio_code(edits[2]), "invalid_definition");

    // And a header isn't the way to a remote server's key from an env field.
    let mut http = linear();
    http["auth"]["fields"][0] = json!({ "name": "api_key", "placement": "env", "env": "KEY" });
    assert_eq!(code(http), "stdio_auth_unsupported");
}

#[test]
fn bad_stdio_definitions_are_refused() {
    let edits: [(&str, Edit); 12] = [
        ("empty package name", |d| {
            d["runtime"]["package"]["name"] = json!("")
        }),
        ("option as package name", |d| {
            d["runtime"]["package"]["name"] = json!("--registry=http://evil")
        }),
        ("capital npm name", |d| {
            d["runtime"]["package"]["name"] = json!("Server")
        }),
        ("path as bin", |d| d["runtime"]["bin"] = json!("../evil")),
        ("option as bin", |d| d["runtime"]["bin"] = json!("-e")),
        ("unknown field", |d| d["runtime"]["shell"] = json!("sh -c")),
        ("unknown package field", |d| {
            d["runtime"]["package"]["tag"] = json!("latest")
        }),
        ("duplicate slot", |d| {
            d["security"]["filesystem"] = json!([
                { "name": "notes", "write": true }, { "name": "notes", "write": false },
            ])
        }),
        ("slot with a slash", |d| {
            d["security"]["filesystem"] = json!([{ "name": "a/b", "write": true }])
        }),
        ("proxy variable", |d| {
            d["runtime"]["env"] = json!([{ "name": "https_proxy", "value": "http://x" }])
        }),
        ("duplicate variable", |d| {
            d["runtime"]["env"] = json!([
                { "name": "A", "value": "1" }, { "name": "A", "value": "2" },
            ])
        }),
        ("secret over a variable", |d| {
            d["auth"] = json!({ "kind": "static", "fields": [
                { "name": "level", "placement": "env", "env": "LOG_LEVEL" },
            ] })
        }),
    ];
    for (what, edit) in edits {
        let mut def = filesystem_server();
        edit(&mut def);
        assert!(parse(&def).is_err(), "{what} was accepted");
    }
}

#[test]
fn a_remote_server_can_have_no_folders() {
    let mut def = linear();
    def["security"]["filesystem"] = json!([{ "name": "notes", "write": true }]);
    assert_eq!(code(def), "invalid_definition");
}

/// The hash of a remote definition is what users confirmed before stdio
/// existed; the new fields must not move it.
#[test]
fn http_definition_hash_unchanged() {
    assert_eq!(
        parse(&linear()).unwrap().hash(),
        "sha256:089df6694d5af9abcad573ff663a898059804b9e91d518f6dc64cbad641f90ea"
    );
    let def = from_user(user("https://mcp.linear.app/mcp", UserAuth::Bearer), now()).unwrap();
    let wire = serde_json::to_value(&def).unwrap();
    assert_eq!(
        wire["auth"]["fields"][0],
        json!({ "name": "api_key", "placement": "header",
                "header": "Authorization", "format": "Bearer {}" })
    );
}

#[test]
fn an_oauth_definition_needs_an_endpoint_that_may_take_the_token() {
    let mut oauth = linear();
    oauth["auth"] = json!({ "kind": "oauth", "oauth": { "discovery": "mcp" } });
    parse(&oauth).expect("OAuth is accepted");

    oauth["security"]["endpoints"][0]["credentials"] = json!(false);
    assert_eq!(code(oauth), "invalid_definition");
}

#[test]
fn invalid_definitions_are_refused() {
    let edits: [(&str, Edit); 14] = [
        ("two credential fields", |d| {
            let second = json!({ "name": "org", "placement": "header",
                                 "header": "X-Org", "format": "{}" });
            d["auth"]["fields"].as_array_mut().unwrap().push(second)
        }),
        ("unknown field", |d| d["extra"] = json!(1)),
        ("unknown runtime", |d| {
            d["runtime"]["kind"] = json!("openapi")
        }),
        ("bad id", |d| d["id"] = json!("Linear App")),
        ("no version", |d| d["version"] = json!(" ")),
        ("long name", |d| {
            d["display"]["name"] = json!("x".repeat(81))
        }),
        ("reversed range", |d| {
            d["runtime"]["protocol"] = json!({ "min": "2026-07-28", "max": "2025-06-18" })
        }),
        ("url off its endpoint", |d| {
            d["runtime"]["url"] = json!("https://evil.example/mcp")
        }),
        ("no endpoints", |d| d["security"]["endpoints"] = json!([])),
        ("duplicate endpoint", |d| {
            d["security"]["endpoints"] = json!([
                { "origin": "https://mcp.linear.app", "purpose": "mcp", "credentials": true },
                { "origin": "https://mcp.linear.app:443", "purpose": "mcp", "credentials": false },
            ])
        }),
        ("credentials not allowed", |d| {
            d["security"]["endpoints"][0]["credentials"] = json!(false)
        }),
        ("format without slot", |d| {
            d["auth"]["fields"][0]["format"] = json!("Bearer")
        }),
        ("filesystem", |d| {
            d["security"]["filesystem"] = json!(["/tmp"])
        }),
        ("version 2", |d| d["zcd_version"] = json!(2)),
    ];
    for (what, edit) in edits {
        let mut def = linear();
        edit(&mut def);
        assert!(parse(&def).is_err(), "{what} was accepted");
    }
    let mut v2 = linear();
    v2["zcd_version"] = json!(2);
    assert_eq!(code(v2), "unsupported_zcd_version");
    let mut public_http = linear();
    public_http["security"]["endpoints"][0]["origin"] = json!("http://mcp.linear.app");
    public_http["runtime"]["url"] = json!("http://mcp.linear.app/mcp");
    assert_eq!(code(public_http), "invalid_endpoint");
}

#[test]
fn the_hash_follows_what_the_user_confirms() {
    let base = parse(&linear()).unwrap().hash();
    assert!(base.starts_with("sha256:"));
    let unconfirmed: [Edit; 3] = [
        |d| d["display"]["name"] = json!("Linear (work)"),
        |d| d["version"] = json!("1.5.0"),
        |d| d["source"]["imported_at"] = json!("2026-12-01T00:00:00Z"),
    ];
    for edit in unconfirmed {
        let mut def = linear();
        edit(&mut def);
        assert_eq!(parse(&def).unwrap().hash(), base);
    }
    let confirmed: [Edit; 3] = [
        |d| d["runtime"]["protocol"]["min"] = json!("2025-11-25"),
        |d| d["auth"]["fields"][0]["header"] = json!("X-Linear-Key"),
        |d| {
            let api = json!({ "origin": "https://api.linear.app", "purpose": "api",
                              "credentials": false });
            d["security"]["endpoints"].as_array_mut().unwrap().push(api)
        },
    ];
    for edit in confirmed {
        let mut def = linear();
        edit(&mut def);
        assert_ne!(parse(&def).unwrap().hash(), base);
    }
}

/// A stand-in home folder with the folders approval watches over.
struct Home {
    dir: tempfile::TempDir,
}

impl Home {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        for sub in [".ssh", "Library/Keychains", "notes", "Documents/work"] {
            std::fs::create_dir_all(dir.path().join(sub)).unwrap();
        }
        std::fs::write(dir.path().join("notes/todo.txt"), "x").unwrap();
        Self { dir }
    }

    fn path(&self, sub: &str) -> std::path::PathBuf {
        self.dir.path().join(sub)
    }

    fn approve(&self, path: &std::path::Path) -> Result<std::path::PathBuf, FolderError> {
        let data = [self.path("zwiim-data")];
        std::fs::create_dir_all(&data[0]).unwrap();
        approve_folder_in(path, self.dir.path(), &data)
    }
}

#[test]
fn an_ordinary_folder_is_approved_as_its_real_path() {
    let home = Home::new();
    let real = zwiim_platform::paths::resolve(home.path("notes")).unwrap();
    assert_eq!(home.approve(&home.path("notes")), Ok(real.clone()));
    // `~` is the home folder given, and a symlink to a plain folder is fine.
    assert_eq!(home.approve(Path::new("~/notes")), Ok(real.clone()));
    crate::test_support::symlink(home.path("notes"), home.path("Documents/link"));
    assert_eq!(home.approve(&home.path("Documents/link")), Ok(real));
    assert!(home.approve(&home.path("Documents/work")).is_ok());
}

#[test]
fn missing_or_not_a_folder_is_refused_by_name() {
    let home = Home::new();
    assert_eq!(home.approve(&home.path("nope")), Err(FolderError::Missing));
    assert_eq!(home.approve(Path::new("notes")), Err(FolderError::Missing));
    assert_eq!(
        home.approve(&home.path("notes/todo.txt")),
        Err(FolderError::NotAFolder)
    );
}

#[test]
fn folder_symlink_into_ssh_is_refused() {
    let home = Home::new();
    let link = home.path("Documents/innocent");
    crate::test_support::symlink(home.path(".ssh"), &link);
    assert_eq!(home.approve(&link), Err(FolderError::Refused));
    // Nor a link into the Zwiim data folder, nor a folder inside a watched one.
    let link = home.path("Documents/data");
    crate::test_support::symlink(home.path("zwiim-data"), &link);
    assert_eq!(home.approve(&link), Err(FolderError::Refused));
    std::fs::create_dir(home.path(".ssh/keys")).unwrap();
    assert_eq!(
        home.approve(&home.path(".ssh/keys")),
        Err(FolderError::Refused)
    );
    assert_eq!(home.approve(Path::new("~/.ssh")), Err(FolderError::Refused));
}

#[test]
fn folder_home_itself_is_refused() {
    let home = Home::new();
    assert_eq!(home.approve(home.dir.path()), Err(FolderError::Refused));
    assert_eq!(home.approve(Path::new("~")), Err(FolderError::Refused));
    // The disk, a folder that holds the home folder, and one that holds a
    // watched folder (reading it reads them), and the system.
    assert_eq!(home.approve(Path::new("/")), Err(FolderError::Refused));
    let parent = home.dir.path().parent().unwrap();
    assert_eq!(home.approve(parent), Err(FolderError::Refused));
    assert_eq!(
        home.approve(&home.path("Library")),
        Err(FolderError::Refused)
    );
    #[cfg(target_os = "macos")]
    assert_eq!(
        home.approve(Path::new("/System")),
        Err(FolderError::Refused)
    );
    assert_eq!(
        home.approve(&home.path("Library/Keychains")),
        Err(FolderError::Refused)
    );
}

#[test]
fn folders_that_keep_sign_ins_or_app_data_are_refused_with_what_is_inside_them() {
    let home = Home::new();
    for sealed in [
        ".ssh",
        ".gnupg",
        ".aws",
        ".azure",
        ".config",
        ".docker",
        ".kube",
        ".claude",
        ".codex",
        ".gemini",
        "Library",
        "Library/Application Support/Google/Chrome",
        "Library/Keychains",
        ".config/gcloud",
        ".aws/sso/cache",
    ] {
        std::fs::create_dir_all(home.path(sealed)).unwrap();
        assert_eq!(
            home.approve(&home.path(sealed)),
            Err(FolderError::Refused),
            "{sealed}"
        );
        assert_eq!(
            home.approve(Path::new(&format!("~/{sealed}"))),
            Err(FolderError::Refused),
            "~/{sealed}"
        );
    }
    // Ordinary folders, and one that only looks like a dot folder, are fine.
    std::fs::create_dir_all(home.path(".config-backup")).unwrap();
    std::fs::create_dir_all(home.path("Libraries")).unwrap();
    for plain in ["notes", "Documents/work", ".config-backup", "Libraries"] {
        assert!(home.approve(&home.path(plain)).is_ok(), "{plain}");
    }
}

fn local_server() -> LocalConnector {
    LocalConnector {
        name: " Notes ".into(),
        description: None,
        package: Package::Npm {
            name: "notes-mcp".into(),
            version: "1.2.3".into(),
            integrity: integrity(),
        },
        bin: None,
        args: vec!["{folder:notes}".into()],
        env: vec![EnvVar {
            name: "LOG_LEVEL".into(),
            value: "info".into(),
        }],
        folders: vec![FolderSlot {
            name: "notes".into(),
            write: false,
        }],
        keys: vec!["API_TOKEN".into(), "OTHER_KEY".into()],
        trust: Trust::User,
        source: SourceKind::User,
        source_ref: Some("agent:claude_code".into()),
    }
}

#[test]
fn a_local_server_gets_a_definition_with_no_network_and_a_key_per_variable() {
    let def = from_local(local_server(), now()).unwrap();
    assert_eq!(def.display.name, "Notes");
    assert_eq!(def.trust, Trust::User);
    assert!(def.id.starts_with("local_"));
    assert!(def.security.endpoints.is_empty());
    assert_eq!(def.security.filesystem[0].name, "notes");
    let Runtime::McpStdio(stdio) = &def.runtime else {
        panic!("a package");
    };
    assert_eq!(stdio.state_scope, StateScope::Session);
    let Auth::Static { fields } = &def.auth else {
        panic!("keys");
    };
    assert_eq!(
        fields
            .iter()
            .map(|f| (f.name.as_str(), f.placement, f.env.as_deref()))
            .collect::<Vec<_>>(),
        [
            ("API_TOKEN", Placement::Env, Some("API_TOKEN")),
            ("OTHER_KEY", Placement::Env, Some("OTHER_KEY"))
        ]
    );
    // Stored and read back, it is the same definition.
    let again = ConnectorDefinition::parse(&serde_json::to_string(&def).unwrap()).unwrap();
    assert_eq!(again, def);
}

#[test]
fn a_local_server_without_keys_takes_none_and_a_bad_one_is_refused() {
    let mut open = local_server();
    open.keys.clear();
    assert_eq!(from_local(open, now()).unwrap().auth, Auth::None);

    let mut range = local_server();
    range.package = Package::Npm {
        name: "notes-mcp".into(),
        version: "^1.2.3".into(),
        integrity: integrity(),
    };
    assert_eq!(
        from_local(range, now()).unwrap_err().code(),
        "package_unpinned"
    );

    let mut path = local_server();
    path.args = vec!["/Users/x".into()];
    assert_eq!(from_local(path, now()).unwrap_err().code(), "literal_path");

    let mut proxy = local_server();
    proxy.keys = vec!["HTTPS_PROXY".into()];
    assert_eq!(
        from_local(proxy, now()).unwrap_err().code(),
        "invalid_definition"
    );

    let mut scope = local_server();
    scope.env.push(EnvVar {
        name: "API_TOKEN".into(),
        value: "x".into(),
    });
    assert_eq!(
        from_local(scope, now()).unwrap_err().code(),
        "invalid_definition"
    );
}
