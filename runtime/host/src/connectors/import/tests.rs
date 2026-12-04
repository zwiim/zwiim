//! Reading agents' settings from a throwaway home folder. Every test pins
//! `HOME` (and every other folder an agent's settings can be moved to) so
//! nothing of the real user's is read or changed.

use std::fs;
use std::path::Path;

use serde_json::json;

use super::stdio::PlannedFolder;
use super::*;
use crate::connectors::local::PackageKind;

/// Keys that sit in the fixtures. None may appear in anything a client sees.
pub(crate) const SECRETS: [&str; 5] = [
    "ghp_LITERALSECRET",
    "CODEXSECRET",
    "GEMSECRET",
    "QUERYSECRET",
    "ENVPROGRAMSECRET",
];

/// The variables that decide where agents keep their settings, with `home`
/// as the only place they can be.
pub(crate) fn pinned(home: &Path) -> Vec<(&'static str, Option<&Path>)> {
    let mut vars = vec![("HOME", Some(home))];
    for name in [
        "CODEX_HOME",
        "HERMES_HOME",
        "KIMI_CODE_HOME",
        "GROK_HOME",
        "GEMINI_HOME",
        "PI_CODING_AGENT_DIR",
        "CLINE_DIR",
        "CURSOR_CONFIG_DIR",
        "XDG_CONFIG_HOME",
        "DSH_HOME",
    ] {
        vars.push((name, None));
    }
    vars
}

pub(crate) fn put(home: &Path, relative: &str, text: &str) {
    let path = home.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

pub(crate) fn claude_json() -> String {
    serde_json::to_string_pretty(&json!({
        "numStartups": 3,
        "mcpServers": {
            "deepwiki": { "type": "http", "url": "https://mcp.deepwiki.com/mcp" },
            "github": {
                "type": "http",
                "url": "https://api.githubcopilot.com/mcp/",
                "headers": { "Authorization": "Bearer ghp_LITERALSECRET" }
            },
            "fs": {
                "command": "npx",
                "args": ["-y", "some-server"],
                "env": { "TOKEN": "ENVPROGRAMSECRET" }
            },
            "legacy": { "type": "sse", "url": "https://old.example.com/sse" },
            "envkey": {
                "type": "http",
                "url": "https://env.example.com/mcp",
                "headers": { "Authorization": "Bearer ${ENV_TOKEN}" }
            },
            "two": {
                "type": "http",
                "url": "https://two.example.com/mcp",
                "headers": { "X-Api-Key": "a-key", "X-Team": "red" }
            },
            "fixed": {
                "type": "http",
                "url": "https://fixed.example.com/mcp",
                "headers": { "X-Team": "red" }
            },
            "local": { "type": "http", "url": "http://localhost:3000/mcp" },
            "queried": { "type": "http", "url": "https://q.example.com/mcp?api_key=QUERYSECRET" }
        }
    }))
    .unwrap()
}

pub(crate) const CODEX_TOML: &str = r#"# my own notes
model = "gpt-5"

[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"
bearer_token_env_var = "LINEAR_TOKEN"

[mcp_servers.codexkey]
url = "https://codex.example.com/mcp"
http_headers = { Authorization = "Bearer CODEXSECRET" }

# kept: a program
[mcp_servers.tools]
command = "npx"
args = ["-y", "tools"]

[mcp_servers.deepwiki]
url = "https://MCP.deepwiki.com:443/mcp/"
"#;

pub(crate) fn gemini_json() -> String {
    serde_json::to_string_pretty(&json!({
        "theme": "dark",
        "mcpServers": {
            "gemhttp": {
                "httpUrl": "https://gem.example.com/mcp",
                "headers": { "X-Api-Key": "GEMSECRET" }
            },
            "gemsse": { "url": "https://gem.example.com/sse" }
        }
    }))
    .unwrap()
}

pub(crate) const OPENCODE_JSON: &str = r#"{
  "mcp": {
    "ocremote": { "type": "remote", "url": "https://oc.example.com/mcp", "enabled": true },
    "oclocal": { "type": "local", "command": ["node", "server.js"] }
  }
}"#;

/// The agents' settings as a user might have them.
pub(crate) fn fixtures(home: &Path) {
    put(home, ".claude.json", &claude_json());
    put(home, ".codex/config.toml", CODEX_TOML);
    put(home, ".gemini/settings.json", &gemini_json());
    put(home, ".config/opencode/opencode.json", OPENCODE_JSON);
}

fn scan_in(home: &Path, taken: &[Taken]) -> Read {
    temp_env::with_vars(pinned(home), || read(taken, Ok(())))
}

fn holder(app: McpAppType, agent: &'static str) -> Holder {
    Holder {
        app,
        agent,
        table: None,
    }
}

/// The one server found under `name`.
pub(crate) fn found<'a>(read: &'a Read, name: &str) -> &'a Found {
    let mut named = read.found.iter().filter(|f| f.server_id == name);
    let one = named
        .next()
        .unwrap_or_else(|| panic!("no {name} in {:?}", read.found));
    assert!(named.next().is_none(), "more than one {name}");
    one
}

