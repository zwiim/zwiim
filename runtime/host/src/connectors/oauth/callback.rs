//! The one-shot listener that catches the browser's redirect back from the
//! authorization server (RFC 8252 §7.3). It binds a loopback address on a
//! random port, apart from the Host's API listener, takes exactly one
//! request and closes, or closes when its deadline passes. Never
//! `localhost`, never an address other machines can reach.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use subtle::ConstantTimeEq;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinSet;
use url::Url;

use super::{issuers_match, OauthError};

pub const CALLBACK_PATH: &str = "/oauth/callback";
/// How long a sign-in may wait for the browser.
pub const CALLBACK_DEADLINE: Duration = Duration::from_secs(10 * 60);
/// A browser sends its request line at once; a connection that doesn't is
/// not one.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REQUEST: usize = 8 * 1024;

pub struct CallbackListener {
    listener: TcpListener,
    redirect_uri: String,
}

impl CallbackListener {
    /// Binds `127.0.0.1` (else `[::1]`) on a random port.
    pub async fn bind() -> Result<Self, OauthError> {
        Self::bind_preferring(None).await
    }

    /// Like [`Self::bind`], on `port` if it is free, so a client registered
    /// with that exact redirect can be used again.
    pub async fn bind_preferring(port: Option<u16>) -> Result<Self, OauthError> {
        for ip in [
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            IpAddr::V6(Ipv6Addr::LOCALHOST),
        ] {
            for port in port.into_iter().chain([0]) {
                if let Ok(listener) = TcpListener::bind(SocketAddr::new(ip, port)).await {
                    let addr = listener.local_addr().map_err(unavailable)?;
                    let host = match ip {
                        IpAddr::V4(ip) => ip.to_string(),
                        IpAddr::V6(ip) => format!("[{ip}]"),
                    };
                    return Ok(Self {
                        listener,
                        redirect_uri: format!("http://{host}:{}{CALLBACK_PATH}", addr.port()),
                    });
                }
            }
        }
        Err(OauthError::Discovery(
            "Zwiim couldn't open a local address to finish the sign-in on".into(),
        ))
    }

    /// The exact `redirect_uri` for the authorization request.
    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.listener
            .local_addr()
            .expect("a bound listener has an address")
    }

    /// Waits for the browser's one request and returns the authorization
    /// code, and the browser, which waits for its page until the sign-in is
    /// over. The request must carry `expected_state`, and `iss` naming
    /// `expected_iss` (required when `iss_required`, RFC 9207). Any other
    /// request, even for another path, is the one request: it is answered and
    /// the listener closes. A connection that sends no request, like a
    /// browser's spare one, doesn't count. After `deadline` the listener
    /// closes with [`OauthError::Timeout`].
    pub async fn wait(
        self,
        expected_state: &str,
        expected_iss: &str,
        iss_required: bool,
        deadline: Duration,
    ) -> Result<(String, Browser), OauthError> {
        let listener = self.listener;
        let Ok(first) = tokio::time::timeout(deadline, first_request(&listener)).await else {
            return Err(OauthError::Timeout);
        };
        let (stream, line) = first?;
        // Closed before the answer is written: nothing else gets in.
        drop(listener);
        let browser = Browser {
            stream: Some(stream),
        };
        match check(&line, expected_state, expected_iss, iss_required) {
            Ok(code) => Ok((code, browser)),
            Err(e) => {
                browser.answer(Some(&e)).await;
                Err(e)
            }
        }
    }
}

/// The browser that brought the code back, waiting to be told how the
/// sign-in ended. Dropped unanswered, as when the sign-in is cancelled or
/// started again, it is told the sign-in stopped.
pub struct Browser {
    stream: Option<TcpStream>,
}

impl Browser {
    /// Shows the sign-in's end: done, or `failed` and why.
    pub async fn answer(mut self, failed: Option<&OauthError>) {
        if let Some(mut stream) = self.stream.take() {
            respond(&mut stream, failed).await;
        }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        let Some(mut stream) = self.stream.take() else {
            return;
        };
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let stopped = OauthError::Internal("the sign-in was stopped in Zwiim".into());
                respond(&mut stream, Some(&stopped)).await;
            });
        }
    }
}

