//! A connector's circuit breaker (connector design r3 ADR-9). After
//! [`FAILURES`] service failures in a row, calls are refused at once for a
//! pause instead of each waiting on a service that is down; then one trial
//! call goes through. Kept in memory: a Host restart starts closed.

use std::sync::Mutex;
use std::time::Duration;

use tokio::time::Instant;

/// Service failures in a row that pause calls.
pub const FAILURES: u32 = 3;
/// The first pause; each failed trial doubles it, up to [`MAX_PAUSE`].
const FIRST_PAUSE: Duration = Duration::from_secs(30);
const MAX_PAUSE: Duration = Duration::from_secs(300);
/// A trial out longer than any call may take (120 s) was abandoned, its
/// call dropped before it ended; the next call becomes the trial.
const TRIAL_LIMIT: Duration = Duration::from_secs(150);

/// Whether a call may go to the service.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Admit {
    Go,
    /// Refused; this long is left of the pause (zero while a trial runs).
    Paused(Duration),
}

#[derive(Debug)]
enum Phase {
    Closed {
        failures: u32,
    },
    Open {
        until: Instant,
    },
    /// One trial call is out, since then.
    Trial {
        since: Instant,
    },
}

#[derive(Debug)]
struct State {
    phase: Phase,
    pause: Duration,
}

#[derive(Debug)]
pub struct Breaker(Mutex<State>);

impl Default for Breaker {
    fn default() -> Self {
        Self(Mutex::new(State {
            phase: Phase::Closed { failures: 0 },
            pause: FIRST_PAUSE,
        }))
    }
}

impl Breaker {
    /// Whether a call may go now. Every [`Admit::Go`] must be followed by
    /// [`answered`](Self::answered), [`failed`](Self::failed) or
    /// [`skipped`](Self::skipped).
    pub fn admit(&self, now: Instant) -> Admit {
        let mut state = self.0.lock().unwrap();
        match state.phase {
            Phase::Closed { .. } => Admit::Go,
            Phase::Open { until } if now >= until => {
                state.phase = Phase::Trial { since: now };
                Admit::Go
            }
            Phase::Open { until } => Admit::Paused(until - now),
            Phase::Trial { since } if now.duration_since(since) >= TRIAL_LIMIT => {
                state.phase = Phase::Trial { since: now };
                Admit::Go
            }
            Phase::Trial { .. } => Admit::Paused(Duration::ZERO),
        }
    }

    /// The service answered, whatever it said.
    pub fn answered(&self) {
        let mut state = self.0.lock().unwrap();
        state.phase = Phase::Closed { failures: 0 };
        state.pause = FIRST_PAUSE;
    }

    /// The service couldn't be reached, timed out or dropped the call.
    pub fn failed(&self, now: Instant) {
        let mut state = self.0.lock().unwrap();
        match state.phase {
            Phase::Closed { failures } if failures + 1 < FAILURES => {
                state.phase = Phase::Closed {
                    failures: failures + 1,
                };
            }
            Phase::Closed { .. } => {
                state.phase = Phase::Open {
                    until: now + state.pause,
                };
            }
            Phase::Trial { .. } => {
                state.pause = (state.pause * 2).min(MAX_PAUSE);
                state.phase = Phase::Open {
                    until: now + state.pause,
                };
            }
            // Calls admitted before it opened, ending late.
            Phase::Open { .. } => {}
        }
    }

    /// The call ended before it said anything about the service (a locked
    /// keychain, a database error). A trial gives way to the next call.
    pub fn skipped(&self, now: Instant) {
        let mut state = self.0.lock().unwrap();
        if matches!(state.phase, Phase::Trial { .. }) {
            state.phase = Phase::Open { until: now };
        }
    }

    /// The connector was checked again and answered.
    pub fn reset(&self) {
        self.answered();
    }
}

#[cfg(test)]
mod tests;
