//! Devices waiting for the host's owner to allow them.
//!
//! A device that redeems a pairing code is not trusted yet: the host raises a
//! request, local clients show it ("Pixel 8 wants to connect · 4821 ·
//! Allow / Deny"), and the pairing goes on only when the owner allows it.
//! Deny, no answer within [`PAIRING_APPROVAL_TIMEOUT`], or a device that is
//! gone all end it untrusted.
//!
//! The four digits ([`super::pairing::match_code`]) come from the pairing's
//! own Noise handshake, so a device that copied the QR shows different ones
//! than the owner's phone. A second device presenting a code a waiting
//! request already redeemed is refused, and the waiting request is marked
//! `reused` so the owner is warned before allowing it.
//!
//! Requests live in memory only, like invitations: a restart refuses them.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, oneshot};

/// How long a pairing waits for Allow. Under Cloudflare's 100 s cut-off for
/// a silent WebSocket, which a relayed pairing waits on.
pub const PAIRING_APPROVAL_TIMEOUT: Duration = Duration::from_secs(90);
const EVENTS_CAPACITY: usize = 16;

/// A device asking to be trusted, as local clients show it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PairRequest {
    pub request_id: String,
    pub device_id: String,
    pub device_name: String,
    /// Four digits the device shows too; absent for a pairing without a
    /// handshake (`device.pair` over HTTP).
    pub match_code: Option<String>,
    pub requested_at: DateTime<Utc>,
    /// Another device also presented this request's code.
    pub reused: bool,
}

/// What local clients hear.
#[derive(Clone, Debug, PartialEq)]
pub enum PairEvent {
    /// New, or changed (`reused`).
    Requested(PairRequest),
    Resolved { request_id: String, allowed: bool },
}

struct Waiting {
    request: PairRequest,
    code_hash: String,
    answer: Option<oneshot::Sender<bool>>,
}

pub struct PairRequests {
    waiting: Mutex<HashMap<String, Waiting>>,
    events: broadcast::Sender<PairEvent>,
    timeout: Duration,
}

impl Default for PairRequests {
    fn default() -> Self {
        Self::with_timeout(PAIRING_APPROVAL_TIMEOUT)
    }
}

impl PairRequests {
    pub fn with_timeout(timeout: Duration) -> Self {
        Self { waiting: Mutex::default(), events: broadcast::channel(EVENTS_CAPACITY).0, timeout }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PairEvent> {
        self.events.subscribe()
    }

    /// Ask the owner, and wait for the answer: `true` only for Allow. The
    /// request is gone when this returns or is dropped.
    pub async fn ask(
        &self,
        code_hash: String,
        device_id: String,
        device_name: String,
        match_code: Option<String>,
    ) -> bool {
        let (answer, answered) = oneshot::channel();
        let request = PairRequest {
            request_id: uuid::Uuid::new_v4().to_string(),
            device_id,
            device_name,
            match_code,
            requested_at: Utc::now(),
            reused: false,
        };
        let request_id = request.request_id.clone();
        self.waiting.lock().unwrap().insert(
            request_id.clone(),
            Waiting { request: request.clone(), code_hash, answer: Some(answer) },
        );
        let mut asked = Asked { requests: self, request_id, allowed: false };
        let _ = self.events.send(PairEvent::Requested(request));
        asked.allowed = matches!(tokio::time::timeout(self.timeout, answered).await, Ok(Ok(true)));
        asked.allowed
    }

    /// The owner's answer. `false` when no such request waits.
    pub fn answer(&self, request_id: &str, allow: bool) -> bool {
        let sender = self.waiting.lock().unwrap().get_mut(request_id).and_then(|w| w.answer.take());
        sender.is_some_and(|s| s.send(allow).is_ok())
    }

    /// Waiting requests, oldest first.
    pub fn pending(&self) -> Vec<PairRequest> {
        let mut requests: Vec<_> = self.waiting.lock().unwrap().values().map(|w| w.request.clone()).collect();
        requests.sort_by_key(|r| r.requested_at);
        requests
    }

    /// Another device presented the code hashing to `code_hash`: mark the
    /// waiting request that redeemed it. `false` when none did.
    pub fn flag_reused(&self, code_hash: &str) -> bool {
        let changed = {
            let mut waiting = self.waiting.lock().unwrap();
            waiting.values_mut().find(|w| w.code_hash == code_hash).map(|w| {
                w.request.reused = true;
                w.request.clone()
            })
        };
        match changed {
            Some(request) => {
                let _ = self.events.send(PairEvent::Requested(request));
                true
            }
            None => false,
        }
    }
}

/// Removes a request when its `ask` ends, however it ends.
struct Asked<'a> {
    requests: &'a PairRequests,
    request_id: String,
    allowed: bool,
}

