//! The Host's start-up log, for Desktop's "Couldn't start" screen (UI revamp
//! H5.3): `zwiim-host --startup-log` prints it, so it can be read when the Host
//! itself won't start, without the protocol.
//!
//! It is the end of the newest `zwiim-host.<date>.log`, one readable line per
//! record (`time LEVEL message`), runs of the same line folded into one, and
//! scrubbed: key-shaped words ([`crate::redact::scrub_secrets`]), bearer
//! tokens and `token=` / `key=` values, and the home folder as `~`.

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// The most lines printed.
pub const MAX_LINES: usize = 200;
/// How much of the end of the file is read.
const TAIL_BYTES: u64 = 512 * 1024;

/// The newest `<prefix>.<date>.log` in `dir`.
fn newest(dir: &Path, prefix: &str) -> Option<PathBuf> {
    let start = format!("{prefix}.");
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(&start) && n.ends_with(".log"))
        })
        // The date in the name sorts by day, newest last.
        .max()
}

/// The last [`TAIL_BYTES`] of `path`, from its first whole line.
fn tail(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let from = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(from))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Ok(match (from > 0, text.find('\n')) {
        (true, Some(nl)) => text[nl + 1..].to_string(),
        _ => text,
    })
}

/// One JSON record as `time LEVEL message`; a line that isn't one stays as it
/// is.
fn readable(line: &str) -> String {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return line.to_string();
    };
    let field = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("");
    let message = v
        .get("fields")
        .and_then(|f| f.get("message"))
        .and_then(|m| m.as_str())
        .unwrap_or("");
    let time = field("timestamp");
    // `2026-11-30T00:06:15.228457Z` to the second.
    let time = time.get(..19).unwrap_or(time).replace('T', " ");
    format!("{time} {:<5} {message}", field("level"))
}

/// The value after each `marker`, up to the next space, quote or `&`, as
/// `<redacted>`.
fn hide_after(line: &str, marker: &str) -> String {
    let lower = line.to_ascii_lowercase();
    let mut out = String::with_capacity(line.len());
    let mut at = 0;
    while let Some(found) = lower[at..].find(marker) {
        let start = at + found + marker.len();
        out.push_str(&line[at..start]);
        let len = line[start..]
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '&' | ','))
            .unwrap_or(line.len() - start);
        if len > 0 {
            out.push_str("<redacted>");
        }
        at = start + len;
    }
    out.push_str(&line[at..]);
    out
}

/// `line` with secrets taken out and `home` shown as `~`.
pub fn scrub(line: &str, home: Option<&str>) -> String {
    let mut line = crate::redact::scrub_secrets(line).into_owned();
    // Query and form values, JSON fields (`"access_token":"…"`, `"api_key": "…"`)
    // and HTTP credentials; each value ends at a space, quote, `&` or `,`.
    const MARKERS: &[&str] = &[
        "bearer ",
        "basic ",
        "authorization: ",
        "token=",
        "key=",
        "secret=",
        "password=",
        "token\":\"",
        "token\": \"",
        "key\":\"",
        "key\": \"",
        "secret\":\"",
        "secret\": \"",
        "password\":\"",
        "password\": \"",
    ];
    for marker in MARKERS {
        line = hide_after(&line, marker);
    }
    match home.filter(|h| h.len() > 1) {
        Some(home) => line.replace(home, "~"),
        None => line,
    }
}

/// The start-up log of the Host whose logs are in `dir` (`prefix`
/// `zwiim-host`), at most [`MAX_LINES`] lines, or a sentence saying why there
/// is none.
pub fn read(dir: &Path, prefix: &str) -> String {
    let Some(path) = newest(dir, prefix) else {
        return "The Host hasn't written a log on this Mac yet.".to_string();
    };
    let text = match tail(&path) {
        Ok(text) => text,
        Err(e) => return format!("The Host's log couldn't be read: {e}"),
    };
    let home = zwiim_platform::paths::home().map(|h| h.to_string_lossy().into_owned());
    // Runs of one line fold into it and a count.
    let mut lines: Vec<(String, usize)> = Vec::new();
    for raw in text.lines().filter(|l| !l.trim().is_empty()) {
        let line = scrub(&readable(raw), home.as_deref());
        // The same message again, whatever its time.
        let same = |prev: &str| prev.get(20..) == line.get(20..) && line.len() > 20;
        match lines.last_mut() {
            Some((prev, n)) if same(prev) => *n += 1,
            _ => lines.push((line, 1)),
        }
    }
    let start = lines.len().saturating_sub(MAX_LINES);
    lines[start..]
        .iter()
        .map(|(line, n)| match n {
            1 => line.clone(),
            n => format!("{line} (×{n})"),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// [`read`] for this Host: `zwiim-host` logs under
/// [`crate::paths::zwiim_logs_root`].
pub fn read_host() -> String {
    read(&crate::paths::zwiim_logs_root(), "zwiim-host")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_records_secrets_and_home_are_scrubbed() {
        let line = r#"{"timestamp":"2026-11-30T00:06:15.228457Z","level":"WARN","fields":{"message":"auth Bearer abc.def failed for https://x/?token=s3cr3t&v=1 with sk-proj-abcdefghijklmnopqrstuvwx in /Users/me/repo"},"target":"t"}"#;
        let out = scrub(&readable(line), Some("/Users/me"));
        assert_eq!(
            out,
            "2026-11-30 00:06:15 WARN  auth Bearer <redacted> failed for https://x/?token=<redacted>&v=1 with <redacted> in ~/repo"
        );
    }

    #[test]
    fn json_fields_and_http_credentials_are_scrubbed() {
        let line = r#"refresh failed: {"access_token":"tok123", "api_key": "k456", "client_secret":"s789"} Authorization: Basic dXNlcjpwYXNz"#;
        let out = scrub(line, None);
        for secret in ["tok123", "k456", "s789", "dXNlcjpwYXNz"] {
            assert!(!out.contains(secret), "{out}");
        }
        assert_eq!(
            out,
            r#"refresh failed: {"access_token":"<redacted>", "api_key": "<redacted>", "client_secret":"<redacted>"} Authorization: <redacted> <redacted>"#
        );
    }

    #[test]
    fn the_newest_file_is_read_with_repeats_folded() {
        let dir = tempfile::tempdir().unwrap();
        let rec = |t: &str, m: &str| {
            format!(
                r#"{{"timestamp":"2026-11-30T00:00:0{t}.0Z","level":"INFO","fields":{{"message":"{m}"}}}}"#
            )
        };
        std::fs::write(
            dir.path().join("zwiim-host.2026-11-29.log"),
            rec("1", "old"),
        )
        .unwrap();
        std::fs::write(dir.path().join("zwiim.2026-12-01.log"), rec("1", "desktop")).unwrap();
        let today = [
            rec("1", "start"),
            rec("2", "again"),
            rec("3", "again"),
            rec("4", "end"),
        ]
        .join("\n");
        std::fs::write(dir.path().join("zwiim-host.2026-11-30.log"), today).unwrap();
        assert_eq!(
            read(dir.path(), "zwiim-host"),
            "2026-11-30 00:00:01 INFO  start\n2026-11-30 00:00:02 INFO  again (×2)\n2026-11-30 00:00:04 INFO  end"
        );
    }

    #[test]
    fn no_log_says_so() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            read(dir.path(), "zwiim-host"),
            "The Host hasn't written a log on this Mac yet."
        );
    }
}
