//! Real Node in the real sandbox, with an extension made for this that behaves as Prettier's does: what it makes of a file
//! is told by its log and its mark in the status bar. Each test prints why and passes where there is no Node new enough.

use super::*;

const MANIFEST: &str = r#"{"type":"module","main":"./x.js","contributes":{"configuration":[{"properties":{"x.loud":{"default":true}}}]}}"#;
/// What it does is the first word of the file; else it sets the text in capitals.
const EXTENSION: &str = r#"
import { Range, TextEdit, languages, window, workspace } from "vscode";
import fs from "node:fs";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";

const tried = async (f) => { try { await f(); return "done"; } catch (e) { return e.code ?? e.message; } };
const connect = (port, host) => new Promise((ok, no) => net.connect(port, host, ok).on("error", no));

export async function activate() {
  const out = window.createOutputChannel("X"), bar = window.createStatusBarItem();
  const say = (level, text, more) => { out.appendLine(`["${level}" - 1:00:00 PM] ${text}`); if (more) out.appendLine(more); };
  async function edits(doc, from, to) {
    const text = doc.getText(), [word, arg] = text.trim().split(" ");
    const own = join(dirname(doc.fileName), "node_modules/prettier");
    let use = { version: "1.0.0" };
    if (fs.existsSync(own)) use = { modulePath: own, version: JSON.parse(fs.readFileSync(join(own, "package.json"))).version };
    say("INFO", "PrettierInstance:", JSON.stringify(use));
    const all = (t) => [TextEdit.replace(new Range(doc.positionAt(from), doc.positionAt(to)), t)];
    bar.text = "$(check) X";
    if (word === "print") { console.log("{}"); process.stdout.write("{}\n"); }
    if (word === "ignore") return (bar.text = "$(x) X"), [];
    if (word === "mistake") return (bar.text = "$(alert) X"), say("ERROR", "Error formatting document."), say("ERROR", "')' expected. (12:5)\n> 12 | x"), [];
    if (word === "settings") return (bar.text = "$(alert) X"), say("ERROR", "Invalid configuration"), say("ERROR", `YAML Error in ${doc.fileName}:\nExpected more (3:1)`), [];
    if (word === "plugin") await import("prettier-plugin-nope");
    if (word === "unknown") workspace.openTextDocument("x");
    if (word === "hang") await new Promise((r) => setTimeout(r, 60_000));
    if (word === "grow") { const kept = []; for (;;) { kept.push(Buffer.alloc(1 << 24, 1)); await new Promise((r) => setTimeout(r, 5)); } }
    if (word === "die") process.exit(3);
    if (word === "slow") await new Promise((r) => setTimeout(r, 1500));
    if (word === "later") { const kept = []; setInterval(() => kept.push(Buffer.alloc(1 << 25, 1)), 20); }
    if (word === "timer") setInterval(() => {}, 1000);
    if (word === "settle") return all((await import(join(dirname(doc.fileName), "settings.mjs"))).default);
    if (word === "local") await import(join(dirname(doc.fileName), "nope.js"));
    if (word === "pid" || word === "timer") return all(String(process.pid));
    if (word === "try") {
      const root = workspace.workspaceFolders[0].uri.fsPath;
      return all(JSON.stringify({
        read: await tried(() => fs.readFileSync(doc.fileName)),
        tmp: await tried(() => fs.writeFileSync(process.env.TMPDIR + "/a", "")),
        write: await tried(() => fs.writeFileSync(root + "/new.txt", "")),
        change: await tried(() => fs.writeFileSync(doc.fileName, "")),
        itself: await tried(() => fs.writeFileSync(new URL("x.js", import.meta.url), "")),
        beside: await tried(() => fs.readFileSync(root + "/../secret.txt")),
        listen: await tried(() => new Promise((ok, no) => net.createServer().on("error", no).listen(0, "127.0.0.1", ok))),
        connect: await tried(() => connect(Number(arg), "127.0.0.1")),
        out: await tried(() => connect(443, "1.1.1.1")),
        start: await tried(() => { const { error } = spawnSync("/bin/sh", ["-c", "true"]); if (error) throw error; }),
      }));
    }
    return all(text.slice(from, to).toUpperCase().replaceAll("\r", ""));
  }
  languages.registerDocumentFormattingEditProvider([], { provideDocumentFormattingEdits: (d) => edits(d, 0, d.getText().length) });
  languages.registerDocumentRangeFormattingEditProvider([], { provideDocumentRangeFormattingEdits: (d, r) => edits(d, d.offsetAt(r.start), d.offsetAt(r.end)) });
}
"#;