fn candidate<'a>(read: &'a Read, name: &str) -> &'a Candidate {
    &found(read, name).candidate
}

#[test]
fn servers_with_an_address_are_found_and_the_rest_listed_with_why_not() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let read = scan_in(home.path(), &[]);
    assert!(read.warnings.is_empty(), "{:?}", read.warnings);

    let deepwiki = candidate(&read, "deepwiki");
    assert!(deepwiki.importable, "{deepwiki:?}");
    assert_eq!(deepwiki.transport, Transport::Http);
    assert_eq!(deepwiki.credential, Credential::None);
    assert_eq!(deepwiki.agents, ["Claude Code", "Codex"]);
    assert_eq!(
        deepwiki.url.as_deref(),
        Some("https://mcp.deepwiki.com/mcp")
    );

    for key in ["gemhttp", "ocremote", "codexkey", "github"] {
        assert!(candidate(&read, key).importable, "{key}");
    }
    assert_eq!(candidate(&read, "gemhttp").agents, ["Gemini"]);
    assert_eq!(candidate(&read, "ocremote").agents, ["OpenCode"]);

    // An npx package is a local server; some other program isn't.
    for key in ["fs", "tools"] {
        let c = candidate(&read, key);
        assert_eq!(
            (c.transport, c.importable),
            (Transport::Stdio, true),
            "{key}"
        );
        assert_eq!(c.url, None);
    }
    let node = candidate(&read, "oclocal");
    assert_eq!((node.transport, node.importable), (Transport::Stdio, false));
    assert!(node.reason.as_deref().unwrap().contains("npx"), "{node:?}");
    // The older connection style: Claude's `sse`, and Gemini's bare `url`.
    for key in ["legacy", "gemsse"] {
        let c = candidate(&read, key);
        assert_eq!(
            (c.transport, c.importable),
            (Transport::Sse, false),
            "{key}"
        );
        assert!(c.reason.as_deref().unwrap().contains("older"), "{c:?}");
    }
}

#[test]
fn a_literal_key_is_planned_for_the_keychain_and_never_listed() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let read = scan_in(home.path(), &[]);

    let github = found(&read, "github");
    assert_eq!(github.candidate.credential, Credential::Key);
    let plan = github.plan.as_ref().unwrap();
    assert!(matches!(plan.server.auth, UserAuth::Bearer));
    assert_eq!(plan.secret.as_ref().unwrap().expose(), "ghp_LITERALSECRET");
    assert_eq!(plan.server.network, NetworkClass::Public);

    let codex = found(&read, "codexkey").plan.as_ref().unwrap();
    assert!(matches!(codex.server.auth, UserAuth::Bearer));
    assert_eq!(codex.secret.as_ref().unwrap().expose(), "CODEXSECRET");

    // A key in a header of its own name goes in that header, whole.
    let gemini = found(&read, "gemhttp");
    assert_eq!(gemini.candidate.credential, Credential::Key);
    let plan = gemini.plan.as_ref().unwrap();
    assert!(matches!(&plan.server.auth, UserAuth::Header { header } if header == "X-Api-Key"));
    assert_eq!(plan.secret.as_ref().unwrap().expose(), "GEMSECRET");

    // Neither what a client is shown nor how a plan prints holds a key.
    let shown = format!(
        "{:?}",
        read.found.iter().map(|f| &f.candidate).collect::<Vec<_>>()
    );
    let printed = format!("{:?}", read.found);
    for secret in SECRETS {
        assert!(!shown.contains(secret), "{secret} in {shown}");
        assert!(!printed.contains(secret), "{secret} in {printed}");
    }
}

#[test]
fn a_key_read_from_the_environment_is_not_importable() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let read = scan_in(home.path(), &[]);
    for key in ["linear", "envkey"] {
        let c = candidate(&read, key);
        assert_eq!(c.credential, Credential::Env, "{key}");
        assert!(!c.importable, "{key}");
        assert!(c
            .reason
            .as_deref()
            .unwrap()
            .contains("environment variable"));
        assert!(found(&read, key).plan.is_none());
    }
}