/// The first connection to send a request, and its request line.
async fn first_request(listener: &TcpListener) -> Result<(TcpStream, String), OauthError> {
    let mut reading = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (mut stream, _) = accepted.map_err(unavailable)?;
                reading.spawn(async move {
                    let line = read_request_line(&mut stream).await;
                    (stream, line)
                });
            }
            Some(done) = reading.join_next() => {
                if let Ok((stream, Some(line))) = done {
                    return Ok((stream, line));
                }
            }
        }
    }
}

fn unavailable(e: std::io::Error) -> OauthError {
    OauthError::Discovery(format!("the local sign-in address stopped working: {e}"))
}

/// The first line of the request, or `None` if the connection sent none.
async fn read_request_line(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut chunk = [0u8; 1024];
    let read = async {
        while !head.contains(&b'\n') && head.len() < MAX_REQUEST {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => head.extend_from_slice(&chunk[..n]),
            }
        }
    };
    let _ = tokio::time::timeout(REQUEST_TIMEOUT, read).await;
    let line = head
        .split(|b| *b == b'\n')
        .next()
        .filter(|l| !l.is_empty())?;
    Some(String::from_utf8_lossy(line).trim_end().to_string())
}

fn check(
    request_line: &str,
    expected_state: &str,
    expected_iss: &str,
    iss_required: bool,
) -> Result<String, OauthError> {
    let mut parts = request_line.split(' ');
    let target = match (parts.next(), parts.next()) {
        (Some("GET"), Some(target)) => target,
        _ => return Err(OauthError::State),
    };
    let url = Url::parse(&format!("http://callback{target}")).map_err(|_| OauthError::State)?;
    if url.path() != CALLBACK_PATH {
        return Err(OauthError::State);
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    let state = param("state").ok_or(OauthError::State)?;
    if !bool::from(state.as_bytes().ct_eq(expected_state.as_bytes())) {
        return Err(OauthError::State);
    }
    match param("iss") {
        Some(iss) if !issuers_match(&iss, expected_iss) => {
            return Err(OauthError::Issuer(
                "the sign-in answer came from a different server than the one asked".into(),
            ))
        }
        None if iss_required => {
            return Err(OauthError::Issuer(
                "the sign-in answer doesn't say which server it came from".into(),
            ))
        }
        _ => {}
    }
    match param("error").as_deref() {
        Some("access_denied") => return Err(OauthError::Denied),
        Some(error) => {
            return Err(OauthError::Token(format!(
                "the sign-in server answered with the error {error}"
            )))
        }
        None => {}
    }
    param("code")
        .filter(|code| !code.is_empty())
        .ok_or_else(|| OauthError::Token("the sign-in answer had no code".into()))
}

/// A small page. A failure says why, in the words Zwiim shows too; of the
/// request, only an `error` the sign-in server named can appear in it,
/// escaped, and only after the state matched.
async fn respond(stream: &mut TcpStream, failed: Option<&OauthError>) {
    let (status, text) = match failed {
        None => (
            "200 OK",
            "Signed in. You can close this tab and return to Zwiim.".to_string(),
        ),
        Some(OauthError::Denied) => (
            "200 OK",
            "Sign-in cancelled. You can close this tab.".to_string(),
        ),
        Some(OauthError::State) => ("404 Not Found", "Nothing here.".to_string()),
        Some(why) => (
            "400 Bad Request",
            format!(
                "Sign-in didn't finish: {}. Close this tab, go back to Zwiim and choose Sign in again.",
                escape(why.to_string().trim_end_matches('.'))
            ),
        ),
    };
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>Zwiim</title><body style=\"font:16px system-ui;margin:3em\">{text}"
    );
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = tokio::time::timeout(REQUEST_TIMEOUT, async {
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
    })
    .await;
}

/// `text` safe to put in HTML.
fn escape(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '&' => "&amp;".to_string(),
            '<' => "&lt;".to_string(),
            '>' => "&gt;".to_string(),
            '"' => "&quot;".to_string(),
            '\'' => "&#39;".to_string(),
            c => c.to_string(),
        })
        .collect()
}
