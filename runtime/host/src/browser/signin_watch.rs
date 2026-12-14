//! Watching the sign-in window's profile (design 6.5): while the window is
//! open the Host reads a copy of its cookie database every few seconds and,
//! on a site it knows ([`LOGINS`]), finishes the sign-in by itself once the
//! site's login cookie is there. Other sites finish on Done or ⌘Q. Only the
//! site's own cookies, its aliases' and those of the sign-in providers it
//! may have gone through ([`IDENTITY_DOMAINS`]) are imported.
//!
//! The window runs on Chrome's mock keychain, so its `v10` cookie values are
//! sealed with a known key: AES-128-CBC under PBKDF2-HMAC-SHA1 of
//! `mock_password`, salt `saltysalt`, 1003 rounds, IV of 16 spaces. From
//! database version 24 the plaintext starts with the SHA-256 of the cookie's
//! host (32 bytes), dropped here. Checked against Chrome for Testing 157.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// A site whose login cookie is known.
#[derive(Debug)]
pub struct Login {
    /// The sites (registrable domains) it covers: a page on any is that login.
    pub sites: &'static [&'static str],
    /// Where its cookies live: imported with it, and searched for the login.
    pub domains: &'static [&'static str],
    /// Signed in when every name of one of these sets has a value there.
    pub any_of: &'static [&'static [&'static str]],
}

/// The sites the window finishes by itself on.
pub const LOGINS: &[Login] = &[
    Login { sites: &["x.com", "twitter.com"], domains: &["x.com", "twitter.com"], any_of: &[&["auth_token"]] },
    Login {
        sites: &["google.com", "youtube.com", "gmail.com"],
        domains: &["google.com", "youtube.com"],
        any_of: &[&["SID"], &["__Secure-1PSID"]],
    },
    Login { sites: &["linkedin.com"], domains: &["linkedin.com"], any_of: &[&["li_at"]] },
    Login { sites: &["reddit.com"], domains: &["reddit.com"], any_of: &[&["reddit_session"]] },
    Login { sites: &["github.com"], domains: &["github.com"], any_of: &[&["user_session"]] },
    // `c_user` alone may be set during the two-factor checkpoint.
    Login { sites: &["facebook.com"], domains: &["facebook.com"], any_of: &[&["c_user", "xs"]] },
    Login { sites: &["instagram.com"], domains: &["instagram.com"], any_of: &[&["sessionid"]] },
];

/// Sign-in providers a site may send the person through: their cookies are
/// imported with any site's.
pub const IDENTITY_DOMAINS: &[&str] = &[
    "google.com",
    "apple.com",
    "microsoftonline.com",
    "live.com",
    "github.com",
];

/// Second-level labels under which a registrable domain takes three labels
/// (`example.co.uk`).
const SECOND_LEVELS: &[&str] = &["co", "com", "org", "net", "ac", "gov", "edu"];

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


/// The cookie database of a Chrome profile, where this Chrome keeps it.
fn database(profile: &Path) -> Option<PathBuf> {
    ["Default/Network/Cookies", "Default/Cookies"]
        .iter()
        .map(|rel| profile.join(rel))
        .find(|p| p.is_file())
}

/// Every cookie of the profile at `profile`, values decrypted. Read from a
/// copy, so the browser's own database is never opened or locked. None
/// before it has written one.
pub fn read_db(profile: &Path) -> Result<Vec<DbCookie>, String> {
    Ok(rows(profile)?.into_iter().map(|r| r.cookie).collect())
}

/// One row of the cookie table, as much as `Storage.setCookies` needs.
struct Row {
    cookie: DbCookie,
    path: String,
    expires_utc: i64,
    persistent: bool,
    secure: bool,
    same_site: i64,
    priority: i64,
    source_scheme: i64,
    source_port: i64,
    top_frame_site: String,
    cross_site_ancestor: bool,
}

/// Seconds between 1601-01-01 (Chromium's epoch) and 1970-01-01.
const WINDOWS_TO_UNIX: i64 = 11_644_473_600;