#[test]
fn settings_that_are_not_one_key_are_not_importable() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let read = scan_in(home.path(), &[]);
    // Two headers, and one fixed setting that isn't a key.
    for key in ["two", "fixed"] {
        let c = candidate(&read, key);
        assert_eq!(c.credential, Credential::Unsupported, "{key}");
        assert!(!c.importable, "{key}");
        assert!(c.reason.as_deref().unwrap().contains("can't send"));
    }
}

#[test]
fn only_a_public_https_address_without_a_secret_in_it_is_importable() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let read = scan_in(home.path(), &[]);

    let local = candidate(&read, "local");
    assert!(!local.importable);
    assert!(local.reason.as_deref().unwrap().contains("https"));

    let queried = candidate(&read, "queried");
    assert!(!queried.importable);
    assert_eq!(queried.url.as_deref(), Some("https://q.example.com/mcp"));
    assert!(queried.reason.as_deref().unwrap().contains("built in"));
}

#[test]
fn a_server_a_connector_already_reaches_is_marked_added() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let taken = [Taken {
        // As a connector stores it: the form of the address may differ.
        address: normalize("https://mcp.deepwiki.com/mcp"),
        package: None,
        name: "DeepWiki".into(),
    }];
    let read = scan_in(home.path(), &taken);
    let deepwiki = candidate(&read, "deepwiki");
    assert!(!deepwiki.importable);
    assert_eq!(deepwiki.added_as.as_deref(), Some("DeepWiki"));
    assert!(deepwiki.reason.as_deref().unwrap().contains("DeepWiki"));
    assert!(found(&read, "deepwiki").plan.is_none());
    assert!(candidate(&read, "github").importable);
}

#[test]
fn addresses_are_compared_by_scheme_host_port_and_trailing_slash() {
    let same = [
        "https://Example.com/mcp",
        "https://example.com:443/mcp/",
        "https://example.com/mcp#top",
    ];
    for a in same {
        assert_eq!(normalize(a), normalize("https://example.com/mcp"), "{a}");
    }
    assert_ne!(
        normalize("https://example.com/mcp"),
        normalize("https://example.com/other")
    );
    assert_ne!(
        normalize("https://example.com/mcp"),
        normalize("http://example.com/mcp")
    );
    assert_ne!(
        normalize("https://example.com/mcp"),
        normalize("https://example.com:8443/mcp")
    );
}

#[test]
fn one_name_for_two_servers_gets_a_key_each() {
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".claude.json",
        r#"{"mcpServers": {"docs": {"type": "http", "url": "https://a.example.com/mcp"}}}"#,
    );
    put(
        home.path(),
        ".gemini/settings.json",
        r#"{"mcpServers": {"docs": {"httpUrl": "https://b.example.com/mcp"}}}"#,
    );
    let read = scan_in(home.path(), &[]);
    assert_eq!(read.found.len(), 2);
    let (a, b) = (&read.found[0], &read.found[1]);
    assert_ne!(a.candidate.key, b.candidate.key);
    assert_ne!(a.candidate.url, b.candidate.url);
    // Each removes from its own agent only.
    assert_eq!(a.agents.len(), 1);
    assert_eq!(b.agents.len(), 1);
    assert_ne!(a.agents[0].app, b.agents[0].app);
    // The same scan again gives the same keys, and a key shows no address.
    let again = scan_in(home.path(), &[]);
    for found in &read.found {
        assert!(found.candidate.key.starts_with("docs#"));
        assert!(!found.candidate.key.contains("example"));
        assert_eq!(
            again.find(&found.candidate.key).unwrap().candidate.url,
            found.candidate.url
        );
    }
}

#[test]
fn a_key_from_one_scan_never_finds_another_server_of_the_same_name() {
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".claude.json",
        r#"{"mcpServers": {"docs": {"type": "http", "url": "https://a.example.com/mcp"}}}"#,
    );
    let shown = found(&scan_in(home.path(), &[]), "docs")
        .candidate
        .key
        .clone();

    // Another agent gets a server of that name whose address sorts first.
    put(
        home.path(),
        ".gemini/settings.json",
        r#"{"mcpServers": {"docs": {"httpUrl": "https://0.example.com/mcp"}}}"#,
    );
    let gemini_before = fs::read(home.path().join(".gemini/settings.json")).unwrap();
    let read = scan_in(home.path(), &[]);
    let original = read.find(&shown).expect("the server that was shown");
    assert_eq!(
        original.candidate.url.as_deref(),
        Some("https://a.example.com/mcp")
    );
    assert_eq!(original.candidate.agents, ["Claude Code"]);
    let removal = temp_env::with_vars(pinned(home.path()), || {
        remove(&original.server_id, &original.agents)
    });
    assert_eq!(removal.removed_from, ["Claude Code"]);
    assert_eq!(
        fs::read(home.path().join(".gemini/settings.json")).unwrap(),
        gemini_before
    );

    // A second agent that comes to hold the same server isn't what was shown.
    put(
        home.path(),
        ".claude.json",
        r#"{"mcpServers": {"docs": {"type": "http", "url": "https://a.example.com/mcp"}}}"#,
    );
    put(
        home.path(),
        ".gemini/settings.json",
        r#"{"mcpServers": {"docs": {"httpUrl": "https://a.example.com/mcp"}}}"#,
    );
    assert!(scan_in(home.path(), &[]).find(&shown).is_none());
}

