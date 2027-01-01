use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;

use super::catalog::{self, Entry, Kind};
use super::runner::{Formatted, Runners};
use super::{ExtensionError, Extensions, State};
use crate::adapters::install::{Fetch, FetchError};
use crate::connectors::local::{Runtimes, Seatbelt};
use crate::db::test_helpers::fresh_in_memory_db;
use crate::downloads::Progress;

const MANIFEST: &str = r#"{"contributes":{"snippets":[
    {"language":"javascript","path":"./snippets/js.json"},
    {"language":"typescript","path":"./snippets/js.json"}
]}}"#;
const JS: &str = r#"{"import":{"prefix":"imp","body":["import $2 from '$1'","$0"],"description":"Import a module"}}"#;

/// Serves `bytes`, or nothing at all, and counts how often it was asked.
struct Store {
    bytes: Option<Vec<u8>>,
    asked: AtomicUsize,
}

#[async_trait::async_trait]
impl Fetch for Store {
    async fn fetch(&self, _: &str, dest: &Path, _: &Progress) -> Result<(), FetchError> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        let Some(bytes) = &self.bytes else {
            return Err(FetchError::Offline("no route".into()));
        };
        std::fs::write(dest, bytes).map_err(|e| FetchError::Failed(e.to_string()))
    }
}

fn vsix(files: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, text) in files {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn pack() -> Vec<u8> {
    vsix(&[
        ("[Content_Types].xml", "<Types/>"),
        ("extension/package.json", MANIFEST),
        ("extension/snippets/js.json", JS),
    ])
}

fn entry(bytes: &[u8]) -> Entry {
    Entry {
        id: "pack".into(),
        store_id: "someone.pack".into(),
        name: "Pack".into(),
        description: "A pack.".into(),
        kind: Kind::Snippets,
        version: "1.0.0".into(),
        url: "https://open-vsx.org/pack.vsix".into(),
        sha256: format!("{:x}", Sha256::digest(bytes)),
        size: bytes.len() as u64,
        license: "MIT".into(),
        languages: Vec::new(),
        line_languages: Vec::new(),
    }
}

fn runners() -> Runners {
    Runners::new(
        Arc::new(Seatbelt),
        Arc::new(Runtimes::of_this_computer()),
        Default::default(),
    )
}

/// Puts extension `id` of the real list under `data_dir`, as adding it does, with the snippets of [`pack`].
pub(crate) async fn seed(data_dir: &Path, id: &str) {
    let bytes = pack();
    let entry = Entry {
        id: id.into(),
        ..entry(&bytes)
    };
    let store = Arc::new(Store {
        bytes: Some(bytes),
        asked: AtomicUsize::new(0),
    });
    let db = fresh_in_memory_db().await;
    let there = Extensions::with(
        super::root(data_dir),
        db.conn.clone(),
        vec![entry],
        store,
        runners(),
    );
    there.add(id).await.unwrap();
}

struct Rig {
    dir: tempfile::TempDir,
    db: crate::db::AppDatabase,
    store: Arc<Store>,
    extensions: Extensions,
}

impl Rig {
    /// The list has one entry, pinned to `pinned`; the store serves `served`.
    async fn new(pinned: &[u8], served: Option<Vec<u8>>) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = fresh_in_memory_db().await;
        let store = Arc::new(Store {
            bytes: served,
            asked: AtomicUsize::new(0),
        });
        let extensions = Extensions::with(
            dir.path().join("extensions"),
            db.conn.clone(),
            vec![entry(pinned)],
            store.clone(),
            runners(),
        );
        Rig {
            dir,
            db,
            store,
            extensions,
        }
    }

    async fn of(bytes: Vec<u8>) -> Self {
        Self::new(&bytes.clone(), Some(bytes)).await
    }

    /// The same Host started again.
    fn again(&self, entry: Entry) -> Extensions {
        Extensions::with(
            self.dir.path().join("extensions"),
            self.db.conn.clone(),
            vec![entry],
            self.store.clone(),
            runners(),
        )
    }

    async fn state(&self) -> State {
        self.extensions.list().await.unwrap().remove(0).state
    }

    /// What is in the extensions' folder, by name.
    fn on_disk(&self) -> Vec<String> {
        let Ok(dir) = std::fs::read_dir(self.dir.path().join("extensions")) else {
            return Vec::new();
        };
        dir.map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect()
    }
}