struct Rig {
    tmp: tempfile::TempDir,
    runners: Runners,
}

impl Rig {
    async fn new(limits: Limits) -> Option<Self> {
        let runtimes = Arc::new(Runtimes::of_this_computer());
        if let Err(why) = seatbelt::supported() {
            eprintln!("skipped: {why}");
            return None;
        }
        let RuntimeState::Ready(_) = runtimes.state(RuntimeKind::Node).await else {
            eprintln!("skipped: no Node at the minimum version");
            return None;
        };
        let tmp = tempfile::tempdir().unwrap();
        for dir in ["x", "w", "w2", "w3"] {
            std::fs::create_dir(tmp.path().join(dir)).unwrap();
        }
        std::fs::write(tmp.path().join("x/package.json"), MANIFEST).unwrap();
        std::fs::write(tmp.path().join("x/x.js"), EXTENSION).unwrap();
        std::fs::write(tmp.path().join("secret.txt"), "s").unwrap();
        Some(Self {
            tmp,
            runners: Runners::new(Arc::new(seatbelt::Seatbelt), runtimes, limits),
        })
    }

    fn worktree(&self, name: &str) -> PathBuf {
        zwiim_platform::paths::resolve(self.tmp.path())
            .unwrap()
            .join(name)
    }

    async fn ask(
        &self,
        worktree: &str,
        text: &str,
        range: Option<(u32, u32)>,
    ) -> Result<Formatted, RunError> {
        let root = self.worktree(worktree);
        let request = Request {
            path: root.join("a.ts"),
            language: "typescript".into(),
            text: text.into(),
            range,
        };
        self.runners
            .format("x", &self.tmp.path().join("x"), &root, &request)
            .await
    }

    async fn text(&self, worktree: &str, text: &str) -> String {
        match self.ask(worktree, text, None).await.unwrap() {
            Formatted::Formatted { text, .. } => text,
            other => panic!("{other:?}"),
        }
    }
}

fn failed(why: &str, line: Option<u32>) -> impl Fn(Formatted) -> bool + '_ {
    move |f| matches!(f, Formatted::Failed { why: w, line: l, .. } if w == why && l == line)
}

#[tokio::test]
async fn a_file_is_set_out_and_keeps_its_line_endings() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    assert_eq!(rig.text("w", "a\nb\n").await, "A\nB\n");
    assert_eq!(rig.text("w", "a\r\né😀b\r\n").await, "A\r\nÉ😀B\r\n");
    // What it prints is no answer.
    assert_eq!(rig.text("w", "print").await, "PRINT");
}

#[tokio::test]
async fn some_lines_are_set_out_counted_as_javascript_counts() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let lines = |f| match f {
        Formatted::Formatted { text, .. } => text,
        other => panic!("{other:?}"),
    };
    let text = "😀 one\ntwo\nthree";
    let done = rig.ask("w", text, Some((7, 10))).await.unwrap();
    assert_eq!(lines(done), "😀 one\nTWO\nthree");
    // Asked for from the first character, Prettier would take the whole file.
    let done = rig.ask("w", "one\ntwo", Some((0, 3))).await.unwrap();
    assert_eq!(lines(done), "oNE\ntwo");
}

#[tokio::test]
async fn why_nothing_was_done_is_told_apart() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let ask = |text: &'static str| {
        let rig = &rig;
        async move { rig.ask("w", text, None).await.unwrap() }
    };
    assert!(matches!(ask("ignore").await, Formatted::Ignored { .. }));
    assert!(failed("')' expected.", Some(12))(ask("mistake").await));
    // A line of the settings is not one of the file.
    assert!(failed("YAML Error in a.ts: Expected more (3:1)", None)(
        ask("settings").await
    ));
    assert!(failed(
        "prettier-plugin-nope isn’t installed in this worktree",
        None
    )(ask("plugin").await));
    assert!(failed(
        "Zwiim has no vscode.workspace.openTextDocument",
        None
    )(ask("unknown").await));
    // And it goes on.
    assert_eq!(rig.text("w", "a").await, "A");
}

#[tokio::test]
async fn it_can_read_the_worktree_and_do_nothing_else() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let here = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::fs::write(rig.worktree("w").join("a.ts"), "a").unwrap();
    let port = here.local_addr().unwrap().port();
    let said = rig.text("w", &format!("try {port}")).await;
    let said: serde_json::Value = serde_json::from_str(&said).unwrap();
    for (what, came) in said.as_object().unwrap() {
        let allowed = ["read", "tmp"].contains(&what.as_str());
        assert_eq!(came, if allowed { "done" } else { "EPERM" }, "{what}");
    }
    assert_eq!(std::fs::read(rig.worktree("w").join("a.ts")).unwrap(), b"a");
}