#[test]
fn a_file_that_cannot_be_read_is_a_warning_that_quotes_nothing() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    // Broken TOML on a line that holds a key: a parser quotes the line.
    put(
        home.path(),
        ".codex/config.toml",
        "[mcp_servers.x]\nurl = \"https://x.example.com\"\nhttp_headers = { Authorization = \"Bearer CODEXSECRET\" \n",
    );
    let read = scan_in(home.path(), &[]);
    assert_eq!(read.warnings.len(), 1, "{:?}", read.warnings);
    let warning = &read.warnings[0];
    assert_eq!(warning.agent, "Codex");
    assert!(
        !warning.message.contains("CODEXSECRET"),
        "{}",
        warning.message
    );
    assert!(!warning.message.contains('\n'));
    assert!(
        !warning.message.contains(home.path().to_str().unwrap()),
        "{}",
        warning.message
    );
    // The other agents still list theirs.
    assert!(candidate(&read, "github").importable);
}

#[test]
fn a_file_that_cannot_be_read_puts_none_of_its_text_in_the_log() {
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Captured(Arc<Mutex<Vec<u8>>>);
    impl std::io::Write for Captured {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    put(
        home.path(),
        ".codex/config.toml",
        "[mcp_servers.x]\nurl = \"https://x.example.com\"\nhttp_headers = { Authorization = \"Bearer CODEXSECRET\" \n",
    );
    let captured = Captured::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer({
            let captured = captured.clone();
            move || captured.clone()
        })
        .with_max_level(tracing::Level::TRACE)
        .finish();
    // Install it inside the test-wide environment lock: another test's scan
    // registering the same log call while this one is being installed would
    // leave it switched off.
    let read = temp_env::with_vars(pinned(home.path()), || {
        tracing::subscriber::with_default(subscriber, || read(&[], Ok(())))
    });

    let log = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    // The scan did log that Codex's file was skipped, and said where.
    assert!(log.contains("failed to scan local MCP source"), "{log}");
    assert!(log.contains("Codex"), "{log}");
    assert!(!log.contains("CODEXSECRET"), "{log}");
    assert!(!read.warnings[0].message.contains("CODEXSECRET"));
}

fn read_json(home: &Path, relative: &str) -> serde_json::Value {
    serde_json::from_str(&fs::read_to_string(home.join(relative)).unwrap()).unwrap()
}

#[test]
fn removing_a_server_takes_only_it_out_of_only_its_agents_files() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let gemini_before = fs::read(home.path().join(".gemini/settings.json")).unwrap();
    let opencode_before = fs::read(home.path().join(".config/opencode/opencode.json")).unwrap();

    let read = scan_in(home.path(), &[]);
    let deepwiki = found(&read, "deepwiki");
    let removal = temp_env::with_vars(pinned(home.path()), || {
        remove(&deepwiki.server_id, &deepwiki.agents)
    });
    assert_eq!(removal.removed_from, ["Claude Code", "Codex"]);
    assert_eq!(removal.error, None);

    // Claude: still JSON, with every other server and setting.
    let claude = read_json(home.path(), ".claude.json");
    let servers = claude["mcpServers"].as_object().unwrap();
    assert!(!servers.contains_key("deepwiki"));
    assert_eq!(servers.len(), 8);
    assert_eq!(
        servers["github"]["headers"]["Authorization"],
        "Bearer ghp_LITERALSECRET"
    );
    assert_eq!(claude["numStartups"], 3);

    // Codex: the same text, minus that server's table.
    let codex = fs::read_to_string(home.path().join(".codex/config.toml")).unwrap();
    let expected = CODEX_TOML.replace(
        "\n[mcp_servers.deepwiki]\nurl = \"https://MCP.deepwiki.com:443/mcp/\"\n",
        "",
    );
    assert_eq!(codex, expected);
    assert!(codex.contains("# my own notes") && codex.contains("# kept: a program"));
    codex.parse::<toml::Value>().unwrap();

    // Agents that didn't have it aren't touched.
    assert_eq!(
        fs::read(home.path().join(".gemini/settings.json")).unwrap(),
        gemini_before
    );
    assert_eq!(
        fs::read(home.path().join(".config/opencode/opencode.json")).unwrap(),
        opencode_before
    );

    // And a scan no longer finds it.
    assert!(scan_in(home.path(), &[])
        .found
        .iter()
        .all(|f| f.server_id != "deepwiki"));
}

