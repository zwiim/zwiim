//! One-time QR pairing.
//!
//! Key pairing (QR v2, `device.pair_invite` / `device.pair`):
//!
//! ```text
//! Host creates invitation ─► QR (host_id, host_static_pubkey, one-time code)
//!   ─► device scans, pins the host's static key
//!   ─► device pairs with its device_id + X25519 static public key
//!   ─► host marks the device trusted under that key; no secret is issued
//! ```
//!
//! The QR carries no network address: remote devices reach the host through
//! the Cloud relay, and pair in the tunnel's handshake (`tunnel::host`). v3
//! adds the Cloud the host is enrolled with, so a device without an account
//! knows which Cloud to ask; it asks for its pairing ticket with the code's
//! SHA-256 ([`code_hash`]), never the code.
//!
//! Legacy pairing (QR v1, `/api/pairing_*`) returns a per-device bearer
//! credential instead. It stays for existing callers only; key pairing is the
//! trust model the device tunnel builds on. An invitation is good for the
//! pairing it was created for and no other.
//!
//! Invitations live only in host memory, expire after [`INVITATION_TTL_SECS`],
//! and are consumed by the first claim attempt — so a QR is never a reusable
//! credential (and a host restart voids any outstanding ones).

use std::collections::HashMap;
use std::sync::Mutex;

use chrono::{DateTime, Duration, Utc};
use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};

use super::pair_requests::PairRequests;
use super::trusted_devices;
use crate::app_error::AppCommandError;

pub const INVITATION_TTL_SECS: i64 = 300;
pub const PAIRING_PAYLOAD_VERSION: u32 = 1;
pub const KEY_PAIRING_PAYLOAD_VERSION: u32 = 2;
/// A key invitation that names its Cloud. Only an enrolled host makes one,
/// so a host without a Cloud still makes QRs older phones can read.
pub const CLOUD_PAIRING_PAYLOAD_VERSION: u32 = 3;
/// Domain separation for [`match_code`].
const MATCH_CODE_CONTEXT: &[u8] = b"zwiim-pair-code";

/// What a v2 or v3 QR encodes (as JSON).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct KeyPairingInvitation {
    pub v: u32,
    pub host_id: String,
    /// The host's X25519 static public key, which the device pins.
    pub host_static_pubkey: String,
    pub code: String,
    pub expires_at: DateTime<Utc>,
    /// The origin of the Cloud the host is enrolled with, if it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud: Option<String>,
}

/// A one-time code's SHA-256, base64url without padding: what a device
/// pairing through the Cloud names it by.
pub fn code_hash(code: &str) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use sha2::{Digest, Sha256};
    URL_SAFE_NO_PAD.encode(Sha256::digest(code.as_bytes()))
}

/// The four digits both ends of a pairing show, from the Noise handshake
/// hash after the device's first message: the person allows the pairing
/// only when the phone in their hand shows the same. Another device that
/// copied the QR has a different handshake, so different digits.
pub fn match_code(handshake_hash: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::new().chain_update(MATCH_CODE_CONTEXT).chain_update(handshake_hash).finalize();
    let n = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]);
    format!("{:04}", n % 10_000)
}

/// `device.pair` parameters.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyPairingClaim {
    pub code: String,
    pub device_id: String,
    #[serde(default)]
    pub device_name: Option<String>,
    /// The device's X25519 static public key (URL-safe base64, no padding).
    pub device_pubkey: String,
}

/// `device.pair` result. The device's trust anchor is its own key, so nothing
/// secret is returned.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct KeyPairingGrant {
    pub host_id: String,
    pub device_id: String,
}

/// What a v1 QR encodes (as JSON).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInvitation {
    pub v: u32,
    pub host_id: String,
    pub code: String,
    /// Base URLs the host is reachable at, when known.
    pub addresses: Vec<String>,
    pub expires_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingClaim {
    pub code: String,
    pub device_id: String,
    #[serde(default)]
    pub device_name: Option<String>,
}

/// Returned to the device once, on a successful claim.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingGrant {
    pub host_id: String,
    pub device_id: String,
    /// Per-device bearer credential for the existing auth mechanism.
    pub credential: String,
}

/// The pairing an invitation was created for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum InvitationKind {
    /// Legacy: the device receives a bearer credential.
    Credential,
    /// QR v2: the device registers its static public key.
    Key,
}

