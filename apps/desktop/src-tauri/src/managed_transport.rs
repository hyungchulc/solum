//! One authenticated API request over one direct HTTP/1 loopback connection.
//! A server must prove possession of the fresh per-launch secret on this exact
//! stream before receiving a credential, workspace key or request body.
use bytes::Bytes;
use hmac::{Hmac, KeyInit, Mac};
use http_body_util::{BodyExt, Full};
use hyper::{
    body::Incoming,
    client::conn::http1,
    header::{HeaderName, HeaderValue, CONNECTION, CONTENT_TYPE, HOST},
    Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use sha2::Sha256;
use solum_managed_launch::{LaunchChallenge, ManagedHttpToken};
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    net::TcpStream,
    task::JoinHandle,
    time::{sleep, timeout, Instant},
};
use url::Url;

pub const BODY_LIMIT: usize = 100 * 1024 * 1024;
pub const RESPONSE_LIMIT: usize = 128 * 1024 * 1024;
pub const MEDIA_LIMIT: usize = 8 * 1024 * 1024;
/// A file that is saved: what solumd holds at most (200 MB) and the names in a zip. The writer has the same limit.
pub const DOWNLOAD_LIMIT: usize = 256 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const PROOF_TIMEOUT: Duration = Duration::from_secs(3);
/// After the start, a proof that is late only means that solumd is at work: one long step, such as reading a large export of chats, holds up all of
/// its answers for some seconds. Nothing is sent before the proof, however long it takes.
const BUSY_TIMEOUT: Duration = Duration::from_secs(60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
const PROOF_PATH: &str = "/api/managed-proof";
const PROOF_DOMAIN: &[u8] = b"solum-managed-proof-v1\0";
const NONCE: &str = "x-solum-managed-nonce";
const PROOF: &str = "x-solum-managed-proof";
const TOKEN: &str = "x-solum-managed-token";

#[derive(Clone)]
pub struct Connection {
    pub port: u16,
    pub token: Arc<ManagedHttpToken>,
}
#[derive(Debug, PartialEq, Eq)]
pub enum TransportError {
    InvalidRequest,
    ConnectTransient,
    ConnectFailed,
    HandshakeFailed,
    ProofSetupFailed,
    PostProofClosed,
    PostProofTimedOut,
    PostProofFailed,
    ProofTimedOut,
    ProofFailed,
    TimedOut,
    TooLarge,
    InvalidResponse,
}
impl TransportError {
    pub fn message(&self) -> &'static str {
        match self {
            Self::InvalidRequest => "Invalid native daemon request.",
            Self::ConnectTransient | Self::ConnectFailed => {
                "The verified local daemon is unavailable."
            }
            Self::HandshakeFailed => "The local daemon HTTP connection could not be initialized.",
            Self::ProofSetupFailed => "The local daemon identity challenge could not be prepared.",
            Self::PostProofClosed => "The verified local daemon connection closed. Whether the request finished is unknown.",
            Self::PostProofTimedOut => "The verified local daemon connection did not become ready.",
            Self::PostProofFailed => "The verified local daemon request could not be completed.",
            Self::ProofTimedOut => "The local daemon identity proof timed out.",
            Self::ProofFailed => "The local daemon could not prove its identity.",
            Self::TimedOut => "The local daemon request timed out. Whether it finished is unknown.",
            Self::TooLarge => "The local daemon request or response is too large.",
            Self::InvalidResponse => "The local daemon returned an invalid response.",
        }
    }
}

pub fn valid_workspace(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

pub fn valid_attachment(value: &str) -> bool {
    valid_workspace(value)
}

pub fn valid_request_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

/// Validate origin-form, not a complete URL. Reject normalization/traversal
/// and all credential/proof endpoints from generic app requests.
pub fn valid_api_path(path: &str) -> bool {
    if path.len() > 8192
        || !path.starts_with("/api/")
        || path.starts_with("//")
        || path.contains('\\')
        || path.contains('#')
        || path.bytes().any(|b| b <= 0x20 || b == 0x7f)
    {
        return false;
    }
    let before_query = path.split('?').next().unwrap_or_default();
    if before_query == PROOF_PATH || before_query.split('/').any(|s| s == "." || s == "..") {
        return false;
    }
    let Ok(parsed) = Url::parse(&format!("http://127.0.0.1:1{path}")) else {
        return false;
    };
    parsed.host_str() == Some("127.0.0.1")
        && parsed.port() == Some(1)
        && parsed.path() == before_query
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.fragment().is_none()
}

pub struct ApiRequest {
    pub method: String,
    pub path: String,
    pub body: Option<String>,
    pub workspace: Option<String>,
    pub confirmed: bool,
}

pub struct Reply {
    pub status: u16,
    pub content_type: Option<String>,
    pub content_range: Option<String>,
    pub accept_ranges: Option<String>,
    pub body: Vec<u8>,
}

struct Driver(JoinHandle<()>);
impl Drop for Driver {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn token_header(token: &ManagedHttpToken) -> Result<HeaderValue, TransportError> {
    let mut value =
        HeaderValue::from_str(token.as_str()).map_err(|_| TransportError::ProofSetupFailed)?;
    value.set_sensitive(true);
    Ok(value)
}

fn lower_hex(value: &str) -> Option<[u8; 32]> {
    if value.len() != 64 {
        return None;
    }
    let mut bytes = [0; 32];
    let nibble = |b: u8| match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        _ => None,
    };
    for (i, pair) in value.as_bytes().chunks_exact(2).enumerate() {
        bytes[i] = nibble(pair[0])? * 16 + nibble(pair[1])?;
    }
    Some(bytes)
}

fn proof_valid(response: &Response<Incoming>, token: &ManagedHttpToken, nonce: &str) -> bool {
    if response.status() != StatusCode::NO_CONTENT
        || response.headers().get_all(PROOF).iter().count() != 1
    {
        return false;
    }
    let Some(proof) = response
        .headers()
        .get(PROOF)
        .and_then(|h| h.to_str().ok())
        .and_then(lower_hex)
    else {
        return false;
    };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(token.as_str().as_bytes()) else {
        return false;
    };
    mac.update(PROOF_DOMAIN);
    mac.update(nonce.as_bytes());
    mac.verify_slice(&proof).is_ok()
}

async fn bounded_body(mut body: Incoming, limit: usize) -> Result<Vec<u8>, TransportError> {
    let mut bytes = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| TransportError::InvalidResponse)?;
        if let Some(data) = frame.data_ref() {
            if data.len() > limit.saturating_sub(bytes.len()) {
                return Err(TransportError::TooLarge);
            }
            bytes.extend_from_slice(data);
        }
    }
    Ok(bytes)
}