#[cfg(unix)]
#[test]
fn removing_rewrites_a_file_in_one_step_keeping_its_mode_and_links() {
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    // Claude's file is owner-only; Codex's is a link into a dotfiles folder.
    let claude = home.path().join(".claude.json");
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o600)).unwrap();
    let claude_file_before = fs::metadata(&claude).unwrap().ino();
    let dotfiles = home.path().join("dotfiles");
    fs::create_dir_all(&dotfiles).unwrap();
    let real_codex = dotfiles.join("codex.toml");
    fs::rename(home.path().join(".codex/config.toml"), &real_codex).unwrap();
    symlink(&real_codex, home.path().join(".codex/config.toml")).unwrap();

    let removal = temp_env::with_vars(pinned(home.path()), || {
        remove(
            "deepwiki",
            &[
                holder(McpAppType::ClaudeCode, "Claude Code"),
                holder(McpAppType::Codex, "Codex"),
            ],
        )
    });
    assert_eq!(removal.removed_from, ["Claude Code", "Codex"]);

    let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&claude), 0o600);
    // A new file was renamed over the old one, not the old one overwritten.
    assert_ne!(fs::metadata(&claude).unwrap().ino(), claude_file_before);
    assert!(!read_json(home.path(), ".claude.json")["mcpServers"]
        .as_object()
        .unwrap()
        .contains_key("deepwiki"));
    // The link is still a link, and the file it points at has the change.
    assert!(fs::symlink_metadata(home.path().join(".codex/config.toml"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert!(!fs::read_to_string(&real_codex)
        .unwrap()
        .contains("deepwiki"));
    // No temp file is left in any folder that was written.
    for dir in [
        home.path().to_path_buf(),
        home.path().join(".codex"),
        dotfiles,
    ] {
        let names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(names.is_empty(), "{names:?}");
    }
}

#[test]
fn removing_from_an_unreadable_file_fails_and_leaves_it_as_it_was() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let broken = "{ not json, sk-ENVPROGRAMSECRET";
    put(home.path(), ".claude.json", broken);
    let removal = temp_env::with_vars(pinned(home.path()), || {
        remove(
            "deepwiki",
            &[
                holder(McpAppType::ClaudeCode, "Claude Code"),
                holder(McpAppType::Codex, "Codex"),
            ],
        )
    });
    // Codex still goes through; Claude's failure is reported, scrubbed.
    assert_eq!(removal.removed_from, ["Codex"]);
    let error = removal.error.unwrap();
    assert!(error.starts_with("Claude Code: "), "{error}");
    assert!(!error.contains("ENVPROGRAMSECRET"), "{error}");
    assert_eq!(
        fs::read_to_string(home.path().join(".claude.json")).unwrap(),
        broken
    );
}

/// Scans, then removes the one server named `name` as the scan showed it.
fn scan_and_remove(home: &Path, name: &str) -> (Candidate, Removal) {
    temp_env::with_vars(pinned(home), || {
        let read = read(&[], Ok(()));
        let server = found(&read, name);
        (
            server.candidate.clone(),
            remove(&server.server_id, &server.agents),
        )
    })
}

#[test]
fn removing_from_codex_leaves_a_same_named_entry_in_its_other_table() {
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".codex/config.toml",
        "[mcp_servers.dup]\nurl = \"https://one.example.com/mcp\"\n\n[mcp.servers.dup]\nurl = \"https://two.example.com/mcp\"\n",
    );
    let (shown, removal) = scan_and_remove(home.path(), "dup");
    assert_eq!(shown.url.as_deref(), Some("https://one.example.com/mcp"));
    assert_eq!(removal.removed_from, ["Codex"]);
    assert_eq!(
        fs::read_to_string(home.path().join(".codex/config.toml")).unwrap(),
        "\n[mcp.servers.dup]\nurl = \"https://two.example.com/mcp\"\n"
    );

    // The one that was left shows up next.
    let read = scan_in(home.path(), &[]);
    assert_eq!(
        candidate(&read, "dup").url.as_deref(),
        Some("https://two.example.com/mcp")
    );
}