#[tokio::test]
async fn the_project_s_own_is_named_and_loaded_again_when_it_changes() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let by = |f: Formatted| match f {
        Formatted::Formatted { by, .. } => by,
        other => panic!("{other:?}"),
    };
    let of = |version: &str, own, wanted| By {
        version: Some(version.into()),
        own,
        wanted,
    };
    let root = rig.worktree("w");
    let ask = || async { by(rig.ask("w", "a", None).await.unwrap()) };
    assert_eq!(ask().await, of("1.0.0", false, false));

    std::fs::write(
        root.join("package.json"),
        r#"{"devDependencies":{"prettier":"^2"}}"#,
    )
    .unwrap();
    assert_eq!(ask().await, of("1.0.0", false, true));

    let own = root.join("node_modules/prettier");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("package.json"), r#"{"version":"2.0.0"}"#).unwrap();
    assert_eq!(ask().await, of("2.0.0", true, false));
    let before = rig.text("w", "pid").await;
    assert_eq!(rig.text("w", "pid").await, before);

    let file = std::fs::File::options()
        .write(true)
        .open(own.join("package.json"))
        .unwrap();
    file.set_modified(std::time::SystemTime::UNIX_EPOCH)
        .unwrap();
    assert_ne!(rig.text("w", "pid").await, before);
}

#[tokio::test]
async fn one_that_hangs_grows_or_ends_is_stopped_and_the_next_is_fresh() {
    let limits = Limits {
        next: Duration::from_secs(2),
        memory: 300 * 1024 * 1024,
        ..Default::default()
    };
    let Some(rig) = Rig::new(limits).await else {
        return;
    };
    let mut pid = rig.text("w", "pid").await;
    for (text, want) in [("hang", "Slow"), ("grow", "Memory"), ("die", "Broken")] {
        let e = rig.ask("w", text, None).await.unwrap_err();
        assert!(format!("{e:?}").starts_with(want), "{text}: {e:?}");
        let next = rig.text("w", "pid").await;
        assert_ne!(next, pid, "{text}");
        pid = next;
    }
}

/// Process `pid` is gone within a few seconds.
async fn ends(pid: &str) -> bool {
    let pid: i32 = pid.parse().unwrap();
    for _ in 0..50 {
        // SAFETY: signal 0 only asks whether it is there.
        if unsafe { libc::kill(pid, 0) } != 0 {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

#[tokio::test]
async fn it_is_gone_once_nothing_is_asked_of_it() {
    let limits = Limits {
        idle: Duration::from_millis(800),
        ..Default::default()
    };
    let Some(rig) = Rig::new(limits).await else {
        return;
    };
    let pid = rig.text("w", "pid").await;
    assert_eq!(rig.runners.running(), 1);
    assert!(ends(&pid).await);
    assert_eq!(rig.runners.running(), 0);
    assert_ne!(rig.text("w", "pid").await, pid);
}

#[tokio::test]
async fn a_third_stops_the_one_unused_longest_and_turning_it_off_stops_all() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let one = rig.text("w", "pid").await;
    let two = rig.text("w2", "pid").await;
    assert_eq!(rig.text("w", "pid").await, one);
    let three = rig.text("w3", "pid").await;
    assert!(ends(&two).await);
    assert_eq!(rig.text("w", "pid").await, one);
    rig.runners.stop("x");
    assert!(ends(&one).await && ends(&three).await);
}

#[tokio::test]
async fn an_answer_nobody_waited_for_is_not_the_next_one_s() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    rig.text("w", "a").await;
    let slow = rig.ask("w", "slow", None);
    assert!(tokio::time::timeout(Duration::from_millis(300), slow)
        .await
        .is_err());
    assert_eq!(rig.text("w", "b").await, "B");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(rig.text("w", "c").await, "C");
}

#[tokio::test]
async fn every_character_goes_through() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let text = "a\u{2028}b\u{2029}c\u{85}\u{0}\u{feff}";
    assert_eq!(rig.text("w", text).await, text.to_uppercase());
}