#[tokio::test]
async fn an_added_extension_is_on_and_gives_its_snippets() {
    let rig = Rig::of(pack()).await;
    assert_eq!(rig.state().await, State::Available);
    assert!(rig.extensions.snippets().await.unwrap().is_empty());

    rig.extensions.add("pack").await.unwrap();

    assert_eq!(rig.state().await, State::On);
    let packs = rig.extensions.snippets().await.unwrap();
    assert_eq!(packs.len(), 1);
    assert_eq!(
        (packs[0].extension_id.as_str(), packs[0].name.as_str()),
        ("pack", "Pack")
    );
    let [snippet] = &packs[0].snippets[..] else {
        panic!("{packs:?}")
    };
    assert_eq!(snippet.prefixes, ["imp"]);
    assert_eq!(snippet.body, "import $2 from '$1'\n$0");
    assert_eq!(snippet.description, "Import a module");
    assert_eq!(
        snippet.languages.as_deref().unwrap(),
        ["javascript", "typescript"]
    );
}

#[tokio::test]
async fn one_turned_off_gives_nothing_and_stays_off_after_a_restart() {
    let bytes = pack();
    let rig = Rig::of(bytes.clone()).await;
    rig.extensions.add("pack").await.unwrap();
    rig.extensions.set("pack", false).await.unwrap();
    assert!(rig.extensions.snippets().await.unwrap().is_empty());

    let again = rig.again(entry(&bytes));
    assert_eq!(again.list().await.unwrap()[0].state, State::Off);
    again.set("pack", true).await.unwrap();
    assert_eq!(again.snippets().await.unwrap().len(), 1);
}

#[tokio::test]
async fn a_removed_one_leaves_nothing_and_is_on_when_it_is_added_again() {
    let rig = Rig::of(pack()).await;
    rig.extensions.add("pack").await.unwrap();
    rig.extensions.set("pack", false).await.unwrap();
    rig.extensions.remove("pack").await.unwrap();
    assert_eq!(rig.state().await, State::Available);
    assert!(rig.on_disk().is_empty(), "{:?}", rig.on_disk());

    rig.extensions.add("pack").await.unwrap();
    assert_eq!(rig.state().await, State::On);
}