/// A row as a CDP `Network.CookieParam`, read-only fields left out and
/// `partitionKey` kept; none for a cookie with no value.
fn param(r: Row) -> Option<serde_json::Value> {
    use serde_json::json;
    if r.cookie.value.is_empty() {
        return None;
    }
    let mut c = json!({
        "name": r.cookie.name,
        "value": r.cookie.value,
        "domain": r.cookie.host,
        "path": r.path,
        "secure": r.secure,
        "httpOnly": r.cookie.http_only,
        "priority": match r.priority { 0 => "Low", 2 => "High", _ => "Medium" },
        "sourceScheme": match r.source_scheme { 1 => "NonSecure", 2 => "Secure", _ => "Unset" },
        "sourcePort": r.source_port,
    });
    match r.same_site {
        0 => c["sameSite"] = json!("None"),
        1 => c["sameSite"] = json!("Lax"),
        2 => c["sameSite"] = json!("Strict"),
        _ => {}
    }
    if r.persistent {
        c["expires"] = json!(r.expires_utc / 1_000_000 - WINDOWS_TO_UNIX);
    }
    if !r.top_frame_site.is_empty() {
        c["partitionKey"] = json!({
            "topLevelSite": r.top_frame_site,
            "hasCrossSiteAncestor": r.cross_site_ancestor,
        });
    }
    Some(c)
}