/// Outstanding invitations: one-time code → (kind, expiry).
#[derive(Default)]
pub struct PairingInvitations {
    pending: Mutex<HashMap<String, (InvitationKind, DateTime<Utc>)>>,
}

impl PairingInvitations {
    pub fn create(&self, host_id: String, addresses: Vec<String>) -> PairingInvitation {
        self.create_at(host_id, addresses, Utc::now())
    }

    fn create_at(
        &self,
        host_id: String,
        addresses: Vec<String>,
        now: DateTime<Utc>,
    ) -> PairingInvitation {
        let (code, expires_at) = self.insert(InvitationKind::Credential, now);
        PairingInvitation {
            v: PAIRING_PAYLOAD_VERSION,
            host_id,
            code,
            addresses,
            expires_at,
        }
    }

    pub fn create_for_key(
        &self,
        host_id: String,
        host_static_pubkey: String,
        cloud: Option<String>,
    ) -> KeyPairingInvitation {
        self.create_for_key_at(host_id, host_static_pubkey, cloud, Utc::now())
    }

    fn create_for_key_at(
        &self,
        host_id: String,
        host_static_pubkey: String,
        cloud: Option<String>,
        now: DateTime<Utc>,
    ) -> KeyPairingInvitation {
        let (code, expires_at) = self.insert(InvitationKind::Key, now);
        KeyPairingInvitation {
            v: if cloud.is_some() { CLOUD_PAIRING_PAYLOAD_VERSION } else { KEY_PAIRING_PAYLOAD_VERSION },
            host_id,
            host_static_pubkey,
            code,
            expires_at,
            cloud,
        }
    }

    fn insert(&self, kind: InvitationKind, now: DateTime<Utc>) -> (String, DateTime<Utc>) {
        let code = trusted_devices::generate_secret();
        let expires_at = now + Duration::seconds(INVITATION_TTL_SECS);
        let mut pending = self.pending.lock().unwrap();
        pending.retain(|_, (_, exp)| *exp > now);
        pending.insert(code.clone(), (kind, expires_at));
        (code, expires_at)
    }

    /// Whether a live key invitation's code hashes to `hash`. Looking does
    /// not consume it: the device redeems the code itself in the tunnel.
    pub fn is_live_hash(&self, hash: &str) -> bool {
        let now = Utc::now();
        self.pending
            .lock()
            .unwrap()
            .iter()
            .any(|(code, (kind, expires_at))| *kind == InvitationKind::Key && now < *expires_at && code_hash(code) == hash)
    }

    /// Consume `code`. True only for a known, unexpired invitation of `kind`;
    /// the invitation is removed either way.
    fn consume_at(&self, code: &str, kind: InvitationKind, now: DateTime<Utc>) -> bool {
        self.pending
            .lock()
            .unwrap()
            .remove(code)
            .is_some_and(|(k, expires_at)| k == kind && now < expires_at)
    }
}

const INVITATION_REJECTED: &str = "Pairing invitation is invalid, expired, or already used";

/// Redeem an invitation: validate, consume it, and trust the device.
pub async fn claim(
    conn: &DatabaseConnection,
    invitations: &PairingInvitations,
    host_id: String,
    claim: PairingClaim,
) -> Result<PairingGrant, AppCommandError> {
    claim_at(conn, invitations, host_id, claim, Utc::now()).await
}

async fn claim_at(
    conn: &DatabaseConnection,
    invitations: &PairingInvitations,
    host_id: String,
    claim: PairingClaim,
    now: DateTime<Utc>,
) -> Result<PairingGrant, AppCommandError> {
    if !trusted_devices::is_valid_device_id(&claim.device_id) {
        return Err(AppCommandError::invalid_input("Invalid device id"));
    }
    if !invitations.consume_at(&claim.code, InvitationKind::Credential, now) {
        return Err(AppCommandError::permission_denied(INVITATION_REJECTED));
    }
    let device_name = trusted_devices::normalize_device_name(claim.device_name.as_deref());
    let credential = trusted_devices::register(conn, &claim.device_id, &device_name).await?;
    tracing::info!("[identity] device {} paired", claim.device_id);
    Ok(PairingGrant {
        host_id,
        device_id: claim.device_id,
        credential,
    })
}