#[tokio::test]
async fn adding_twice_downloads_once() {
    let rig = Rig::of(pack()).await;
    let (a, b) = tokio::join!(rig.extensions.add("pack"), rig.extensions.add("pack"));
    a.unwrap();
    b.unwrap();
    assert_eq!(rig.store.asked.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_file_other_than_the_pinned_one_is_never_opened() {
    let other = vsix(&[("extension/package.json", "{}")]);
    let rig = Rig::new(&pack(), Some(other)).await;
    assert!(matches!(
        rig.extensions.add("pack").await,
        Err(ExtensionError::Changed)
    ));
    assert_eq!(rig.state().await, State::Available);
    assert!(rig.on_disk().is_empty(), "{:?}", rig.on_disk());
}

#[tokio::test]
async fn without_a_network_it_says_so() {
    let rig = Rig::new(&pack(), None).await;
    assert!(matches!(
        rig.extensions.add("pack").await,
        Err(ExtensionError::Offline)
    ));
    assert_eq!(rig.state().await, State::Available);
}

#[tokio::test]
async fn a_path_that_leaves_the_folder_is_refused() {
    let rig = Rig::of(vsix(&[
        ("extension/package.json", MANIFEST),
        ("extension/../../../out.txt", "x"),
    ]))
    .await;
    assert!(matches!(
        rig.extensions.add("pack").await,
        Err(ExtensionError::Unreadable(_))
    ));
    assert!(!rig.dir.path().join("out.txt").exists());
    assert!(rig.on_disk().is_empty(), "{:?}", rig.on_disk());
}

#[tokio::test]
async fn a_link_is_refused() {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    zip.start_file("extension/package.json", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(MANIFEST.as_bytes()).unwrap();
    zip.add_symlink("extension/snippets", "/etc", SimpleFileOptions::default())
        .unwrap();
    let rig = Rig::of(zip.finish().unwrap().into_inner()).await;
    assert!(matches!(
        rig.extensions.add("pack").await,
        Err(ExtensionError::Unreadable(_))
    ));
}

#[tokio::test]
async fn what_unpacks_to_more_than_an_extension_may_is_refused() {
    let big = "0".repeat(super::MAX_UNPACKED as usize + 1);
    let rig = Rig::of(vsix(&[
        ("extension/package.json", MANIFEST),
        ("extension/big", &big),
    ]))
    .await;
    assert!(matches!(
        rig.extensions.add("pack").await,
        Err(ExtensionError::Unreadable(_))
    ));
}

#[tokio::test]
async fn a_stop_halfway_leaves_nothing_after_the_next_add() {
    let rig = Rig::of(pack()).await;
    for left in [".staging-1-1/tree", ".trash-1/snippets"] {
        std::fs::create_dir_all(rig.dir.path().join("extensions").join(left)).unwrap();
    }
    assert_eq!(rig.state().await, State::Available);
    rig.extensions.add("pack").await.unwrap();
    assert_eq!(rig.on_disk(), ["pack"]);
}

#[tokio::test]
async fn a_new_version_in_the_list_waits_until_it_is_taken() {
    let bytes = pack();
    let rig = Rig::of(bytes.clone()).await;
    rig.extensions.add("pack").await.unwrap();
    let newer = Entry {
        version: "2.0.0".into(),
        ..entry(&bytes)
    };
    let again = rig.again(newer);
    let listed = again.list().await.unwrap().remove(0);
    assert_eq!(
        (listed.state, listed.version.as_str()),
        (State::On, "1.0.0")
    );
    assert_eq!(listed.update.as_deref(), Some("2.0.0"));

    again.add("pack").await.unwrap();
    let listed = again.list().await.unwrap().remove(0);
    assert_eq!((listed.version.as_str(), listed.update), ("2.0.0", None));
}

/// Serves nothing until it is let go.
struct Slow(tokio::sync::Semaphore);

#[async_trait::async_trait]
impl Fetch for Slow {
    async fn fetch(&self, _: &str, _: &Path, _: &Progress) -> Result<(), FetchError> {
        self.0.acquire().await.unwrap().forget();
        Err(FetchError::Offline("no route".into()))
    }
}

#[tokio::test]
async fn one_being_updated_is_busy_and_stays_on_when_that_fails() {
    let bytes = pack();
    let rig = Rig::of(bytes.clone()).await;
    rig.extensions.add("pack").await.unwrap();
    let slow = Arc::new(Slow(tokio::sync::Semaphore::new(0)));
    let again = Extensions::with(
        rig.dir.path().join("extensions"),
        rig.db.conn.clone(),
        vec![Entry {
            version: "2.0.0".into(),
            ..entry(&bytes)
        }],
        slow.clone(),
        runners(),
    );
    let stands = || async {
        let e = again.list().await.unwrap().remove(0);
        (e.state, e.busy, e.version)
    };
    let mut changes = again.changes();
    let watch = async {
        changes.changed().await.unwrap();
        assert_eq!(stands().await, (State::On, true, "1.0.0".into()));
        slow.0.add_permits(1);
    };
    let (added, ()) = tokio::join!(again.add("pack"), watch);
    assert!(matches!(added, Err(ExtensionError::Offline)));
    assert_eq!(stands().await, (State::On, false, "1.0.0".into()));
}

#[tokio::test]
async fn an_update_keeps_one_that_is_off_off() {
    let bytes = pack();
    let rig = Rig::of(bytes.clone()).await;
    rig.extensions.add("pack").await.unwrap();
    rig.extensions.set("pack", false).await.unwrap();
    let again = rig.again(Entry {
        version: "2.0.0".into(),
        ..entry(&bytes)
    });
    again.add("pack").await.unwrap();
    assert_eq!(again.list().await.unwrap()[0].state, State::Off);
}

#[tokio::test]
async fn snippets_name_their_own_languages_where_the_file_has_none() {
    let rig = Rig::of(vsix(&[
        ("extension/package.json", r#"{"contributes":{"snippets":[{"path":"./all.code-snippets"}]}}"#),
        (
            "extension/all.code-snippets",
            "\u{feff}{\"a\":{\"prefix\":[\"a\",\"aa\"],\"body\":\"A\",\"scope\":\"typescript, typescriptreact\"},\"b\":{\"prefix\":\"b\",\"body\":\"B\"}}",
        ),
    ]))
    .await;
    rig.extensions.add("pack").await.unwrap();
    let snippets = rig.extensions.snippets().await.unwrap().remove(0).snippets;
    assert_eq!(snippets[0].prefixes, ["a", "aa"]);
    assert_eq!(
        snippets[0].languages.as_deref().unwrap(),
        ["typescript", "typescriptreact"]
    );
    assert_eq!(snippets[1].languages, None);
}

#[tokio::test]
async fn snippet_files_are_read_as_vs_code_reads_them() {
    let rig = Rig::of(vsix(&[
        (
            "extension/package.json",
            r#"{"contributes":{"snippets":[
                {"language":"php","path":"./commented.json"},
                {"language":"go","path":"./grouped.json"}
            ]}}"#,
        ),
        (
            "extension/commented.json",
            r#"{
                // Routes
                "get": {"prefix": "get", "body": ["// a comment of its own,", "}"],}, /* more
                to come */
            }"#,
        ),
        (
            "extension/grouped.json",
            r#"{"_comment":"by scope",".source.go":{"import":{"prefix":"im","body":"import"},"none":{"prefix":["","fn"],"body":"func"},"blank":{"prefix":"","body":"x"}}}"#,
        ),
    ]))
    .await;
    rig.extensions.add("pack").await.unwrap();
    let snippets = rig.extensions.snippets().await.unwrap().remove(0).snippets;
    let mut read: Vec<(String, &str, &str)> = snippets
        .iter()
        .map(|s| {
            let languages = s.languages.as_deref().unwrap();
            (s.prefixes.join(" "), s.body.as_str(), languages[0].as_str())
        })
        .collect();
    read.sort();
    assert_eq!(
        read,
        [
            ("fn".into(), "func", "go"),
            ("get".into(), "// a comment of its own,\n}", "php"),
            ("im".into(), "import", "go"),
        ]
    );
}