#[tokio::test]
async fn one_that_grows_after_its_answer_is_stopped() {
    let limits = Limits {
        memory: 300 * 1024 * 1024,
        ..Default::default()
    };
    let Some(rig) = Rig::new(limits).await else {
        return;
    };
    let pid = rig.text("w", "pid").await;
    rig.text("w", "later").await;
    assert!(ends(&pid).await);
}

#[tokio::test]
async fn it_ends_with_the_host_whatever_the_project_left_running() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let pid = rig.text("w", "timer").await;
    // A Host that is killed stops nothing; all that reaches the process is the end of its input.
    let slot = rig.runners.slots.lock().unwrap()[0].clone();
    let mut process = slot.process.lock().await;
    let Process { ask, .. } = process.as_mut().unwrap();
    ask.shutdown().await.unwrap();
    let unused = std::mem::replace(ask, {
        let mut other = tokio::process::Command::new("/usr/bin/true")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        other.stdin.take().unwrap()
    });
    drop(unused);
    // Reaped here, or it would be there as a zombie.
    let child = &mut process.as_mut().unwrap().child;
    tokio::time::timeout(Duration::from_secs(5), child.wait())
        .await
        .expect("it ended")
        .unwrap();
    assert!(ends(&pid).await);
}

#[tokio::test]
async fn no_more_than_two_run_however_many_are_asked_at_once() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    for name in ["w4", "w5"] {
        std::fs::create_dir(rig.worktree(name)).unwrap();
    }
    let all = ["w", "w2", "w3", "w4", "w5"].map(|w| rig.text(w, "slow"));
    let most = async {
        let mut most = 0;
        loop {
            most = most.max(rig.runners.alive());
            tokio::time::sleep(Duration::from_millis(20)).await;
            if most > 2 {
                return most;
            }
        }
    };
    tokio::select! {
        done = futures::future::join_all(all) => assert_eq!(done, ["SLOW"; 5]),
        most = most => panic!("{most} ran at once"),
    }
}

#[tokio::test]
async fn one_turned_off_while_it_formats_does_not_stay() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let pid = rig.text("w", "pid").await;
    let (slow, next, ()) = tokio::join!(rig.text("w", "slow"), rig.text("w", "pid"), async {
        tokio::time::sleep(Duration::from_millis(200)).await;
        rig.runners.stop("x");
    });
    assert_eq!(slow, "SLOW");
    assert_ne!(next, pid);
    assert!(ends(&pid).await);
    // What came after is one that can be stopped.
    rig.runners.stop("x");
    assert!(ends(&next).await);
}

#[tokio::test]
async fn what_the_project_s_settings_bring_in_is_read_again_when_it_changes() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let root = rig.worktree("w");
    let write = |name: &str, text: &str| {
        let path = root.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write(
        "settings.mjs",
        "import { createRequire } from 'node:module'; import a from './a.mjs'; const r = createRequire(import.meta.url); export default a + r('./b.cjs') + r('kept');",
    );
    write("a.mjs", "export default 'a1 ';");
    // With the wrong kind of hook, Node 22 has no `require.extensions`, which older packages read.
    write(
        "b.cjs",
        "Object.keys(require.extensions); module.exports = 'b1 ';",
    );
    write("node_modules/kept/package.json", r#"{"version":"1.0.0"}"#);
    write("node_modules/kept/index.js", "module.exports = 'k1';");
    assert_eq!(rig.text("w", "settle").await, "a1 b1 k1");
    write("a.mjs", "export default 'a2 again ';");
    assert_eq!(rig.text("w", "settle").await, "a2 again b1 k1");
    write("b.cjs", "module.exports = 'b2 again ';");
    assert_eq!(rig.text("w", "settle").await, "a2 again b2 again k1");
    write("node_modules/kept/index.js", "module.exports = 'k2';");
    write(
        "node_modules/kept/package.json",
        r#"{"version":"1.0.1", "x": 1}"#,
    );
    assert_eq!(rig.text("w", "settle").await, "a2 again b2 again k2");
}

#[tokio::test]
async fn a_missing_file_is_named_from_the_worktree() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    let done = rig.ask("w", "local", None).await.unwrap();
    assert!(failed("nope.js wasn’t found", None)(done));
}

#[tokio::test]
async fn a_first_line_with_little_on_it_is_not_the_whole_file() {
    let Some(rig) = Rig::new(Limits::default()).await else {
        return;
    };
    for range in [(0, 0), (0, 1)] {
        let done = rig.ask("w", "abc\ndef", Some(range)).await.unwrap();
        assert!(
            matches!(&done, Formatted::Formatted { text, .. } if text == "aBc\ndef"),
            "{done:?}"
        );
    }
}