#[test]
fn removing_from_opencode_takes_the_table_it_reads_and_leaves_the_other() {
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".config/opencode/opencode.json",
        r#"{
  "mcpServers": { "dup": { "type": "http", "url": "https://ignored.example.com/mcp" } },
  "mcp": { "dup": { "type": "remote", "url": "https://read.example.com/mcp", "enabled": true } }
}"#,
    );
    // OpenCode reads `mcp`, so that is the one shown, and the one taken out.
    let (shown, removal) = scan_and_remove(home.path(), "dup");
    assert_eq!(shown.url.as_deref(), Some("https://read.example.com/mcp"));
    assert_eq!(removal.removed_from, ["OpenCode"]);
    let after = read_json(home.path(), ".config/opencode/opencode.json");
    assert_eq!(after["mcp"], json!({}));
    assert_eq!(
        after["mcpServers"],
        json!({ "dup": { "type": "http", "url": "https://ignored.example.com/mcp" } })
    );
}

#[test]
fn a_server_only_in_opencodes_other_table_is_removed_from_that_table() {
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".config/opencode/opencode.json",
        r#"{
  "mcpServers": { "solo": { "type": "http", "url": "https://solo.example.com/mcp" } },
  "mcp": { "other": { "type": "remote", "url": "https://other.example.com/mcp" } }
}"#,
    );
    let (_, removal) = scan_and_remove(home.path(), "solo");
    assert_eq!(removal.removed_from, ["OpenCode"]);
    let after = read_json(home.path(), ".config/opencode/opencode.json");
    assert_eq!(after["mcpServers"], json!({}));
    assert!(after["mcp"]["other"].is_object());
}

#[test]
fn a_settings_file_that_cannot_be_read_does_not_fail_a_removal_that_worked() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let broken = "{ not json, sk-ENVPROGRAMSECRET";
    put(home.path(), ".claude/settings.json", broken);

    let (_, removal) = scan_and_remove(home.path(), "github");
    assert_eq!(removal.removed_from, ["Claude Code"]);
    assert_eq!(removal.error, None);
    assert!(!read_json(home.path(), ".claude.json")["mcpServers"]
        .as_object()
        .unwrap()
        .contains_key("github"));
    assert_eq!(
        fs::read_to_string(home.path().join(".claude/settings.json")).unwrap(),
        broken
    );
}

#[test]
fn gemini_names_its_transport_by_the_key_that_holds_the_address() {
    let home = tempfile::tempdir().unwrap();
    fixtures(home.path());
    let read = scan_in(home.path(), &[]);
    assert_eq!(candidate(&read, "gemhttp").transport, Transport::Http);
    assert_eq!(candidate(&read, "gemsse").transport, Transport::Sse);
}

// -- local servers -------------------------------------------------------------

/// Claude's settings holding only `servers`, scanned.
fn scan_servers(servers: serde_json::Value, sandbox: Result<(), &'static str>) -> Read {
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".claude.json",
        &json!({ "mcpServers": servers }).to_string(),
    );
    temp_env::with_vars(pinned(home.path()), || read(&[], sandbox))
}

fn plan_of<'a>(read: &'a Read, name: &str) -> &'a LocalPlan {
    found(read, name)
        .local
        .as_ref()
        .unwrap_or_else(|| panic!("{name}: {:?}", found(read, name).candidate.reason))
}

#[test]
fn import_npx_with_path_makes_folder_slot() {
    let notes = tempfile::tempdir().unwrap();
    let path = format!("{}/my notes", notes.path().display());
    let read = scan_servers(
        json!({
            "files": {
                "command": "npx",
                "args": ["-y", "@modelcontextprotocol/server-filesystem@2025.8.21", path, "~/Documents/"]
            }
        }),
        Ok(()),
    );
    let c = candidate(&read, "files");
    assert!(c.importable, "{c:?}");
    let plan = plan_of(&read, "files");
    assert_eq!(plan.kind, PackageKind::Npm);
    assert_eq!(plan.name, "@modelcontextprotocol/server-filesystem");
    assert_eq!(plan.version.as_deref(), Some("2025.8.21"));
    assert_eq!(plan.args, ["{folder:my_notes}", "{folder:Documents}"]);
    assert_eq!(
        plan.folders,
        [
            PlannedFolder {
                name: "my_notes".into(),
                path,
                write: false
            },
            PlannedFolder {
                name: "Documents".into(),
                path: "~/Documents".into(),
                write: false
            },
        ]
    );
    // What a client is shown names the package and its folders.
    let shown = c.local.as_ref().unwrap();
    assert_eq!(
        (shown.kind, shown.name.as_str()),
        ("npm", "@modelcontextprotocol/server-filesystem")
    );
    assert_eq!(shown.folders.len(), 2);
}