#[tokio::test]
async fn what_cannot_be_read_is_left_out_and_the_rest_is_given() {
    let rig = Rig::of(vsix(&[
        (
            "extension/package.json",
            r#"{"contributes":{"snippets":[
                {"language":"css","path":"./broken.json"},
                {"language":"css","path":"../../../secret.json"},
                {"language":"css","path":"./missing.json"},
                {"language":"css","path":"./good.json"}
            ]}}"#,
        ),
        ("extension/broken.json", "{"),
        ("extension/good.json", r#"{"no body":{"prefix":"x"},"no prefix":{"body":"x"},"good":{"prefix":"g","body":"G"}}"#),
    ]))
    .await;
    std::fs::write(
        rig.dir.path().join("secret.json"),
        r#"{"s":{"prefix":"s","body":"S"}}"#,
    )
    .unwrap();
    rig.extensions.add("pack").await.unwrap();
    let snippets = rig.extensions.snippets().await.unwrap().remove(0).snippets;
    assert_eq!(snippets.len(), 1);
    assert_eq!(snippets[0].body, "G");
}

#[tokio::test]
async fn one_that_is_not_in_the_list_is_not_found() {
    let rig = Rig::of(pack()).await;
    assert!(matches!(
        rig.extensions.add("../pack").await,
        Err(ExtensionError::Unknown)
    ));
    assert!(matches!(
        rig.extensions.remove("other").await,
        Err(ExtensionError::Unknown)
    ));
    assert!(matches!(
        rig.extensions.set("other", true).await,
        Err(ExtensionError::Unknown)
    ));
}

