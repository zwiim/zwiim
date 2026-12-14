//! Watching the sign-in window's profile (design 6.5): while the window is
//! open the Host reads its cookie database, read-only, every few seconds,
//! and finishes the sign-in by itself once the site holds a login cookie.
//!
//! The window runs on Chrome's mock keychain, so its `v10` cookie values are
//! sealed with a known key: AES-128-CBC under PBKDF2-HMAC-SHA1 of
//! `mock_password`, salt `saltysalt`, 1003 rounds, IV of 16 spaces. From
//! database version 24 the plaintext starts with the SHA-256 of the cookie's
//! host (32 bytes), dropped here. Checked against Chrome for Testing 157.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Sites whose login cookie is known by name, by the site's domain: a
/// cookie for that domain (or a subdomain) with one of these names means
/// signed in.
pub const LOGIN_COOKIES: &[(&str, &[&str])] = &[
    ("x.com", &["auth_token"]),
    ("twitter.com", &["auth_token"]),
    ("google.com", &["SID", "__Secure-1PSID"]),
    ("linkedin.com", &["li_at"]),
    ("reddit.com", &["reddit_session"]),
    ("github.com", &["user_session"]),
    ("facebook.com", &["c_user"]),
    ("instagram.com", &["sessionid"]),
];

/// In a cookie's name, what marks it as a session cookie on other sites.
const SESSION_HINTS: &[&str] = &["sess", "auth", "token", "login"];

const MOCK_PASSWORD: &[u8] = b"mock_password";
const SALT: &[u8] = b"saltysalt";
const ROUNDS: u32 = 1003;
const IV: [u8; 16] = [b' '; 16];
/// From this database version, values start with the host's SHA-256.
const HASHED_FROM: i64 = 24;
const HASH_LEN: usize = 32;

/// A cookie in the window's database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbCookie {
    pub host: String,
    pub name: String,
    pub value: String,
    pub http_only: bool,
}

impl DbCookie {
    fn key(&self) -> (String, String) {
        (self.host.clone(), self.name.clone())
    }
}

/// The cookie database of a Chrome profile, where this Chrome keeps it.
fn database(profile: &Path) -> Option<PathBuf> {
    ["Default/Network/Cookies", "Default/Cookies"]
        .iter()
        .map(|rel| profile.join(rel))
        .find(|p| p.is_file())
}

/// Every cookie of the profile at `profile`, values decrypted. Read from a
/// copy, so Chrome's own database is never opened or locked. None before
/// Chrome has written one.
pub fn read_db(profile: &Path) -> Result<Vec<DbCookie>, String> {
    let Some(db) = database(profile) else {
        return Ok(Vec::new());
    };
    let copy = tempfile::tempdir().map_err(|e| e.to_string())?;
    let at = copy.path().join("Cookies");
    std::fs::copy(&db, &at).map_err(|e| e.to_string())?;
    for side in ["-journal", "-wal"] {
        let from = PathBuf::from(format!("{}{side}", db.display()));
        if from.is_file() {
            let _ = std::fs::copy(&from, copy.path().join(format!("Cookies{side}")));
        }
    }
    let conn = rusqlite::Connection::open_with_flags(&at, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let version: i64 = conn
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |r| {
            r.get::<_, String>(0)
        })
        .map(|v| v.parse().unwrap_or(0))
        .unwrap_or(0);
    let key = mock_key();
    let mut stmt = conn
        .prepare("SELECT host_key, name, value, encrypted_value, is_httponly FROM cookies")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Vec<u8>>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        let (host, name, plain, sealed, http_only) = row;
        let value = if sealed.is_empty() {
            plain
        } else {
            decrypt(&key, &sealed, version >= HASHED_FROM).unwrap_or_default()
        };
        out.push(DbCookie { host, name, value, http_only: http_only != 0 });
    }
    Ok(out)
}

fn mock_key() -> [u8; 16] {
    let mut key = [0u8; 16];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(MOCK_PASSWORD, SALT, ROUNDS, &mut key);
    key
}

/// A `v10` value under the mock key; none for anything else.
fn decrypt(key: &[u8; 16], sealed: &[u8], hashed: bool) -> Option<String> {
    use aes::cipher::{generic_array::GenericArray, BlockDecrypt, KeyInit};
    let body = sealed.strip_prefix(b"v10")?;
    if body.is_empty() || body.len() % 16 != 0 {
        return None;
    }
    let cipher = aes::Aes128::new(GenericArray::from_slice(key));
    let mut prev = IV;
    let mut plain = Vec::with_capacity(body.len());
    for chunk in body.chunks(16) {
        let mut block = GenericArray::clone_from_slice(chunk);
        cipher.decrypt_block(&mut block);
        plain.extend(block.iter().zip(prev.iter()).map(|(b, p)| b ^ p));
        prev.copy_from_slice(chunk);
    }
    let pad = *plain.last()? as usize;
    if pad == 0 || pad > 16 || pad > plain.len() {
        return None;
    }
    plain.truncate(plain.len() - pad);
    if hashed {
        if plain.len() < HASH_LEN {
            return None;
        }
        plain.drain(..HASH_LEN);
    }
    String::from_utf8(plain).ok()
}

/// A cookie host as a site: lowercase, no leading dot.
fn host_of(host: &str) -> String {
    host.trim_start_matches('.').to_ascii_lowercase()
}

/// Whether a cookie for `host` belongs to `site` (`x.com`): the site, a
/// subdomain of it, or a parent domain of it.
fn of_site(host: &str, site: &str) -> bool {
    let host = host_of(host);
    host == site || host.ends_with(&format!(".{site}")) || site.ends_with(&format!(".{host}"))
}