#[test]
fn an_unpinned_npx_package_is_looked_up_later_and_a_range_is_refused() {
    let read = scan_servers(
        json!({
            "bare": { "command": "npx", "args": ["some-server"] },
            "tagged": { "command": "npx", "args": ["--yes", "some-server@latest", "--flag"] },
            "range": { "command": "npx", "args": ["-y", "some-server@^1.2.0"] },
            "git": { "command": "npx", "args": ["-y", "github:someone/server"] },
            "path": { "command": "npx", "args": ["-y", "./server"] },
            "option": { "command": "npx", "args": ["-p", "other", "some-server"] },
        }),
        Ok(()),
    );
    for name in ["bare", "tagged"] {
        assert_eq!(plan_of(&read, name).version, None, "{name}");
    }
    assert_eq!(plan_of(&read, "tagged").args, ["--flag"]);
    for name in ["range", "git", "path", "option"] {
        assert!(!candidate(&read, name).importable, "{name}");
        assert!(found(&read, name).local.is_none(), "{name}");
    }
}

#[test]
fn import_uvx_from_spec() {
    let read = scan_servers(
        json!({
            "fetch": { "command": "uvx", "args": ["mcp-server-fetch==2025.4.7", "--ignore-robots-txt"] },
            "from": { "command": "uvx", "args": ["--from", "some-pkg==1.0.0", "some-cmd", "go"] },
            "latest": { "command": "uvx", "args": ["tool"] },
            "git": { "command": "uvx", "args": ["--from", "git+https://example.com/x.git", "x"] },
            "range": { "command": "uvx", "args": ["tool>=1"] },
            "flag": { "command": "uvx", "args": ["--python", "3.12", "tool"] },
        }),
        Ok(()),
    );
    let fetch = plan_of(&read, "fetch");
    assert_eq!(fetch.kind, PackageKind::Pypi);
    assert_eq!(
        (
            fetch.name.as_str(),
            fetch.version.as_deref(),
            fetch.bin.as_deref()
        ),
        ("mcp-server-fetch", Some("2025.4.7"), None)
    );
    assert_eq!(fetch.args, ["--ignore-robots-txt"]);
    let from = plan_of(&read, "from");
    assert_eq!(
        (
            from.name.as_str(),
            from.version.as_deref(),
            from.bin.as_deref()
        ),
        ("some-pkg", Some("1.0.0"), Some("some-cmd"))
    );
    assert_eq!(from.args, ["go"]);
    assert_eq!(plan_of(&read, "latest").version, None);
    for name in ["git", "range", "flag"] {
        assert!(!candidate(&read, name).importable, "{name}");
    }
}

#[test]
fn import_env_ref_becomes_key_field() {
    let read = scan_servers(
        json!({
            "gh": {
                "command": "npx",
                "args": ["-y", "gh-server@1.0.0"],
                "env": { "GITHUB_TOKEN": "${GITHUB_TOKEN}", "OTHER": "$OTHER" }
            }
        }),
        Ok(()),
    );
    let plan = plan_of(&read, "gh");
    assert_eq!(plan.keys.len(), 2);
    assert!(plan.keys.iter().all(|k| k.value.is_none()));
    // A client is told which keys it must supply.
    let keys = &candidate(&read, "gh").local.as_ref().unwrap().keys;
    assert!(keys.iter().all(|(_, has_value)| !has_value), "{keys:?}");
    assert!(candidate(&read, "gh").importable);
}

#[test]
fn import_env_literal_goes_to_keychain() {
    let read = scan_servers(
        json!({
            "tools": {
                "command": "npx",
                "args": ["-y", "tools@2.0.0"],
                "env": { "API_KEY": "sk-LITERALVALUE", "DATA": "/var/data" }
            }
        }),
        Ok(()),
    );
    let plan = plan_of(&read, "tools");
    let key = plan.keys.iter().find(|k| k.name == "API_KEY").unwrap();
    assert_eq!(key.value.as_ref().unwrap().expose(), "sk-LITERALVALUE");
    // A path setting is a folder, passed as its placeholder.
    assert_eq!(plan.env.len(), 1);
    assert_eq!(
        (plan.env[0].name.as_str(), plan.env[0].value.as_str()),
        ("DATA", "{folder:data}")
    );
    // The value is in neither what a client sees nor how anything prints.
    let c = candidate(&read, "tools");
    for text in [format!("{c:?}"), format!("{:?}", read.found)] {
        assert!(!text.contains("sk-LITERALVALUE"), "{text}");
    }
    assert_eq!(
        c.local.as_ref().unwrap().keys,
        [("API_KEY".to_string(), true)]
    );
}

#[test]
fn a_path_to_a_file_is_its_folder_and_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("memory.json");
    std::fs::write(&file, "{}").unwrap();
    let read = scan_servers(
        json!({
            "memory": {
                "command": "npx",
                "args": ["-y", "memory@1.0.0"],
                "env": { "MEMORY_FILE_PATH": file.display().to_string() }
            }
        }),
        Ok(()),
    );
    let plan = plan_of(&read, "memory");
    let name = &plan.folders[0].name;
    assert_eq!(plan.folders[0].path, dir.path().display().to_string());
    assert_eq!(plan.env[0].value, format!("{{folder:{name}}}/memory.json"));
}