async fn exchange(
    connection: Connection,
    mut request: Request<Full<Bytes>>,
    limit: usize,
    health: bool,
) -> Result<Reply, TransportError> {
    let patience = if health { PROOF_TIMEOUT } else { BUSY_TIMEOUT };
    let addr = SocketAddr::from(([127, 0, 0, 1], connection.port));
    let stream = timeout(CONNECT_TIMEOUT, TcpStream::connect(addr))
        .await
        .map_err(|_| TransportError::TimedOut)?
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::ConnectionRefused
            | std::io::ErrorKind::ConnectionReset
            | std::io::ErrorKind::ConnectionAborted
            | std::io::ErrorKind::Interrupted
            | std::io::ErrorKind::TimedOut
            | std::io::ErrorKind::WouldBlock => TransportError::ConnectTransient,
            _ => TransportError::ConnectFailed,
        })?;
    let (mut sender, conn) = timeout(PROOF_TIMEOUT, http1::handshake(TokioIo::new(stream)))
        .await
        .map_err(|_| TransportError::TimedOut)?
        .map_err(|_| TransportError::HandshakeFailed)?;
    let _driver = Driver(tokio::spawn(async move {
        let _ = conn.await;
    }));
    // Hyper's dispatch channel is not guaranteed ready as soon as the driver is spawned.
    timeout(PROOF_TIMEOUT, sender.ready())
        .await
        .map_err(|_| TransportError::ProofTimedOut)?
        .map_err(|_| TransportError::HandshakeFailed)?;
    let nonce_frame = LaunchChallenge::new().map_err(|_| TransportError::ProofSetupFailed)?;
    let nonce = std::str::from_utf8(&nonce_frame.frame()[..64])
        .map_err(|_| TransportError::ProofSetupFailed)?;
    let authority = format!("127.0.0.1:{}", connection.port);
    let challenge = Request::builder()
        .method("GET")
        .uri(PROOF_PATH)
        .header(HOST, &authority)
        .header(NONCE, nonce)
        .body(Full::new(Bytes::new()))
        .map_err(|_| TransportError::InvalidRequest)?;
    let proof = timeout(patience, sender.send_request(challenge))
        .await
        .map_err(|_| TransportError::ProofTimedOut)?
        .map_err(|_| TransportError::ProofFailed)?;
    if !proof_valid(&proof, &connection.token, nonce) {
        return Err(TransportError::ProofFailed);
    }
    timeout(patience, bounded_body(proof.into_body(), 0))
        .await
        .map_err(|_| TransportError::ProofTimedOut)?
        .map_err(|_| TransportError::ProofFailed)?;
    // Draining a 204 body can finish before Hyper's dispatcher advertises the
    // next request. Wait on this exact proven stream, not another connection.
    // No credential is inserted or application request submitted while waiting.
    timeout(PROOF_TIMEOUT, sender.ready())
        .await
        .map_err(|_| TransportError::PostProofTimedOut)?
        .map_err(|_| TransportError::PostProofClosed)?;
    // The sender belongs to the exact same HTTP1 connection. There is no pool,
    // reconnect, redirect or proxy. Only now insert credential and send data.
    request.headers_mut().insert(
        HOST,
        HeaderValue::from_str(&authority).map_err(|_| TransportError::InvalidRequest)?,
    );
    request.headers_mut().insert(
        HeaderName::from_static(TOKEN),
        token_header(&connection.token)?,
    );
    request
        .headers_mut()
        .insert(CONNECTION, HeaderValue::from_static("close"));
    let response = sender.send_request(request).await.map_err(|error| {
        if error.is_parse() {
            TransportError::InvalidResponse
        } else if error.is_canceled() || error.is_closed() || error.is_incomplete_message() {
            TransportError::PostProofClosed
        } else {
            TransportError::PostProofFailed
        }
    })?;
    if response.status().is_redirection() {
        return Err(TransportError::InvalidResponse);
    }
    let get = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|h| h.to_str().ok())
            .map(str::to_owned)
    };
    let status = response.status().as_u16();
    let content_type = get("content-type");
    // If a health status/identity reply is explicitly wrong, stop NOW.
    // Do not let a stalled error body turn an authentication/format failure
    // into a timeout eligible for another read-only readiness attempt.
    if health
        && (status != 200
            || response.headers().get_all(CONTENT_TYPE).iter().count() != 1
            || !content_type
                .as_deref()
                .is_some_and(|kind| kind.split(';').next() == Some("application/json")))
    {
        return Err(TransportError::InvalidResponse);
    }
    let content_range = get("content-range");
    let accept_ranges = get("accept-ranges");
    let body = bounded_body(response.into_body(), limit).await?;
    Ok(Reply {
        status,
        content_type,
        content_range,
        accept_ranges,
        body,
    })
}