fn rows(profile: &Path) -> Result<Vec<Row>, String> {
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
    // The private copy is opened read-write, so a hot journal copied with
    // it is rolled back rather than refusing the open.
    let conn = rusqlite::Connection::open(&at).map_err(|e| e.to_string())?;
    let present: HashSet<String> = conn
        .prepare("PRAGMA table_info(cookies)")
        .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(1))?.collect())
        .map_err(|e| e.to_string())?;
    // Columns an older browser's database may lack, read as a default.
    let col = |name: &str, default: &str| {
        if present.contains(name) { name.to_string() } else { format!("{default} AS {name}") }
    };
    let version: i64 = conn
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |r| {
            r.get::<_, String>(0)
        })
        .map(|v| v.parse().unwrap_or(0))
        .unwrap_or(0);
    let key = mock_key();
    let mut stmt = conn
        .prepare(&format!(
            "SELECT host_key, name, value, encrypted_value, is_httponly, path, expires_utc, \
             is_persistent, is_secure, {}, {}, {}, {}, {}, {} FROM cookies",
            col("samesite", "-1"),
            col("priority", "1"),
            col("source_scheme", "0"),
            col("source_port", "-1"),
            col("top_frame_site_key", "''"),
            col("has_cross_site_ancestor", "0"),
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let sealed: Vec<u8> = r.get(3)?;
            let plain: String = r.get(2)?;
            let value = if sealed.is_empty() {
                plain
            } else {
                decrypt(&key, &sealed, version >= HASHED_FROM).unwrap_or_default()
            };
            Ok(Row {
                cookie: DbCookie {
                    host: r.get(0)?,
                    name: r.get(1)?,
                    value,
                    http_only: r.get::<_, i64>(4)? != 0,
                },
                path: r.get(5)?,
                expires_utc: r.get(6)?,
                persistent: r.get::<_, i64>(7)? != 0,
                secure: r.get::<_, i64>(8)? != 0,
                same_site: r.get(9)?,
                priority: r.get(10)?,
                source_scheme: r.get(11)?,
                source_port: r.get(12)?,
                top_frame_site: r.get(13)?,
                cross_site_ancestor: r.get::<_, i64>(14)? != 0,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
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

/// Whether a cookie for `host` is under `domain`: it, or a subdomain.
fn under(host: &str, domain: &str) -> bool {
    let host = host_of(host);
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// The registrable domain of `host`: `mail.google.com` → `google.com`,
/// `www.bbc.co.uk` → `bbc.co.uk`.
pub fn site_of(host: &str) -> String {
    let host = host.to_ascii_lowercase();
    let labels: Vec<&str> = host.split('.').collect();
    let take = match labels.as_slice() {
        [.., second, tld] if tld.len() == 2 && SECOND_LEVELS.contains(second) => 3,
        _ => 2,
    };
    labels[labels.len().saturating_sub(take)..].join(".")
}

/// The known login for `site`, if it is one.
pub fn login_for(site: &str) -> Option<&'static Login> {
    LOGINS.iter().find(|l| l.sites.contains(&site))
}

/// Whether `site`, a known one, holds its login cookie in `now`.
pub fn signed_in(site: &str, now: &[DbCookie]) -> bool {
    let Some(login) = login_for(site) else {
        return false;
    };
    let has = |name: &str| {
        now.iter().any(|c| {
            c.name == name && !c.value.is_empty() && login.domains.iter().any(|d| under(&c.host, d))
        })
    };
    login.any_of.iter().any(|set| set.iter().all(|name| has(name)))
}

/// Whether a cookie for `host` is imported for `site`: the site's own, its
/// aliases' (a known login's domains) or a sign-in provider's.
fn imported(host: &str, site: &str) -> bool {
    let aliases = login_for(site).map_or(&[][..], |l| l.domains);
    std::iter::once(site)
        .chain(aliases.iter().copied())
        .chain(IDENTITY_DOMAINS.iter().copied())
        .any(|d| under(host, d))
}

/// What the window leaves for `site`.
#[derive(Debug, Clone, PartialEq)]
pub struct Import {
    /// `Network.CookieParam`s to set: the site's, its aliases' and sign-in
    /// providers' only; none for a known site whose login cookie is not
    /// there.
    pub cookies: Vec<serde_json::Value>,
    /// Whether the site is a known one.
    pub known: bool,
    /// For a known site, whether its login cookie is there.
    pub signed_in: bool,
}

/// What to import from the profile at `profile` for `site`.
pub fn import(profile: &Path, site: &str) -> Result<Import, String> {
    let all = rows(profile)?;
    let cookies: Vec<DbCookie> = all.iter().map(|r| r.cookie.clone()).collect();
    let known = login_for(site).is_some();
    let signed_in = signed_in(site, &cookies);
    let cookies = if known && !signed_in {
        Vec::new()
    } else {
        all.into_iter()
            .filter(|r| imported(&r.cookie.host, site))
            .filter_map(param)
            .collect()
    };
    Ok(Import { cookies, known, signed_in })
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
        loop {
            let now = read_db(&profile).unwrap();
            if signed_in("x.com", &now) {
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
    fn the_database_gives_cookie_parameters_for_the_shared_context() {
        let dir = fixture_profile();
        let got = import(dir.path(), "x.com").unwrap();
        assert!(got.known && got.signed_in);
        let auth = got.cookies.iter().find(|c| c["name"] == "auth_token").unwrap();
        assert_eq!(auth["value"], "fixture-secret-123");
        assert_eq!(auth["domain"], ".x.com");
        assert_eq!(auth["path"], "/");
        assert_eq!((auth["secure"].clone(), auth["httpOnly"].clone()), (serde_json::json!(true), serde_json::json!(true)));
        assert_eq!(auth["sourceScheme"], "Secure");
        assert_eq!(auth["sourcePort"], 443);
        // Set five years on; Chrome caps it at 400 days from 2026-12-14.
        let expires = auth["expires"].as_i64().unwrap();
        assert!((1_820_000_000..1_840_000_000).contains(&expires), "{expires}");
        assert!(auth.get("sameSite").is_none() && auth.get("partitionKey").is_none());
        assert!(auth.get("size").is_none() && auth.get("session").is_none());
        // twitter.com is the same login.
        assert_eq!(import(dir.path(), "twitter.com").unwrap().cookies.len(), 2);
    }

    /// A database with only the oldest columns still reads.
    #[test]
    fn an_older_database_without_newer_columns_reads() {
        let dir = fixture_profile();
        let db = dir.path().join("Default/Network/Cookies");
        let conn = rusqlite::Connection::open(&db).unwrap();
        for col in ["has_cross_site_ancestor", "top_frame_site_key", "source_port", "source_scheme"] {
            conn.execute_batch(&format!("DROP INDEX IF EXISTS cookies_unique_index; ALTER TABLE cookies DROP COLUMN {col};"))
                .unwrap();
        }
        drop(conn);
        let got = import(dir.path(), "x.com").unwrap();
        let auth = got.cookies.iter().find(|c| c["name"] == "auth_token").unwrap();
        assert_eq!(auth["value"], "fixture-secret-123");
        assert_eq!(auth["sourceScheme"], "Unset");
    }

    /// A journal left by a write the browser was in the middle of is rolled
    /// back in the private copy, not a failed read.
    #[test]
    fn a_hot_journal_is_rolled_back_not_refused() {
        let dir = fixture_profile();
        let db = dir.path().join("Default/Network/Cookies");
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode = DELETE; PRAGMA cache_size = 1; BEGIN;").unwrap();
        for i in 0..400 {
            conn.execute(
                "INSERT INTO cookies (creation_utc, host_key, top_frame_site_key, name, value, encrypted_value, path, \
                 expires_utc, is_secure, is_httponly, last_access_utc, has_expires, is_persistent, priority, samesite, \
                 source_scheme, source_port, last_update_utc, source_type, has_cross_site_ancestor) \
                 VALUES (?1, '.junk.example', '', ?2, ?3, x'', '/', 0, 0, 0, 0, 0, 0, 1, -1, 0, -1, 0, 0, 0)",
                rusqlite::params![i, format!("n{i}"), "v".repeat(2000)],
            )
            .unwrap();
        }
        let journal = dir.path().join("Default/Network/Cookies-journal");
        assert!(std::fs::metadata(&journal).unwrap().len() > 0, "a hot journal");
        // Read while the write is under way, as the browser would leave it.
        let got = read_db(dir.path()).unwrap();
        assert_eq!(got.len(), 2, "the half-written rows are rolled back");
        conn.execute_batch("ROLLBACK").unwrap();
    }

    #[test]
    fn a_known_site_is_signed_in_by_its_login_cookie() {
        assert!(!signed_in("x.com", &[c(".x.com", "guest_id", "1", true)]));
        assert!(signed_in("x.com", &[c(".x.com", "auth_token", "t", true)]));
        assert!(signed_in("twitter.com", &[c(".x.com", "auth_token", "t", true)]), "an alias");
        assert!(signed_in("x.com", &[c(".twitter.com", "auth_token", "t", true)]));
        assert!(!signed_in("x.com", &[c(".x.com", "auth_token", "", true)]), "a value");
        assert!(signed_in("google.com", &[c(".google.com", "__Secure-1PSID", "s", true)]));
        assert!(signed_in("youtube.com", &[c(".google.com", "SID", "s", true)]));
        assert!(signed_in("linkedin.com", &[c(".www.linkedin.com", "li_at", "s", false)]));
        assert!(!signed_in("github.com", &[c(".x.com", "user_session", "s", true)]), "another site's");
        // Facebook's two-factor checkpoint sets c_user alone.
        assert!(!signed_in("facebook.com", &[c(".facebook.com", "c_user", "1", false)]));
        assert!(signed_in(
            "facebook.com",
            &[c(".facebook.com", "c_user", "1", false), c(".facebook.com", "xs", "2", true)]
        ));
        assert_eq!(site_of("accounts.google.com"), "google.com");
        assert_eq!(site_of("WWW.X.com"), "x.com");
        assert_eq!(site_of("www.bbc.co.uk"), "bbc.co.uk");
    }

    /// Any other site never finishes by itself: anonymous cookies a first
    /// page sets (`__cf_bm`, `PHPSESSID`, `XSRF-TOKEN`) are no login.
    #[test]
    fn an_unknown_site_never_finishes_by_itself() {
        for name in ["__cf_bm", "PHPSESSID", "XSRF-TOKEN", "app_session", "_hjSession_1"] {
            assert!(!signed_in("app.example", &[c("app.example", name, "x", true)]), "{name}");
        }
    }

    /// Only the site's cookies, its aliases' and sign-in providers' are
    /// imported; a known site's only once its login cookie is there.
    #[test]
    fn only_the_sites_and_its_sign_in_providers_cookies_are_imported() {
        let only = |host: &str, site: &str| imported(host, site);
        assert!(only(".app.example", "app.example"));
        assert!(only("accounts.google.com", "app.example"), "a sign-in provider");
        assert!(!only(".doubleclick.net", "app.example"));
        assert!(!only(".youtube.com", "app.example"));
        assert!(only(".twitter.com", "x.com"), "an alias");
        // The fixture has X's login: nothing of it for another site.
        let dir = fixture_profile();
        let other = import(dir.path(), "app.example").unwrap();
        assert!(!other.known && other.cookies.is_empty());
        // Without the login cookie a known site imports nothing.
        let conn = rusqlite::Connection::open(dir.path().join("Default/Network/Cookies")).unwrap();
        conn.execute("DELETE FROM cookies WHERE name = 'auth_token'", []).unwrap();
        drop(conn);
        let x = import(dir.path(), "x.com").unwrap();
        assert!(x.known && !x.signed_in && x.cookies.is_empty());
    }
}