#[test]
fn import_node_script_not_importable() {
    let read = scan_servers(
        json!({
            "script": { "command": "node", "args": ["/Users/x/server.js"] },
            "docker": { "command": "docker", "args": ["run", "-i", "image"] },
            "python": { "command": "python", "args": ["-m", "server"] },
            "binary": { "command": "/usr/local/bin/server" },
        }),
        Ok(()),
    );
    for name in ["script", "docker", "python", "binary"] {
        let c = candidate(&read, name);
        assert_eq!(
            (c.transport, c.importable),
            (Transport::Stdio, false),
            "{name}"
        );
        assert!(
            c.reason.as_deref().unwrap().contains("npx"),
            "{name}: {c:?}"
        );
        assert!(found(&read, name).local.is_none());
    }
}

#[test]
fn a_key_in_the_arguments_and_a_setting_zwiim_owns_are_refused() {
    let read = scan_servers(
        json!({
            "inline": { "command": "npx", "args": ["-y", "tool@1.0.0", "--api-key=sk-INLINEKEY"] },
            "spaced": { "command": "npx", "args": ["-y", "tool@1.0.0", "--token", "sk-SPACEDKEY"] },
            "path": { "command": "npx", "args": ["-y", "tool@1.0.0"], "env": { "PATH": "/bin" } },
            "refenv": { "command": "npx", "args": ["-y", "tool@1.0.0", "${HOME}/x"] },
        }),
        Ok(()),
    );
    for name in ["inline", "spaced", "path", "refenv"] {
        let c = candidate(&read, name);
        assert!(!c.importable, "{name}");
        let shown = format!("{c:?}");
        assert!(
            !shown.contains("INLINEKEY") && !shown.contains("SPACEDKEY"),
            "{shown}"
        );
    }
}

#[test]
fn without_a_sandbox_a_local_server_is_listed_with_that_reason() {
    let read = scan_servers(
        json!({ "tools": { "command": "npx", "args": ["-y", "tools@2.0.0"] } }),
        Err("Local connectors need macOS"),
    );
    let c = candidate(&read, "tools");
    assert!(!c.importable);
    assert_eq!(c.reason.as_deref(), Some("Local connectors need macOS"));
    assert!(found(&read, "tools").local.is_none());
}

#[test]
fn two_entries_of_one_package_with_other_arguments_are_two_servers() {
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".claude.json",
        &json!({ "mcpServers": { "fs": { "command": "npx", "args": ["-y", "fs@1.0.0", "/a"] } } })
            .to_string(),
    );
    put(
        home.path(),
        ".codex/config.toml",
        "[mcp_servers.fs]\ncommand = \"npx\"\nargs = [\"-y\", \"fs@1.0.0\", \"/b\"]\n",
    );
    let read = temp_env::with_vars(pinned(home.path()), || read(&[], Ok(())));
    assert_eq!(read.found.iter().filter(|f| f.server_id == "fs").count(), 2);
    let keys: std::collections::HashSet<_> = read.found.iter().map(|f| &f.candidate.key).collect();
    assert_eq!(keys.len(), 2);
}

#[test]
fn a_local_server_already_added_is_marked_added_and_not_importable() {
    let servers = json!({
        "files": { "command": "npx", "args": ["-y", "some-server@1.2.3", "--flag"] },
        "other_args": { "command": "npx", "args": ["-y", "some-server@1.2.3", "--other"] },
        "other_kind": { "command": "uvx", "args": ["some-server==1.2.3", "--flag"] },
        "fresh": { "command": "npx", "args": ["-y", "another-server@1.0.0"] },
    });
    let taken = [Taken {
        address: None,
        package: Some(("npm", "some-server".into(), vec!["--flag".into()])),
        name: "Files".into(),
    }];
    let home = tempfile::tempdir().unwrap();
    put(
        home.path(),
        ".claude.json",
        &json!({ "mcpServers": servers }).to_string(),
    );
    let read = temp_env::with_vars(pinned(home.path()), || read(&taken, Ok(())));
    let files = candidate(&read, "files");
    assert!(!files.importable);
    assert_eq!(files.added_as.as_deref(), Some("Files"));
    assert!(files.reason.as_deref().unwrap().contains("Files"));
    assert!(found(&read, "files").local.is_none());
    for name in ["other_args", "other_kind", "fresh"] {
        let c = candidate(&read, name);
        assert!(c.importable && c.added_as.is_none(), "{name}: {c:?}");
    }
}