const HEALTH_ATTEMPT_TIMEOUT: Duration = Duration::from_secs(5);
/// Overall startup readiness budget, including all attempts and backoff.
pub const STARTUP_HEALTH_TIMEOUT: Duration = Duration::from_secs(12);
const HEALTH_ATTEMPTS: usize = 3;
/// No app data, workspace selector or mutations are submitted for readiness.
async fn startup_health_once(
    connection: Connection,
    limit: Duration,
) -> Result<(), TransportError> {
    let request = Request::builder()
        .method("GET")
        .uri("/health")
        .body(Full::new(Bytes::new()))
        .map_err(|_| TransportError::InvalidRequest)?;
    let reply = timeout(limit, exchange(connection, request, 16 * 1024, true))
        .await
        .map_err(|_| TransportError::TimedOut)??;
    if reply.status != 200
        || !reply
            .content_type
            .as_deref()
            .is_some_and(|kind| kind.split(';').next() == Some("application/json"))
        || serde_json::from_slice::<serde_json::Value>(&reply.body)
            .ok()
            .and_then(|value| value.get("ok").and_then(|ok| ok.as_bool()))
            != Some(true)
    {
        return Err(TransportError::InvalidResponse);
    }
    Ok(())
}

#[cfg(test)]
async fn startup_health(connection: Connection) -> Result<(), TransportError> {
    startup_health_once(connection, HEALTH_ATTEMPT_TIMEOUT).await
}

#[derive(Debug, PartialEq, Eq)]
pub enum StartupHealthStop {
    Cancelled,
    ChildExited,
    ChildUnknown,
}
#[derive(Debug, PartialEq, Eq)]
pub enum StartupHealthError {
    Halted(StartupHealthStop),
    Transport(TransportError),
}
#[derive(Clone, Copy)]
struct HealthBudget {
    total: Duration,
    attempt: Duration,
    attempts: usize,
    backoff: Duration,
}
fn health_transient(error: &TransportError) -> bool {
    matches!(
        error,
        TransportError::ConnectTransient
            | TransportError::TimedOut
            | TransportError::ProofTimedOut
            | TransportError::PostProofClosed
            | TransportError::PostProofTimedOut
    )
}
/// This is the only retrying native exchange. GET /health is read-only,
/// credential-free until a fresh same-stream HMAC proof, and contains no
/// workspace selector/body. Explicit invalid proof/response or auth failure
/// is terminal; normal API/media/tray requests never use this loop.
pub async fn startup_health_retry(
    connection: Connection,
    check: impl FnMut() -> Result<(), StartupHealthStop>,
) -> Result<(), StartupHealthError> {
    health_retry(
        connection,
        check,
        HealthBudget {
            total: STARTUP_HEALTH_TIMEOUT,
            attempt: HEALTH_ATTEMPT_TIMEOUT,
            attempts: HEALTH_ATTEMPTS,
            backoff: Duration::from_millis(150),
        },
    )
    .await
}
async fn health_retry(
    connection: Connection,
    mut check: impl FnMut() -> Result<(), StartupHealthStop>,
    budget: HealthBudget,
) -> Result<(), StartupHealthError> {
    let deadline = Instant::now() + budget.total;
    let mut last = TransportError::TimedOut;
    for attempt in 0..budget.attempts {
        check().map_err(StartupHealthError::Halted)?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let mut pending = Box::pin(startup_health_once(
            connection.clone(),
            budget.attempt.min(remaining),
        ));
        let outcome = loop {
            // Poll the exact same attempt, never initiate another connection
            // just to check cancellation or liveness.
            match timeout(Duration::from_millis(50), pending.as_mut()).await {
                Ok(outcome) => break outcome,
                Err(_) => check().map_err(StartupHealthError::Halted)?,
            }
        };
        check().map_err(StartupHealthError::Halted)?;
        match outcome {
            Ok(()) => return Ok(()),
            Err(error) if !health_transient(&error) => {
                return Err(StartupHealthError::Transport(error))
            }
            Err(error) => last = error,
        }
        if attempt + 1 >= budget.attempts {
            break;
        }
        let backoff = budget
            .backoff
            .saturating_mul(u32::try_from(attempt + 1).unwrap_or(u32::MAX));
        let wake = (Instant::now() + backoff).min(deadline);
        while Instant::now() < wake {
            check().map_err(StartupHealthError::Halted)?;
            sleep(
                wake.saturating_duration_since(Instant::now())
                    .min(Duration::from_millis(50)),
            )
            .await;
        }
    }
    check().map_err(StartupHealthError::Halted)?;
    Err(StartupHealthError::Transport(last))
}