#[tokio::test]
async fn one_that_is_not_added_cannot_be_turned_on() {
    let rig = Rig::of(pack()).await;
    assert!(matches!(
        rig.extensions.set("pack", true).await,
        Err(ExtensionError::Unknown)
    ));
}

#[test]
fn the_list_holds_what_zwiim_may_offer() {
    let entries = catalog::entries();
    assert_eq!(entries.len(), 17);
    let mut seen = std::collections::HashSet::new();
    for e in entries {
        assert!(seen.insert(&e.id), "{} is listed twice", e.id);
        assert!(
            e.id.chars().all(|c| c.is_ascii_lowercase() || c == '-'),
            "{}",
            e.id
        );
        assert!(e.url.starts_with("https://open-vsx.org/"), "{}", e.id);
        assert!(e.url.contains(&e.version), "{}", e.id);
        assert_eq!(e.sha256.len(), 64, "{}", e.id);
        assert_eq!(
            e.kind == Kind::Formatter,
            !e.languages.is_empty(),
            "{}",
            e.id
        );
        assert!(
            e.line_languages.iter().all(|l| e.languages.contains(l)),
            "{}",
            e.id
        );
        assert!(
            ["MIT", "Apache-2.0"].contains(&e.license.as_str()),
            "{}: look at what its license asks for",
            e.id
        );
        assert_eq!(
            e.page(),
            format!(
                "https://open-vsx.org/extension/{}",
                e.store_id.replacen('.', "/", 1)
            )
        );
    }
}

/// `cargo test -p zwiim-host --lib every_listed -- --ignored`: before a change to the list.
#[tokio::test]
#[ignore = "downloads from open-vsx.org"]
async fn every_listed_extension_is_there_and_gives_snippets() {
    let dir = tempfile::tempdir().unwrap();
    let db = fresh_in_memory_db().await;
    let extensions = Extensions::new(dir.path().join("extensions"), db.conn.clone());
    for e in catalog::entries() {
        extensions
            .add(&e.id)
            .await
            .unwrap_or_else(|err| panic!("{}: {err}", e.id));
    }
    let packs = extensions.snippets().await.unwrap();
    let counts: Vec<(&str, usize)> = packs
        .iter()
        .map(|p| (p.extension_id.as_str(), p.snippets.len()))
        .collect();
    assert_eq!(
        counts,
        [
            ("javascript-snippets", 44),
            ("react-snippets", 220),
            ("angular-snippets", 78),
            ("vue-snippets", 490),
            ("nextjs-snippets", 100),
            ("nestjs-snippets", 136),
            ("vitest-snippets", 73),
            ("python-snippets", 615),
            ("go-snippets", 55),
            ("php-snippets", 44),
            ("laravel-snippets", 504),
            ("ruby-snippets", 23),
            ("flutter-snippets", 37),
            ("swift-snippets", 19),
            ("shell-snippets", 278),
            ("markdown-snippets", 19),
        ]
    );
}