/// The site to watch for a page on `host`: `www.` dropped.
pub fn site_of(host: &str) -> String {
    let host = host.to_ascii_lowercase();
    host.strip_prefix("www.").unwrap_or(&host).to_string()
}

/// The cookies present when the window opened, as the generic rule's
/// baseline.
pub fn baseline(cookies: &[DbCookie]) -> HashSet<(String, String)> {
    cookies.iter().map(DbCookie::key).collect()
}

/// Whether `site` now holds a login cookie: a known one for a known site;
/// otherwise a new cookie for the site, with a value, not there at
/// `before`, that looks like a session cookie (HttpOnly, or a name with
/// sess, auth, token or login in it).
pub fn signed_in(site: &str, before: &HashSet<(String, String)>, now: &[DbCookie]) -> bool {
    let ours = now.iter().filter(|c| of_site(&c.host, site) && !c.value.is_empty());
    let known = LOGIN_COOKIES
        .iter()
        .find(|(domain, _)| site == *domain || site.ends_with(&format!(".{domain}")));
    match known {
        Some((_, names)) => ours.into_iter().any(|c| names.contains(&c.name.as_str())),
        None => ours.into_iter().any(|c| {
            let name = c.name.to_ascii_lowercase();
            !before.contains(&c.key())
                && (c.http_only || SESSION_HINTS.iter().any(|h| name.contains(h)))
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_profile() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let net = dir.path().join("Default/Network");
        std::fs::create_dir_all(&net).unwrap();
        std::fs::copy(
            concat!(env!("CARGO_MANIFEST_DIR"), "/src/browser/testdata/mock-keychain-cookies.sqlite"),
            net.join("Cookies"),
        )
        .unwrap();
        dir
    }

    fn c(host: &str, name: &str, value: &str, http_only: bool) -> DbCookie {
        DbCookie { host: host.into(), name: name.into(), value: value.into(), http_only }
    }

    /// A running engine on a mock keychain writes a new login cookie to its
    /// database soon enough for the poll to see it. Point
    /// `ZWIIM_TEST_ENGINE` at the Chrome for Testing binary.
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "needs ZWIIM_TEST_ENGINE"]
    async fn the_real_engine_writes_a_login_cookie_the_poll_sees() {
        let binary = PathBuf::from(std::env::var_os("ZWIIM_TEST_ENGINE").expect("ZWIIM_TEST_ENGINE"));
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("signin-1");
        let engine = crate::browser::engine::launch::spawn(&crate::browser::engine::launch::LaunchOptions {
            binary,
            profile_dir: profile.clone(),
            renderer_limit: None,
            log_file: None,
        })
        .unwrap();
        let expires = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 86_400;
        engine
            .cdp
            .call(
                "Storage.setCookies",
                serde_json::json!({ "cookies": [{ "name": "auth_token", "value": "live", "domain": ".x.com", "path": "/", "secure": true, "httpOnly": true, "expires": expires }] }),
                None,
            )
            .await
            .unwrap();
        let started = std::time::Instant::now();
        let none = HashSet::new();
        loop {
            let now = read_db(&profile).unwrap();
            if signed_in("x.com", &none, &now) {
                assert!(now.iter().any(|c| c.value == "live"));
                break;
            }
            assert!(started.elapsed() < std::time::Duration::from_secs(90), "never written");
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
        eprintln!("seen after {:?}", started.elapsed());
        let _ = engine.cdp.call("Browser.close", serde_json::json!({}), None).await;
    }

    /// The fixture was written by Chrome for Testing 157 on a mock keychain.
    #[test]
    fn a_mock_keychain_cookie_is_decrypted() {
        let dir = fixture_profile();
        let mut got = read_db(dir.path()).unwrap();
        got.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(
            got,
            [c(".x.com", "auth_token", "fixture-secret-123", true), c(".x.com", "guest_id", "v1%3A1", false)]
        );
        // No database yet: no cookies.
        assert!(read_db(tempfile::tempdir().unwrap().path()).unwrap().is_empty());
    }

    #[test]
    fn a_known_site_is_signed_in_by_its_login_cookie() {
        let none = HashSet::new();
        assert!(!signed_in("x.com", &none, &[c(".x.com", "guest_id", "1", true)]));
        assert!(signed_in("x.com", &none, &[c(".x.com", "auth_token", "t", true)]));
        assert!(!signed_in("x.com", &none, &[c(".x.com", "auth_token", "", true)]), "a value");
        assert!(signed_in("accounts.google.com", &none, &[c(".google.com", "__Secure-1PSID", "s", true)]));
        assert!(signed_in("linkedin.com", &none, &[c(".www.linkedin.com", "li_at", "s", false)]));
        assert!(!signed_in("github.com", &none, &[c(".x.com", "user_session", "s", true)]), "another site's");
        assert_eq!(site_of("WWW.X.com"), "x.com");
    }

    #[test]
    fn the_generic_rule_wants_a_new_session_cookie() {
        let start = [c("app.example", "sid", "old", true), c("app.example", "theme", "dark", false)];
        let before = baseline(&start);
        assert!(!signed_in("app.example", &before, &start), "present at start");
        let tracking = [c("app.example", "_ga", "1", false)];
        assert!(!signed_in("app.example", &before, &tracking), "not a session cookie");
        assert!(signed_in("app.example", &before, &[c("app.example", "auth", "x", false)]));
        assert!(signed_in("app.example", &before, &[c(".app.example", "h", "x", true)]));
        assert!(!signed_in("app.example", &before, &[c("other.example", "session", "x", true)]));
    }
}