pub enum TrayRequest {
    Status,
    Capture { workspace: String, paused: bool },
}
/// The native tray needs no arbitrary API authority and never reads full workspace data.
pub async fn tray_request(
    connection: Connection,
    endpoint: TrayRequest,
) -> Result<Reply, TransportError> {
    let request = match endpoint {
        TrayRequest::Status => Request::builder()
            .method("GET")
            .uri("/api/tray-status")
            .body(Full::new(Bytes::new())),
        TrayRequest::Capture { workspace, paused } => {
            if !valid_workspace(&workspace) {
                return Err(TransportError::InvalidRequest);
            }
            Request::builder()
                .method("PATCH")
                .uri("/api/capture")
                .header("X-Solum-Workspace", workspace)
                .header("X-Solum-Request", "1")
                .header(CONTENT_TYPE, "application/json")
                .body(Full::new(Bytes::from(if paused {
                    r#"{"paused":true}"#
                } else {
                    r#"{"paused":false}"#
                })))
        }
    }
    .map_err(|_| TransportError::InvalidRequest)?;
    timeout(
        Duration::from_secs(4),
        exchange(connection, request, 32 * 1024, false),
    )
    .await
    .map_err(|_| TransportError::TimedOut)?
}

pub async fn request(connection: Connection, input: ApiRequest) -> Result<Reply, TransportError> {
    if !valid_api_path(&input.path)
        || !matches!(
            input.method.as_str(),
            "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
        )
        || input
            .workspace
            .as_deref()
            .is_some_and(|w| !valid_workspace(w))
    {
        return Err(TransportError::InvalidRequest);
    }
    if input.body.as_ref().is_some_and(|b| b.len() > BODY_LIMIT) {
        return Err(TransportError::TooLarge);
    }
    let mut builder = Request::builder()
        .method(input.method.as_str())
        .uri(input.path);
    if let Some(workspace) = input.workspace {
        builder = builder.header("X-Solum-Workspace", workspace);
    }
    if input.confirmed {
        builder = builder.header("X-Solum-Request", "1");
    }
    if input.body.is_some() {
        builder = builder.header(CONTENT_TYPE, "application/json");
    }
    let request = builder
        .body(Full::new(Bytes::from(input.body.unwrap_or_default())))
        .map_err(|_| TransportError::InvalidRequest)?;
    timeout(
        REQUEST_TIMEOUT,
        exchange(connection, request, RESPONSE_LIMIT, false),
    )
    .await
    .map_err(|_| TransportError::TimedOut)?
}

/// Bound single-range media requests even when the WebView requests an open range.
pub fn bounded_range(value: Option<&str>) -> Option<String> {
    let Some(value) = value else {
        return Some(format!("bytes=0-{}", MEDIA_LIMIT - 1));
    };
    let (a, b) = value.strip_prefix("bytes=")?.split_once('-')?;
    if a.is_empty() {
        let suffix = b.parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        return Some(format!("bytes=-{}", suffix.min(MEDIA_LIMIT as u64)));
    }
    let start = a.parse::<u64>().ok()?;
    let max = start.checked_add(MEDIA_LIMIT as u64 - 1)?;
    let end = if b.is_empty() {
        max
    } else {
        b.parse::<u64>().ok()?.min(max)
    };
    if end < start {
        return None;
    }
    Some(format!("bytes={start}-{end}"))
}

pub async fn media(
    connection: Connection,
    attachment: &str,
    workspace: &str,
    range: Option<&str>,
) -> Result<Reply, TransportError> {
    if !valid_attachment(attachment) || !valid_workspace(workspace) {
        return Err(TransportError::InvalidRequest);
    }
    let range = bounded_range(range).ok_or(TransportError::InvalidRequest)?;
    let request = Request::builder()
        .method("GET")
        .uri(format!("/api/attachments/{attachment}/audio"))
        .header("Range", range)
        .header("X-Solum-Workspace", workspace)
        .body(Full::new(Bytes::new()))
        .map_err(|_| TransportError::InvalidRequest)?;
    timeout(
        Duration::from_secs(30),
        exchange(connection, request, MEDIA_LIMIT, false),
    )
    .await
    .map_err(|_| TransportError::TimedOut)?
}