/// The real Prettier, in the real sandbox, on a file of each language it is listed for.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "downloads from open-vsx.org"]
async fn prettier_formats_each_language_it_is_listed_for() {
    let dir = tempfile::tempdir().unwrap();
    let db = fresh_in_memory_db().await;
    let extensions = Extensions::new(dir.path().join("extensions"), db.conn.clone());
    extensions.add("prettier").await.unwrap();
    let root = dir.path().join("w");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join(".prettierrc"), r#"{"singleQuote":true}"#).unwrap();
    std::fs::write(root.join(".prettierignore"), "left.ts").unwrap();
    let format = |name: &'static str, language: &'static str, text: &'static str, range| {
        let (extensions, root) = (&extensions, &root);
        async move {
            let (language, text) = (language.into(), text.into());
            let done = extensions.format(root, Path::new(name), language, text, range);
            done.await.unwrap().formatted
        }
    };
    let samples = [
        ("a.js", "javascript", "a( \"b\" )", "a('b');\n"),
        (
            "a.jsx",
            "javascriptreact",
            "a=<b   c='d'/>",
            "a = <b c=\"d\" />;\n",
        ),
        ("a.ts", "typescript", "let a:string", "let a: string;\n"),
        (
            "a.tsx",
            "typescriptreact",
            "let a:B=<b/>",
            "let a: B = <b />;\n",
        ),
        ("a.css", "css", "a{b:c}", "a {\n  b: c;\n}\n"),
        ("a.pcss", "postcss", "a{b:c}", "a {\n  b: c;\n}\n"),
        ("a.less", "less", "a{.b()}", "a {\n  .b();\n}\n"),
        ("a.scss", "scss", "a{b:$c}", "a {\n  b: $c;\n}\n"),
        ("a.html", "html", "<p   >a</p>", "<p>a</p>\n"),
        (
            "a.vue",
            "vue",
            "<template><p   >a</p></template>",
            "<template><p>a</p></template>\n",
        ),
        ("a.json", "json", "{\"a\":1}", "{ \"a\": 1 }\n"),
        ("a.jsonc", "jsonc", "{\"a\":1}//b", "{ \"a\": 1 } //b\n"),
        ("a.json5", "json5", "{a:1}", "{ a: 1 }\n"),
        ("a.md", "markdown", "* a", "- a\n"),
        ("a.mdx", "mdx", "* a", "- a\n"),
        ("a.yml", "yaml", "a:   1", "a: 1\n"),
        ("a.graphql", "graphql", "{a}", "{\n  a\n}\n"),
        ("a.hbs", "handlebars", "{{a   }}", "{{a}}"),
    ];
    for (name, language, text, want) in samples {
        match format(name, language, text, None).await {
            Formatted::Formatted { text, by } => {
                assert_eq!(text, want, "{name}");
                assert_eq!(by.version.as_deref(), Some("3.7.4"));
            }
            other => panic!("{name}: {other:?}"),
        }
    }
    let listed = &catalog::entries()[0].languages;
    assert_eq!(listed.len(), samples.len());

    let text = "a( 1 )\nb( 2 )\nc( 3 )\n";
    let some = format("b.ts", "typescript", text, Some((7, 13))).await;
    assert!(matches!(some, Formatted::Formatted { text, .. } if text == "a( 1 )\nb(2);\nc( 3 )\n"));
    let left = format("left.ts", "typescript", "a( 1 )", None).await;
    assert!(matches!(left, Formatted::Ignored { .. }), "{left:?}");
    let broken = format("c.ts", "typescript", "a;\nlet = (;", None).await;
    assert!(
        matches!(broken, Formatted::Failed { line: Some(2), .. }),
        "{broken:?}"
    );
    std::fs::write(root.join(".prettierrc"), "{").unwrap();
    let settings = format("c.ts", "typescript", "a", None).await;
    assert!(
        matches!(&settings, Formatted::Failed { line: None, why, .. } if why.contains(".prettierrc")),
        "{settings:?}"
    );
}