/// Redeem a key invitation: validate, consume it, ask the host's owner, and
/// on Allow trust the device under its static public key. `match_code` is
/// what the device shows too (see [`match_code`]).
pub async fn pair_device(
    conn: &DatabaseConnection,
    invitations: &PairingInvitations,
    requests: &PairRequests,
    host_id: String,
    claim: KeyPairingClaim,
    match_code: Option<String>,
) -> Result<KeyPairingGrant, AppCommandError> {
    pair_device_at(conn, invitations, requests, host_id, claim, match_code, Utc::now()).await
}

async fn pair_device_at(
    conn: &DatabaseConnection,
    invitations: &PairingInvitations,
    requests: &PairRequests,
    host_id: String,
    claim: KeyPairingClaim,
    match_code: Option<String>,
    now: DateTime<Utc>,
) -> Result<KeyPairingGrant, AppCommandError> {
    // Malformed input is refused before the invitation is consumed.
    if !trusted_devices::is_valid_device_id(&claim.device_id) {
        return Err(AppCommandError::invalid_input("Invalid device id"));
    }
    let Some(device_pubkey) = trusted_devices::parse_device_pubkey(&claim.device_pubkey) else {
        return Err(AppCommandError::invalid_input("Invalid device public key"));
    };
    if let Some(owner) = trusted_devices::device_with_key(conn, &device_pubkey).await? {
        if owner != claim.device_id {
            return Err(AppCommandError::already_exists(
                "This device key is already paired as another device",
            ));
        }
    }
    let hash = code_hash(&claim.code);
    if !invitations.consume_at(&claim.code, InvitationKind::Key, now) {
        // A code another device is waiting with: warn the owner.
        requests.flag_reused(&hash);
        return Err(AppCommandError::permission_denied(INVITATION_REJECTED));
    }
    let device_name = trusted_devices::normalize_device_name(claim.device_name.as_deref());
    if !requests.ask(hash, claim.device_id.clone(), device_name.clone(), match_code).await {
        tracing::info!("[identity] pairing of device {} not allowed", claim.device_id);
        return Err(AppCommandError::permission_denied("Pairing was not allowed on the host"));
    }
    trusted_devices::register_key(conn, &claim.device_id, &device_name, &device_pubkey).await?;
    tracing::info!("[identity] device {} paired by key", claim.device_id);
    Ok(KeyPairingGrant {
        host_id,
        device_id: claim.device_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_error::AppErrorCode;
    use crate::db::test_helpers::fresh_in_memory_db;

    fn claim_for(invitation: &PairingInvitation, device_id: &str) -> PairingClaim {
        PairingClaim {
            code: invitation.code.clone(),
            device_id: device_id.to_string(),
            device_name: Some("Phone".to_string()),
        }
    }

    fn key_claim(inv: &KeyPairingInvitation, device_id: &str, key: u8) -> KeyPairingClaim {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
        KeyPairingClaim {
            code: inv.code.clone(),
            device_id: device_id.to_string(),
            device_name: Some("Phone".to_string()),
            device_pubkey: URL_SAFE_NO_PAD.encode([key; 32]),
        }
    }

    /// Pair requests the owner allows as they come.
    fn allowing() -> std::sync::Arc<PairRequests> {
        let requests = std::sync::Arc::new(PairRequests::default());
        let mut events = requests.subscribe();
        let answering = requests.clone();
        tokio::spawn(async move {
            while let Ok(event) = events.recv().await {
                if let super::super::pair_requests::PairEvent::Requested(r) = event {
                    answering.answer(&r.request_id, true);
                }
            }
        });
        requests
    }

    fn key_invitation(invitations: &PairingInvitations) -> KeyPairingInvitation {
        invitations.create_for_key("host".into(), "host-static".into(), None)
    }

    #[test]
    fn an_invitation_carries_the_cloud_and_version_3() {
        let invitations = PairingInvitations::default();
        let inv = invitations.create_for_key("host".into(), "k".into(), Some("https://cloud.example.com".into()));
        assert_eq!(inv.v, 3);
        let payload = serde_json::to_value(&inv).unwrap();
        assert_eq!(payload["cloud"], "https://cloud.example.com");
        // Without a Cloud it stays a v2 QR, as older phones read.
        let bare = invitations.create_for_key("host".into(), "k".into(), None);
        assert_eq!(bare.v, 2);
        assert!(serde_json::to_value(&bare).unwrap().get("cloud").is_none());
    }

    #[test]
    fn code_hash_is_base64url_sha256() {
        assert_eq!(code_hash("abc"), "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
    }

    #[test]
    fn match_code_is_four_digits_from_the_hash() {
        let counting: Vec<u8> = (0..32).collect();
        assert_eq!(match_code(&counting), "7342");
        assert_eq!(match_code(&[7; 32]), "6645");
    }

    #[test]
    fn a_live_hash_is_not_consumed_by_looking() {
        let invitations = PairingInvitations::default();
        let inv = key_invitation(&invitations);
        let hash = code_hash(&inv.code);
        assert!(invitations.is_live_hash(&hash));
        assert!(invitations.is_live_hash(&hash));
        assert!(invitations.consume_at(&inv.code, InvitationKind::Key, Utc::now()));
        assert!(!invitations.is_live_hash(&hash), "consumed");
        assert!(!invitations.is_live_hash(&code_hash("unknown")));
    }

    #[test]
    fn an_expired_or_legacy_invitation_has_no_live_hash() {
        let invitations = PairingInvitations::default();
        let old = invitations.create_for_key_at("host".into(), "k".into(), None, Utc::now() - Duration::seconds(INVITATION_TTL_SECS));
        assert!(!invitations.is_live_hash(&code_hash(&old.code)));
        let legacy = invitations.create("host".into(), vec![]);
        assert!(!invitations.is_live_hash(&code_hash(&legacy.code)), "a v1 code pairs no key");
    }

    #[tokio::test]
    async fn key_pairing_trusts_the_device_key_once() {
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let requests = allowing();
        let inv = key_invitation(&invitations);
        assert_eq!(inv.v, KEY_PAIRING_PAYLOAD_VERSION);
        assert_eq!(inv.host_static_pubkey, "host-static");
        let payload = serde_json::to_value(&inv).unwrap();
        let mut fields: Vec<_> = payload.as_object().unwrap().keys().cloned().collect();
        fields.sort();
        assert_eq!(fields, ["code", "expires_at", "host_id", "host_static_pubkey", "v"]);

        let claim = key_claim(&inv, "dev-1", 1);
        let key = claim.device_pubkey.clone();
        let grant = pair_device(&db.conn, &invitations, &requests, "host".into(), claim, None).await.unwrap();
        assert_eq!((grant.host_id.as_str(), grant.device_id.as_str()), ("host", "dev-1"));
        assert_eq!(
            trusted_devices::authenticate_key(&db.conn, &key).await.unwrap().as_deref(),
            Some("dev-1")
        );

        // Reused code.
        let err = pair_device(&db.conn, &invitations, &requests, "host".into(), key_claim(&inv, "dev-2", 2), None)
            .await
            .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));
        assert_eq!(
            trusted_devices::authenticate_key(&db.conn, &key_claim(&inv, "dev-2", 2).device_pubkey)
                .await
                .unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn a_denied_pairing_trusts_nothing() {
        use super::super::pair_requests::PairEvent;
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let requests = std::sync::Arc::new(PairRequests::default());
        let mut events = requests.subscribe();
        let inv = key_invitation(&invitations);
        let claim = key_claim(&inv, "dev-1", 1);
        let key = claim.device_pubkey.clone();
        let pairing = tokio::spawn({
            let (db, invitations, requests) = (db.conn.clone(), invitations, requests.clone());
            async move { pair_device(&db, &invitations, &requests, "host".into(), claim, Some("4821".into())).await }
        });
        let PairEvent::Requested(request) = events.recv().await.unwrap() else { panic!("not asked") };
        assert_eq!((request.device_name.as_str(), request.match_code.as_deref()), ("Phone", Some("4821")));
        requests.answer(&request.request_id, false);
        let err = pairing.await.unwrap().unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));
        assert_eq!(trusted_devices::authenticate_key(&db.conn, &key).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_second_pair_with_the_same_code_is_refused_and_flags_the_first() {
        use super::super::pair_requests::PairEvent;
        let db = fresh_in_memory_db().await;
        let invitations = std::sync::Arc::new(PairingInvitations::default());
        let requests = std::sync::Arc::new(PairRequests::default());
        let mut events = requests.subscribe();
        let inv = key_invitation(&invitations);
        let first = tokio::spawn({
            let (db, invitations, requests, claim) =
                (db.conn.clone(), invitations.clone(), requests.clone(), key_claim(&inv, "dev-1", 1));
            async move { pair_device(&db, &invitations, &requests, "host".into(), claim, None).await }
        });
        let PairEvent::Requested(request) = events.recv().await.unwrap() else { panic!("not asked") };

        let err = pair_device(&db.conn, &invitations, &requests, "host".into(), key_claim(&inv, "dev-2", 2), None)
            .await
            .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));
        let PairEvent::Requested(flagged) = events.recv().await.unwrap() else { panic!("no warning") };
        assert_eq!((flagged.request_id, flagged.reused), (request.request_id.clone(), true));

        requests.answer(&request.request_id, true);
        first.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn expired_key_invitation_is_rejected() {
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let requests = allowing();
        let now = Utc::now();
        let inv = invitations.create_for_key_at("host".into(), "k".into(), None, now);
        let later = now + Duration::seconds(INVITATION_TTL_SECS);
        let err = pair_device_at(&db.conn, &invitations, &requests, "host".into(), key_claim(&inv, "dev-1", 1), None, later)
            .await
            .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));
    }

    #[tokio::test]
    async fn invitations_only_serve_their_own_pairing() {
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let requests = allowing();

        // A v2 code cannot mint a bearer credential…
        let v2 = key_invitation(&invitations);
        let err = claim(&db.conn, &invitations, "host".into(), PairingClaim {
            code: v2.code.clone(),
            device_id: "dev-1".into(),
            device_name: None,
        })
        .await
        .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));

        // …and a v1 code cannot register a key.
        let v1 = invitations.create("host".into(), vec![]);
        let mut via_v1 = key_claim(&v2, "dev-1", 1);
        via_v1.code = v1.code;
        let err = pair_device(&db.conn, &invitations, &requests, "host".into(), via_v1, None).await.unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));
    }

    #[tokio::test]
    async fn malformed_key_claims_keep_the_invitation() {
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let requests = allowing();
        let inv = key_invitation(&invitations);

        let mut bad_key = key_claim(&inv, "dev-1", 1);
        bad_key.device_pubkey = "short".into();
        let err = pair_device(&db.conn, &invitations, &requests, "host".into(), bad_key, None).await.unwrap_err();
        assert!(matches!(err.code, AppErrorCode::InvalidInput));
        let err = pair_device(&db.conn, &invitations, &requests, "host".into(), key_claim(&inv, "bad id", 1), None)
            .await
            .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::InvalidInput));

        // A key already paired as another device is refused, also without
        // burning the invitation.
        trusted_devices::register_key(&db.conn, "dev-0", "Old", &key_claim(&inv, "x", 1).device_pubkey)
            .await
            .unwrap();
        let err = pair_device(&db.conn, &invitations, &requests, "host".into(), key_claim(&inv, "dev-1", 1), None)
            .await
            .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::AlreadyExists));

        pair_device(&db.conn, &invitations, &requests, "host".into(), key_claim(&inv, "dev-1", 2), None)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn invitation_is_single_use() {
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let inv = invitations.create("host".into(), vec![]);

        let grant = claim(
            &db.conn,
            &invitations,
            "host".into(),
            claim_for(&inv, "dev-1"),
        )
        .await
        .unwrap();
        assert_eq!(grant.device_id, "dev-1");
        assert_eq!(grant.host_id, "host");

        let err = claim(
            &db.conn,
            &invitations,
            "host".into(),
            claim_for(&inv, "dev-2"),
        )
        .await
        .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));
    }

    #[tokio::test]
    async fn expired_invitation_is_rejected() {
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let now = Utc::now();
        let inv = invitations.create_at("host".into(), vec![], now);

        let later = now + Duration::seconds(INVITATION_TTL_SECS);
        let err = claim_at(
            &db.conn,
            &invitations,
            "host".into(),
            claim_for(&inv, "dev-1"),
            later,
        )
        .await
        .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));
    }

    #[tokio::test]
    async fn unknown_code_and_bad_device_id_are_rejected() {
        let db = fresh_in_memory_db().await;
        let invitations = PairingInvitations::default();
        let inv = invitations.create("host".into(), vec![]);

        let mut bogus = claim_for(&inv, "dev-1");
        bogus.code = "not-a-code".into();
        let err = claim(&db.conn, &invitations, "host".into(), bogus)
            .await
            .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::PermissionDenied));

        // A malformed device id is rejected without burning the invitation.
        let err = claim(
            &db.conn,
            &invitations,
            "host".into(),
            claim_for(&inv, "bad id"),
        )
        .await
        .unwrap_err();
        assert!(matches!(err.code, AppErrorCode::InvalidInput));
        claim(
            &db.conn,
            &invitations,
            "host".into(),
            claim_for(&inv, "dev-1"),
        )
        .await
        .unwrap();
    }
}