/// A file that solumd holds for a Save button. It is given out once, whole or not at all.
#[cfg(unix)]
pub async fn download(
    connection: Connection,
    id: &str,
    workspace: &str,
) -> Result<Vec<u8>, TransportError> {
    if !valid_request_id(id) || !valid_workspace(workspace) {
        return Err(TransportError::InvalidRequest);
    }
    let request = Request::builder()
        .method("GET")
        .uri(format!("/api/desktop/download/{id}"))
        .header("X-Solum-Workspace", workspace)
        .header("X-Solum-Request", "1")
        .body(Full::new(Bytes::new()))
        .map_err(|_| TransportError::InvalidRequest)?;
    let reply = timeout(
        REQUEST_TIMEOUT,
        exchange(connection, request, DOWNLOAD_LIMIT, false),
    )
    .await
    .map_err(|_| TransportError::TimedOut)??;
    if reply.status != 200 || reply.content_type.as_deref() != Some("application/octet-stream") {
        return Err(TransportError::InvalidResponse);
    }
    Ok(reply.body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
    };

    fn read_message(reader: &mut BufReader<std::net::TcpStream>) -> (String, Vec<u8>) {
        let mut head = String::new();
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            head.push_str(&line);
            if line == "\r\n" {
                break;
            }
            assert!(head.len() < 8192);
        }
        let len = header(&head, "content-length")
            .and_then(|n| n.parse::<usize>().ok())
            .unwrap_or(0);
        assert!(len < 1024);
        let mut body = vec![0; len];
        reader.read_exact(&mut body).unwrap();
        (head, body)
    }
    fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
        head.lines()
            .skip(1)
            .filter_map(|line| line.split_once(':'))
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.trim())
    }
    fn mock_connection(listener: &TcpListener) -> Connection {
        Connection {
            port: listener.local_addr().unwrap().port(),
            token: Arc::new(LaunchChallenge::new().unwrap().http_token()),
        }
    }
    fn input() -> ApiRequest {
        ApiRequest {
            method: "POST".into(),
            path: "/api/inert?name=fixture".into(),
            body: Some("{\"fixture\":true}".into()),
            workspace: Some("fixture-key".into()),
            confirmed: true,
        }
    }
    #[test]
    fn path_and_ranges_are_bounded() {
        for bad in [
            "http://evil.invalid/api/x",
            "//evil.invalid/api/x",
            "/api/../health",
            "/api/%2e%2e/health",
            "/api/managed-proof",
            "/api/x#frag",
            "/api/x\\y",
            "/api/x\r\nX: y",
        ] {
            assert!(!valid_api_path(bad), "{bad}");
        }
        assert!(valid_api_path("/api/records/id?search=a%20b"));
        assert!(valid_workspace("fixture-key"));
        assert!(!valid_workspace("../foo"));
        assert_eq!(
            bounded_range(Some("bytes=0-0")).as_deref(),
            Some("bytes=0-0")
        );
        assert_eq!(
            bounded_range(Some("bytes=10-")).unwrap(),
            format!("bytes=10-{}", 10 + MEDIA_LIMIT - 1)
        );
        assert_eq!(bounded_range(Some("bytes=0-1,4-5")), None);
    }
    #[test]
    fn proof_and_api_use_same_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let fixture_token = connection.token.clone();
        let worker = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (first, body) = read_message(&mut reader);
            assert!(first.starts_with("GET /api/managed-proof HTTP/1.1"));
            assert!(
                header(&first, TOKEN).is_none()
                    && header(&first, "x-solum-workspace").is_none()
                    && body.is_empty()
            );
            let nonce = header(&first, NONCE).unwrap();
            assert!(lower_hex(nonce).is_some());
            let mut mac =
                Hmac::<Sha256>::new_from_slice(fixture_token.as_str().as_bytes()).unwrap();
            mac.update(PROOF_DOMAIN);
            mac.update(nonce.as_bytes());
            let proof = mac
                .finalize()
                .into_bytes()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            write!(
                stream,
                "HTTP/1.1 204 No Content\r\nX-Solum-Managed-Proof: {proof}\r\n\r\n"
            )
            .unwrap();
            let (next, body) = read_message(&mut reader);
            assert!(next.starts_with("POST /api/inert?name=fixture HTTP/1.1"));
            assert_eq!(header(&next, TOKEN), Some(fixture_token.as_str()));
            assert_eq!(header(&next, "x-solum-workspace"), Some("fixture-key"));
            assert_eq!(header(&next, "x-solum-request"), Some("1"));
            assert_eq!(body, b"{\"fixture\":true}");
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        let reply = tauri::async_runtime::block_on(request(connection, input())).unwrap();
        assert_eq!(reply.status, 200);
        assert_eq!(reply.body, b"{}");
        worker.join().unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn a_held_file_comes_whole_or_not_at_all() {
        const ID: &str = "12345678-1234-4234-8234-123456789abc";
        for (head, whole) in [
            (
                "200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 4",
                true,
            ),
            (
                "200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 9",
                false,
            ),
            (
                "200 OK\r\nContent-Type: application/json\r\nContent-Length: 4",
                false,
            ),
            (
                "404 Not Found\r\nContent-Type: application/octet-stream\r\nContent-Length: 4",
                false,
            ),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let connection = mock_connection(&listener);
            let token = connection.token.clone();
            let worker = thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (first, _) = read_message(&mut reader);
                let mut mac = Hmac::<Sha256>::new_from_slice(token.as_str().as_bytes()).unwrap();
                mac.update(PROOF_DOMAIN);
                mac.update(header(&first, NONCE).unwrap().as_bytes());
                let proof = mac
                    .finalize()
                    .into_bytes()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>();
                write!(
                    stream,
                    "HTTP/1.1 204 No Content\r\nX-Solum-Managed-Proof: {proof}\r\n\r\n"
                )
                .unwrap();
                let (next, _) = read_message(&mut reader);
                assert!(next.starts_with(&format!("GET /api/desktop/download/{ID} HTTP/1.1")));
                assert_eq!(header(&next, "x-solum-workspace"), Some("fixture-key"));
                assert_eq!(header(&next, "x-solum-request"), Some("1"));
                write!(
                    stream,
                    "HTTP/1.1 {head}\r\nConnection: close\r\n\r\nPK\u{3}\u{4}"
                )
                .unwrap();
            });
            let bytes = tauri::async_runtime::block_on(download(connection, ID, "fixture-key"));
            assert_eq!(bytes.ok(), whole.then(|| b"PK\x03\x04".to_vec()), "{head}");
            worker.join().unwrap();
        }
        // Nothing but an id of solumd gets into the address.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        for (id, workspace) in [("../settings", "fixture-key"), (ID, "../x")] {
            let made = download(mock_connection(&listener), id, workspace);
            assert_eq!(
                tauri::async_runtime::block_on(made),
                Err(TransportError::InvalidRequest)
            );
        }
    }
    #[test]
    fn startup_health_requires_proof_and_positive_bounded_json() {
        for (body, expected) in [
            (r#"{"ok":true}"#, true),
            (r#"{"ok":false}"#, false),
            ("not json", false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let connection = mock_connection(&listener);
            let token = connection.token.clone();
            let worker = thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (first, empty) = read_message(&mut reader);
                assert!(header(&first, TOKEN).is_none() && empty.is_empty());
                let mut mac = Hmac::<Sha256>::new_from_slice(token.as_str().as_bytes()).unwrap();
                mac.update(PROOF_DOMAIN);
                mac.update(header(&first, NONCE).unwrap().as_bytes());
                let proof = mac
                    .finalize()
                    .into_bytes()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>();
                write!(
                    stream,
                    "HTTP/1.1 204 No Content\r\nX-Solum-Managed-Proof: {proof}\r\n\r\n"
                )
                .unwrap();
                let (next, empty) = read_message(&mut reader);
                assert!(next.starts_with("GET /health HTTP/1.1"));
                assert_eq!(header(&next, TOKEN), Some(token.as_str()));
                assert!(header(&next, "x-solum-workspace").is_none() && empty.is_empty());
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            assert_eq!(
                tauri::async_runtime::block_on(startup_health(connection)).is_ok(),
                expected
            );
            worker.join().unwrap();
        }
    }
    fn fixture_budget() -> HealthBudget {
        HealthBudget {
            total: Duration::from_millis(1000),
            attempt: Duration::from_millis(200),
            attempts: 3,
            backoff: Duration::from_millis(20),
        }
    }
    fn fixture_accept(listener: &TcpListener) -> std::net::TcpStream {
        listener.set_nonblocking(true).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    return stream;
                }
                Err(error)
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        && std::time::Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(5))
                }
                Err(error) => panic!("fixture accept failed: {error:?}"),
            }
        }
    }
    fn fixture_proof(stream: &mut std::net::TcpStream, head: &str, token: &ManagedHttpToken) {
        let mut mac = Hmac::<Sha256>::new_from_slice(token.as_str().as_bytes()).unwrap();
        mac.update(PROOF_DOMAIN);
        mac.update(header(head, NONCE).unwrap().as_bytes());
        let proof = mac
            .finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        write!(
            stream,
            "HTTP/1.1 204 No Content\r\nX-Solum-Managed-Proof: {proof}\r\n\r\n"
        )
        .unwrap();
    }
    #[test]
    fn startup_health_retry_only_reopens_after_transient_timeout_with_new_proof() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let token = connection.token.clone();
        let worker = thread::spawn(move || {
            let first = fixture_accept(&listener);
            let mut reader = BufReader::new(first.try_clone().unwrap());
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            let nonce = header(&challenge, NONCE).unwrap().to_owned();
            // Synthetic transient stall: no explicit proof has arrived.
            thread::sleep(Duration::from_millis(260));
            assert!(matches!(reader.read(&mut [0u8; 1]), Ok(0) | Err(_)));
            drop(first);
            let mut next = fixture_accept(&listener);
            let mut reader = BufReader::new(next.try_clone().unwrap());
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            assert_ne!(header(&challenge, NONCE), Some(nonce.as_str()));
            fixture_proof(&mut next, &challenge, &token);
            let (request, empty) = read_message(&mut reader);
            assert!(request.starts_with("GET /health HTTP/1.1") && empty.is_empty());
            assert_eq!(header(&request, TOKEN), Some(token.as_str()));
            assert!(header(&request, "x-solum-workspace").is_none());
            next.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();
        });
        assert_eq!(
            tauri::async_runtime::block_on(health_retry(connection, || Ok(()), fixture_budget())),
            Ok(())
        );
        worker.join().unwrap();
    }
    #[test]
    fn startup_health_retry_reproves_after_valid_proof_stream_closes() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let token = connection.token.clone();
        let worker = thread::spawn(move || {
            let mut first = fixture_accept(&listener);
            let mut reader = BufReader::new(first.try_clone().unwrap());
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            let nonce = header(&challenge, NONCE).unwrap().to_owned();
            let mut mac = Hmac::<Sha256>::new_from_slice(token.as_str().as_bytes()).unwrap();
            mac.update(PROOF_DOMAIN);
            mac.update(nonce.as_bytes());
            let proof = mac
                .finalize()
                .into_bytes()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            write!(first, "HTTP/1.1 204 No Content\r\nConnection: close\r\nX-Solum-Managed-Proof: {proof}\r\n\r\n").unwrap();
            drop(reader);
            drop(first);
            let mut second = fixture_accept(&listener);
            let mut reader = BufReader::new(second.try_clone().unwrap());
            let (fresh, empty) = read_message(&mut reader);
            assert!(header(&fresh, TOKEN).is_none() && empty.is_empty());
            assert_ne!(header(&fresh, NONCE), Some(nonce.as_str()));
            fixture_proof(&mut second, &fresh, &token);
            let (request, empty) = read_message(&mut reader);
            assert!(request.starts_with("GET /health HTTP/1.1") && empty.is_empty());
            assert_eq!(header(&request, TOKEN), Some(token.as_str()));
            assert!(header(&request, "x-solum-workspace").is_none());
            second.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();
        });
        assert_eq!(
            tauri::async_runtime::block_on(health_retry(connection, || Ok(()), fixture_budget())),
            Ok(())
        );
        worker.join().unwrap();
    }
    #[test]
    fn startup_health_retry_does_not_reopen_a_proved_stream_with_invalid_http() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let token = connection.token.clone();
        let worker = thread::spawn(move || {
            let mut stream = fixture_accept(&listener);
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            fixture_proof(&mut stream, &challenge, &token);
            let (request, empty) = read_message(&mut reader);
            assert!(request.starts_with("GET /health HTTP/1.1") && empty.is_empty());
            stream.write_all(b"INVALID HTTP STATUS\r\n\r\n").unwrap();
            drop(reader);
            drop(stream);
            listener.set_nonblocking(true).unwrap();
            thread::sleep(Duration::from_millis(100));
            assert!(listener.accept().is_err(), "invalid HTTP is terminal");
        });
        assert_eq!(
            tauri::async_runtime::block_on(health_retry(connection, || Ok(()), fixture_budget())),
            Err(StartupHealthError::Transport(
                TransportError::InvalidResponse
            ))
        );
        worker.join().unwrap();
    }
    #[test]
    fn startup_health_retry_tolerates_transient_listener_not_yet_available() {
        let initial = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&initial);
        let port = connection.port;
        let token = connection.token.clone();
        drop(initial);
        // A delayed synthetic listener on the allocated loopback address.
        let worker = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
            let mut stream = fixture_accept(&listener);
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            fixture_proof(&mut stream, &challenge, &token);
            let (request, empty) = read_message(&mut reader);
            assert!(request.starts_with("GET /health HTTP/1.1") && empty.is_empty());
            assert_eq!(header(&request, TOKEN), Some(token.as_str()));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}").unwrap();
        });
        assert_eq!(
            tauri::async_runtime::block_on(health_retry(
                connection,
                || Ok(()),
                HealthBudget {
                    backoff: Duration::from_millis(100),
                    ..fixture_budget()
                }
            )),
            Ok(())
        );
        worker.join().unwrap();
    }
    #[test]
    fn startup_health_retry_rejects_wrong_proof_and_never_tries_again() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let worker = thread::spawn(move || {
            let mut stream = fixture_accept(&listener);
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            write!(
                stream,
                "HTTP/1.1 204 No Content\r\nX-Solum-Managed-Proof: {}\r\n\r\n",
                "0".repeat(64)
            )
            .unwrap();
            assert!(matches!(reader.read(&mut [0u8; 1]), Ok(0) | Err(_)));
            thread::sleep(Duration::from_millis(100));
            assert!(listener.accept().is_err());
        });
        assert_eq!(
            tauri::async_runtime::block_on(health_retry(connection, || Ok(()), fixture_budget())),
            Err(StartupHealthError::Transport(TransportError::ProofFailed))
        );
        worker.join().unwrap();
    }
    #[test]
    fn startup_health_retry_rejects_explicit_auth_failure_before_stalled_body() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let token = connection.token.clone();
        let worker = thread::spawn(move || {
            let mut stream = fixture_accept(&listener);
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            fixture_proof(&mut stream, &challenge, &token);
            assert!(read_message(&mut reader)
                .0
                .starts_with("GET /health HTTP/1.1"));
            // Header explicitly refuses authentication; no complete body.
            stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 20\r\n\r\n").unwrap();
            thread::sleep(Duration::from_millis(260));
            assert!(listener.accept().is_err());
        });
        assert_eq!(
            tauri::async_runtime::block_on(health_retry(connection, || Ok(()), fixture_budget())),
            Err(StartupHealthError::Transport(
                TransportError::InvalidResponse
            ))
        );
        worker.join().unwrap();
    }
    #[test]
    fn startup_health_retry_stops_on_owned_child_exit_while_proof_waits() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let started = std::time::Instant::now();
        let worker = thread::spawn(move || {
            let stream = fixture_accept(&listener);
            let mut reader = BufReader::new(stream);
            let (challenge, empty) = read_message(&mut reader);
            assert!(header(&challenge, TOKEN).is_none() && empty.is_empty());
            assert!(matches!(reader.read(&mut [0u8; 1]), Ok(0) | Err(_)));
            thread::sleep(Duration::from_millis(100));
            assert!(listener.accept().is_err());
        });
        assert_eq!(
            tauri::async_runtime::block_on(health_retry(
                connection,
                || {
                    if started.elapsed() > Duration::from_millis(70) {
                        Err(StartupHealthStop::ChildExited)
                    } else {
                        Ok(())
                    }
                },
                fixture_budget()
            )),
            Err(StartupHealthError::Halted(StartupHealthStop::ChildExited))
        );
        worker.join().unwrap();
    }
    #[test]
    fn tray_capture_uses_owned_scope_and_explicit_intent_on_proved_stream() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let token = connection.token.clone();
        let worker = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (first, empty) = read_message(&mut reader);
            assert!(header(&first, TOKEN).is_none() && empty.is_empty());
            let mut mac = Hmac::<Sha256>::new_from_slice(token.as_str().as_bytes()).unwrap();
            mac.update(PROOF_DOMAIN);
            mac.update(header(&first, NONCE).unwrap().as_bytes());
            let proof = mac
                .finalize()
                .into_bytes()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            write!(
                stream,
                "HTTP/1.1 204 No Content\r\nX-Solum-Managed-Proof: {proof}\r\n\r\n"
            )
            .unwrap();
            let (next, body) = read_message(&mut reader);
            assert!(next.starts_with("PATCH /api/capture HTTP/1.1"));
            assert_eq!(header(&next, TOKEN), Some(token.as_str()));
            assert_eq!(header(&next, "x-solum-workspace"), Some("shown-fixture"));
            assert_eq!(header(&next, "x-solum-request"), Some("1"));
            assert_eq!(body, br#"{"paused":true}"#);
            stream.write_all(b"HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
            listener.set_nonblocking(true).unwrap();
            thread::sleep(Duration::from_millis(100));
            assert!(listener.accept().is_err(), "stale capture must not retry");
        });
        let reply = tauri::async_runtime::block_on(tray_request(
            connection,
            TrayRequest::Capture {
                workspace: "shown-fixture".into(),
                paused: true,
            },
        ))
        .unwrap();
        assert_eq!(reply.status, 409);
        worker.join().unwrap();
    }
    #[test]
    fn a_request_waits_while_solumd_is_at_one_long_step() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let token = connection.token.clone();
        let worker = thread::spawn(move || {
            // The system takes the connection, and solumd comes to it only now.
            thread::sleep(PROOF_TIMEOUT + Duration::from_millis(500));
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (first, _) = read_message(&mut reader);
            fixture_proof(&mut stream, &first, &token);
            let (next, _) = read_message(&mut reader);
            assert_eq!(header(&next, TOKEN), Some(token.as_str()));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        let reply = tauri::async_runtime::block_on(request(connection, input()))
            .unwrap_or_else(|error| panic!("{error:?}"));
        assert_eq!(reply.status, 200);
        worker.join().unwrap();
    }
    #[test]
    fn a_file_that_is_too_large_has_a_word_of_its_own_and_is_not_sent() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut large = input();
        large.body = Some("a".repeat(BODY_LIMIT + 1));
        let refused = tauri::async_runtime::block_on(request(mock_connection(&listener), large));
        assert!(matches!(refused, Err(TransportError::TooLarge)));
        listener.set_nonblocking(true).unwrap();
        assert!(listener.accept().is_err(), "nothing is sent");
    }
    #[test]
    fn unrelated_listener_never_receives_token_or_body() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let worker = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (first, body) = read_message(&mut reader);
            assert!(header(&first, TOKEN).is_none() && body.is_empty());
            assert!(lower_hex(header(&first, NONCE).unwrap()).is_some());
            write!(
                stream,
                "HTTP/1.1 204 No Content\r\nX-Solum-Managed-Proof: {}\r\n\r\n",
                "0".repeat(64)
            )
            .unwrap();
            let mut extra = [0; 1];
            // EOF or reset proves no authenticated request on this stream.
            assert!(matches!(reader.read(&mut extra), Ok(0) | Err(_)));
        });
        assert!(matches!(
            tauri::async_runtime::block_on(request(connection, input())),
            Err(TransportError::ProofFailed)
        ));
        worker.join().unwrap();
    }
    #[test]
    fn valid_proof_then_disconnect_does_not_reconnect() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let connection = mock_connection(&listener);
        let token = connection.token.clone();
        let worker = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (first, body) = read_message(&mut reader);
            assert!(header(&first, TOKEN).is_none() && body.is_empty());
            let mut mac = Hmac::<Sha256>::new_from_slice(token.as_str().as_bytes()).unwrap();
            mac.update(PROOF_DOMAIN);
            mac.update(header(&first, NONCE).unwrap().as_bytes());
            let proof = mac
                .finalize()
                .into_bytes()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            write!(stream,"HTTP/1.1 204 No Content\r\nConnection: close\r\nX-Solum-Managed-Proof: {proof}\r\n\r\n").unwrap();
            drop(reader);
            drop(stream);
            listener.set_nonblocking(true).unwrap();
            thread::sleep(Duration::from_millis(150));
            assert!(listener.accept().is_err(), "must not open a second stream");
        });
        assert!(tauri::async_runtime::block_on(request(connection, input())).is_err());
        worker.join().unwrap();
    }
}