impl Drop for Asked<'_> {
    fn drop(&mut self) {
        self.requests.waiting.lock().unwrap().remove(&self.request_id);
        let resolved = PairEvent::Resolved { request_id: self.request_id.clone(), allowed: self.allowed };
        let _ = self.requests.events.send(resolved);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    async fn raised(requests: &PairRequests, events: &mut broadcast::Receiver<PairEvent>) -> PairRequest {
        let PairEvent::Requested(request) = events.recv().await.unwrap() else { panic!("not requested") };
        assert_eq!(requests.pending(), [request.clone()]);
        request
    }

    #[tokio::test]
    async fn allow_and_deny_answer_the_waiting_request() {
        let requests = Arc::new(PairRequests::default());
        for allow in [true, false] {
            let mut events = requests.subscribe();
            let asking = tokio::spawn({
                let requests = requests.clone();
                async move { requests.ask("h".into(), "dev".into(), "Pixel 8".into(), Some("4821".into())).await }
            });
            let request = raised(&requests, &mut events).await;
            assert_eq!((request.device_name.as_str(), request.match_code.as_deref()), ("Pixel 8", Some("4821")));
            assert!(requests.answer(&request.request_id, allow));
            assert_eq!(asking.await.unwrap(), allow);
            assert_eq!(
                events.recv().await.unwrap(),
                PairEvent::Resolved { request_id: request.request_id.clone(), allowed: allow }
            );
            assert!(requests.pending().is_empty());
            assert!(!requests.answer(&request.request_id, true), "answered once");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_unanswered_request_times_out_refused() {
        let requests = Arc::new(PairRequests::default());
        let mut events = requests.subscribe();
        let asking = tokio::spawn({
            let requests = requests.clone();
            async move { requests.ask("h".into(), "dev".into(), "Pixel 8".into(), None).await }
        });
        let request = raised(&requests, &mut events).await;
        tokio::time::advance(PAIRING_APPROVAL_TIMEOUT).await;
        assert!(!asking.await.unwrap());
        assert_eq!(events.recv().await.unwrap(), PairEvent::Resolved { request_id: request.request_id, allowed: false });
        assert!(requests.pending().is_empty());
    }

    #[tokio::test]
    async fn a_reused_hash_flags_the_waiting_request() {
        let requests = Arc::new(PairRequests::default());
        let mut events = requests.subscribe();
        let asking = tokio::spawn({
            let requests = requests.clone();
            async move { requests.ask("h".into(), "dev".into(), "Pixel 8".into(), None).await }
        });
        let request = raised(&requests, &mut events).await;
        assert!(!requests.flag_reused("other"));
        assert!(requests.flag_reused("h"));
        let PairEvent::Requested(flagged) = events.recv().await.unwrap() else { panic!("no update") };
        assert_eq!((flagged.request_id.as_str(), flagged.reused), (request.request_id.as_str(), true));
        assert!(requests.pending()[0].reused);
        requests.answer(&request.request_id, false);
        asking.await.unwrap();
    }

    #[tokio::test]
    async fn a_request_whose_device_left_is_gone() {
        let requests = Arc::new(PairRequests::default());
        let mut events = requests.subscribe();
        let asking = tokio::spawn({
            let requests = requests.clone();
            async move { requests.ask("h".into(), "dev".into(), "Pixel 8".into(), None).await }
        });
        raised(&requests, &mut events).await;
        asking.abort();
        let _ = asking.await;
        assert!(matches!(events.recv().await.unwrap(), PairEvent::Resolved { allowed: false, .. }));
        assert!(requests.pending().is_empty());
    }
}
