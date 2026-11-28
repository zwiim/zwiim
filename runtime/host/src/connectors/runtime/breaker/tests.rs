use std::time::Duration;

use tokio::time::Instant;

use super::{Admit, Breaker};

fn fail(breaker: &Breaker, times: usize, now: Instant) {
    for _ in 0..times {
        assert_eq!(breaker.admit(now), Admit::Go);
        breaker.failed(now);
    }
}

#[test]
fn three_failures_in_a_row_pause_calls_and_a_success_between_resets_the_count() {
    let breaker = Breaker::default();
    let now = Instant::now();
    fail(&breaker, 2, now);
    assert_eq!(breaker.admit(now), Admit::Go);
    breaker.answered();
    fail(&breaker, 2, now);
    assert_eq!(breaker.admit(now), Admit::Go, "two since the success");
    breaker.failed(now);
    assert_eq!(
        breaker.admit(now + Duration::from_secs(10)),
        Admit::Paused(Duration::from_secs(20))
    );
}

#[test]
fn after_the_pause_one_trial_goes_through_and_its_answer_closes_it() {
    let breaker = Breaker::default();
    let now = Instant::now();
    fail(&breaker, 3, now);
    let later = now + Duration::from_secs(30);
    assert_eq!(breaker.admit(later), Admit::Go, "the trial");
    assert_eq!(
        breaker.admit(later),
        Admit::Paused(Duration::ZERO),
        "others wait while the trial runs"
    );
    breaker.answered();
    assert_eq!(breaker.admit(later), Admit::Go);
    assert_eq!(breaker.admit(later), Admit::Go);
}

#[test]
fn each_failed_trial_doubles_the_pause_up_to_five_minutes() {
    let breaker = Breaker::default();
    let mut now = Instant::now();
    fail(&breaker, 3, now);
    for pause in [60, 120, 240, 300, 300] {
        now += Duration::from_secs(300);
        assert_eq!(breaker.admit(now), Admit::Go, "trial");
        breaker.failed(now);
        assert_eq!(
            breaker.admit(now),
            Admit::Paused(Duration::from_secs(pause))
        );
    }
    // A success starts over at 30 s.
    now += Duration::from_secs(300);
    assert_eq!(breaker.admit(now), Admit::Go);
    breaker.answered();
    fail(&breaker, 3, now);
    assert_eq!(breaker.admit(now), Admit::Paused(Duration::from_secs(30)));
}

#[test]
fn a_trial_that_ends_without_reaching_the_service_lets_the_next_call_try() {
    let breaker = Breaker::default();
    let now = Instant::now();
    fail(&breaker, 3, now);
    let later = now + Duration::from_secs(30);
    assert_eq!(breaker.admit(later), Admit::Go);
    breaker.skipped(later);
    assert_eq!(
        breaker.admit(later),
        Admit::Go,
        "the next call is the trial"
    );
}

#[test]
fn a_reset_closes_it() {
    let breaker = Breaker::default();
    let now = Instant::now();
    fail(&breaker, 3, now);
    breaker.reset();
    assert_eq!(breaker.admit(now), Admit::Go);
    fail(&breaker, 2, now);
    assert_eq!(breaker.admit(now), Admit::Go, "the count started over");
}

#[test]
fn an_abandoned_trial_gives_way_once_no_call_could_still_be_running() {
    let breaker = Breaker::default();
    let now = Instant::now();
    fail(&breaker, 3, now);
    let trial = now + Duration::from_secs(30);
    assert_eq!(breaker.admit(trial), Admit::Go);
    // Its call was dropped and never ended.
    assert_eq!(
        breaker.admit(trial + Duration::from_secs(149)),
        Admit::Paused(Duration::ZERO)
    );
    assert_eq!(breaker.admit(trial + Duration::from_secs(150)), Admit::Go);
}
