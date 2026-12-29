//! Private writer-bridge framing. No native renderer command or production
//! daemon fd injection yet: the signed helper and native issuer remain dormant.
#![allow(dead_code)]
use super::native_capture_transport::{Binding, DormantSession};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use solum_managed_launch::CaptureWriterKey;
use std::{
    io::{self, Read, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    time::{Duration, Instant},
};
const MAX_BODY: usize = 7 * 1024 * 1024;
const MAX_FRAME: usize = MAX_BODY.div_ceil(3) * 4 + 256;
const FRESHNESS: Duration = Duration::from_secs(15);
fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "private capture writer bridge rejected",
    )
}
fn hex(data: &[u8]) -> String {
    data.iter().map(|v| format!("{v:02x}")).collect()
}
fn unhex(value: &str) -> Option<[u8; 32]> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, x) in out.iter_mut().enumerate() {
        *x = u8::from_str_radix(&value[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}
fn hash(domain: &str, value: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(domain.as_bytes());
    h.update([0]);
    h.update(value);
    hex(&h.finalize())
}
fn nonce() -> String {
    let mut data = [0u8; 32];
    unsafe { libc::arc4random_buf(data.as_mut_ptr().cast(), data.len()) };
    hex(&data)
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    body: String,
    mac: String,
}
fn auth(key: &[u8; 32], direction: &str, salt: &str, body: &[u8]) -> Hmac<Sha256> {
    let mut h = Hmac::<Sha256>::new_from_slice(key).expect("fixed HMAC key");
    h.update(b"solum-capture-writer-frame-v1\0");
    h.update(direction.as_bytes());
    h.update(&[0]);
    h.update(salt.as_bytes());
    h.update(&[0]);
    h.update(body);
    h
}
fn encode<T: Serialize>(
    key: &[u8; 32],
    direction: &str,
    salt: &str,
    value: &T,
) -> io::Result<Vec<u8>> {
    let body = serde_json::to_vec(value).map_err(|_| invalid())?;
    if body.len() > MAX_BODY {
        return Err(invalid());
    }
    let envelope = Envelope {
        body: STANDARD.encode(&body),
        mac: hex(&auth(key, direction, salt, &body).finalize().into_bytes()),
    };
    let mut out = serde_json::to_vec(&envelope).map_err(|_| invalid())?;
    out.push(b'\n');
    Ok(out)
}
fn decode<T: for<'de> Deserialize<'de> + Serialize>(
    key: &[u8; 32],
    direction: &str,
    salt: &str,
    frame: &[u8],
) -> io::Result<T> {
    if frame.len() > MAX_FRAME {
        return Err(invalid());
    }
    let envelope: Envelope = serde_json::from_slice(frame).map_err(|_| invalid())?;
    if serde_json::to_vec(&envelope).map_err(|_| invalid())? != frame {
        return Err(invalid());
    }
    let body = STANDARD.decode(&envelope.body).map_err(|_| invalid())?;
    if body.len() > MAX_BODY || STANDARD.encode(&body) != envelope.body {
        return Err(invalid());
    }
    let tag = unhex(&envelope.mac).ok_or_else(invalid)?;
    auth(key, direction, salt, &body)
        .verify_slice(&tag)
        .map_err(|_| invalid())?;
    let value: T = serde_json::from_slice(&body).map_err(|_| invalid())?;
    // All expected daemon responses use declared field order; enforce exact
    // serialization and reject unknown/duplicate fields with typed structs.
    if serde_json::to_vec(&value).map_err(|_| invalid())? != body {
        return Err(invalid());
    }
    Ok(value)
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HelloRequest {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    seq: u64,
    host_nonce: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HelloResponse {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    seq: u64,
    host_nonce: String,
    daemon_nonce: String,
    workspace_key: String,
    launch_digest: String,
    canonical_policy: String,
    binding: Binding,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AdmitRequest {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    seq: u64,
    binding: Binding,
    session: String,
    explicit_consent: bool,
    helper_nonce: String,
    helper_host_nonce: String,
    helper_pid: u32,
    helper_start_seconds: u64,
    helper_start_micros: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AdmittedResponse {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    seq: u64,
    session: String,
    binding: Binding,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppSource {
    name: String,
    bundle_id: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Context {
    active_app: AppSource,
    window_title: String,
    window_identity: String,
    display_id: u64,
    visible_apps: Vec<AppSource>,
    visible_notification_apps: Vec<AppSource>,
    visible_window_titles: Vec<String>,
    has_complete_source_inventory: bool,
    secure_field_active: bool,
}
impl Context {
    fn digest(&self) -> io::Result<String> {
        if !self.has_complete_source_inventory
            || self.secure_field_active
            || self.display_id == 0
            || self.display_id > 9_007_199_254_740_991
        {
            return Err(invalid());
        }
        let pair = |a: &AppSource| [a.name.clone(), a.bundle_id.clone()];
        let bytes = serde_json::to_vec(&(
            pair(&self.active_app),
            &self.window_title,
            &self.window_identity,
            self.display_id,
            self.visible_apps.iter().map(pair).collect::<Vec<_>>(),
            self.visible_notification_apps
                .iter()
                .map(pair)
                .collect::<Vec<_>>(),
            &self.visible_window_titles,
            self.has_complete_source_inventory,
            self.secure_field_active,
        ))
        .map_err(|_| invalid())?;
        if bytes.len() > 64 * 1024 {
            return Err(invalid());
        }
        Ok(hash("solum-capture-writer-context-v1", &bytes))
    }
}
#[derive(Serialize)]
struct PrepareRequest<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    version: u8,
    seq: u64,
    binding: &'a Binding,
    session: &'a str,
    context: &'a Context,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Prepared {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    seq: u64,
    session: String,
    binding: Binding,
    receipt: String,
    context: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RevalidateRequest<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    version: u8,
    seq: u64,
    binding: &'a Binding,
    session: &'a str,
    receipt: &'a str,
    context: &'a Context,
    acquisition_id: u64,
    acquisition_nonce: &'a str,
    context_digest: &'a str,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    seq: u64,
    session: String,
    binding: Binding,
    receipt: String,
    acquisition_id: u64,
    acquisition_nonce: String,
    context: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample<'a> {
    context: &'a Context,
    text: &'a str,
    captured_at: &'a str,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommitRequest<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    version: u8,
    seq: u64,
    binding: &'a Binding,
    session: &'a str,
    receipt: &'a str,
    acquisition_id: u64,
    acquisition_nonce: &'a str,
    sample: Sample<'a>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Committed {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    seq: u64,
    session: String,
    binding: Binding,
    stored: bool,
}
/// No production issuer. Future native-only direct gesture + same helper
/// generation closure must be supplied; no public serializer or IPC.
struct WriterWire<V> {
    stream: UnixStream,
    key: CaptureWriterKey,
    salt: String,
    deadline: Instant,
    current: V,
}
impl<V> Drop for WriterWire<V> {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}
impl<V: FnMut() -> bool> WriterWire<V> {
    fn check(&mut self) -> io::Result<Duration> {
        if !(self.current)() {
            return Err(invalid());
        }
        self.deadline
            .checked_duration_since(Instant::now())
            .filter(|x| !x.is_zero())
            .map(|x| x.min(Duration::from_millis(50)))
            .ok_or_else(invalid)
    }
    fn exchange<Q: Serialize, R: for<'de> Deserialize<'de> + Serialize>(
        &mut self,
        request: &Q,
    ) -> io::Result<R> {
        self.exchange_guarded(request, || true)
    }
    fn exchange_guarded<Q: Serialize, R: for<'de> Deserialize<'de> + Serialize>(
        &mut self,
        request: &Q,
        mut extra_current: impl FnMut() -> bool,
    ) -> io::Result<R> {
        if !extra_current() {
            return Err(invalid());
        }
        let bytes = encode(self.key.as_bytes(), "host", &self.salt, request)?;
        let mut offset = 0;
        while offset < bytes.len() {
            self.check()?;
            if !extra_current() {
                return Err(invalid());
            }
            match self.stream.write(&bytes[offset..]) {
                Ok(0) => return Err(invalid()),
                Ok(n) => offset += n,
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::Interrupted
                            | io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                    ) =>
                {
                    continue
                }
                Err(e) => return Err(e),
            }
        }
        let mut out = Vec::new();
        // Replies contain only control metadata and receipts, not capture text.
        loop {
            self.check()?;
            if !extra_current() {
                return Err(invalid());
            }
            let mut b = [0u8; 1];
            match self.stream.read(&mut b) {
                Ok(1) if b[0] == b'\n' => break,
                Ok(1) if out.len() < MAX_FRAME => out.push(b[0]),
                Ok(_) => return Err(invalid()),
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::Interrupted
                            | io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                    ) =>
                {
                    continue
                }
                Err(e) => return Err(e),
            }
        }
        self.check()?;
        if !extra_current() {
            return Err(invalid());
        }
        decode(self.key.as_bytes(), "daemon", &self.salt, &out)
    }
    fn hello(
        stream: UnixStream,
        key: CaptureWriterKey,
        expected_workspace: &str,
        expected_launch: &str,
        current: V,
    ) -> io::Result<Offered<V>> {
        // Configure once while peer is live. On Darwin changing timeout
        // after peer closes can fail EINVAL even with a buffered final reply.
        stream.set_read_timeout(Some(Duration::from_millis(50)))?;
        stream.set_write_timeout(Some(Duration::from_millis(50)))?;
        let mut wire = Self {
            stream,
            key,
            salt: "initial".into(),
            deadline: Instant::now() + FRESHNESS,
            current,
        };
        let own = nonce();
        let reply: HelloResponse = wire.exchange(&HelloRequest {
            kind: "hello".into(),
            version: 1,
            seq: 1,
            host_nonce: own.clone(),
        })?;
        if reply.kind != "hello"
            || reply.version != 1
            || reply.seq != 1
            || reply.host_nonce != own
            || unhex(&reply.daemon_nonce).is_none()
            || own == reply.daemon_nonce
            || reply.workspace_key != expected_workspace
            || reply.launch_digest != expected_launch
            || reply.binding
                != Binding::from_canonical(
                    reply.workspace_key.as_bytes(),
                    reply.launch_digest.as_bytes(),
                    reply.canonical_policy.as_bytes(),
                )
        {
            return Err(invalid());
        }
        wire.salt = own + &reply.daemon_nonce;
        Ok(Offered {
            wire,
            binding: reply.binding,
            canonical_policy: reply.canonical_policy,
        })
    }
}
struct Offered<V> {
    wire: WriterWire<V>,
    binding: Binding,
    canonical_policy: String,
}
struct Admitted<V> {
    wire: WriterWire<V>,
    binding: Binding,
    session: String,
}
struct Pending<V> {
    admitted: Admitted<V>,
    receipt: String,
    context: String,
}
struct Granted<V> {
    pending: Pending<V>,
    receipt: String,
    id: u64,
    nonce: String,
}
impl<V: FnMut() -> bool> Offered<V> {
    fn native_review(
        &self,
        intent: super::managed_daemon::NativeCaptureGestureIntent,
        host: &super::managed_daemon::ManagedDaemonHost,
        language: &str,
    ) -> Option<super::native_capture_transport::Consent> {
        super::native_capture_transport::review_native_consent(
            intent,
            host,
            &self.binding,
            &self.canonical_policy,
            language,
        )
    }
    /// Caller must bind this exact offer to a fresh direct native consent and
    /// verified helper receipt; no production caller exists.
    fn admit<U: FnMut(u32, &Binding) -> bool>(
        mut self,
        helper: &mut DormantSession<U>,
    ) -> io::Result<Admitted<V>> {
        let receipt = helper.claim_writer_receipt()?;
        let session = receipt.session();
        let confirmed_binding = receipt.binding();
        let (helper_nonce, helper_host_nonce) = receipt.nonces();
        let generation = receipt.generation();
        let expected = hex(&Sha256::digest(
            [
                "solum-capture-session-v2",
                helper_nonce,
                helper_host_nonce,
                &self.binding.workspace,
                &self.binding.generation,
                &self.binding.policy,
            ]
            .join("\0")
            .as_bytes(),
        ));
        if unhex(session).is_none()
            || *confirmed_binding != self.binding
            || unhex(helper_nonce).is_none()
            || unhex(helper_host_nonce).is_none()
            || helper_nonce == helper_host_nonce
            || session != expected
        {
            return Err(invalid());
        }
        let request = AdmitRequest {
            kind: "admit".into(),
            version: 1,
            seq: 2,
            binding: self.binding.clone(),
            session: session.into(),
            explicit_consent: true,
            helper_nonce: helper_nonce.into(),
            helper_host_nonce: helper_host_nonce.into(),
            helper_pid: generation.pid,
            helper_start_seconds: generation.start_seconds,
            helper_start_micros: generation.start_micros,
        };
        // Request owns all fields. While waiting on the writer, the exact
        // helper must remain live; recheck full signed identity/consent again
        // after the authenticated daemon response, before returning admission.
        let reply: AdmittedResponse = self
            .wire
            .exchange_guarded(&request, || helper.receipt_liveness())?;
        let current = helper.receipt_if_current()?;
        if current.session() != request.session || *current.binding() != self.binding {
            return Err(invalid());
        }
        if reply.kind != "admitted"
            || reply.version != 1
            || reply.seq != 2
            || reply.binding != self.binding
            || reply.session != request.session
        {
            return Err(invalid());
        }
        Ok(Admitted {
            wire: self.wire,
            binding: self.binding,
            session: request.session,
        })
    }
}
impl<V: FnMut() -> bool> Admitted<V> {
    fn prepare(mut self, context: &Context) -> io::Result<Pending<V>> {
        let digest = context.digest()?;
        let reply: Prepared = self.wire.exchange(&PrepareRequest {
            kind: "prepare",
            version: 1,
            seq: 3,
            binding: &self.binding,
            session: &self.session,
            context,
        })?;
        if reply.kind != "prepared"
            || reply.version != 1
            || reply.seq != 3
            || reply.binding != self.binding
            || reply.session != self.session
            || reply.context != digest
            || unhex(&reply.receipt).is_none()
        {
            return Err(invalid());
        }
        Ok(Pending {
            admitted: self,
            receipt: reply.receipt,
            context: digest,
        })
    }
}
impl<V: FnMut() -> bool> Pending<V> {
    fn grant(
        mut self,
        context: &Context,
        id: u64,
        helper_nonce: &str,
        helper_context_digest: &str,
    ) -> io::Result<Granted<V>> {
        if id == 0
            || id > 9_007_199_254_740_991
            || unhex(helper_nonce).is_none()
            || context.digest()? != self.context
            || helper_context_digest != self.context
        {
            return Err(invalid());
        }
        let a = &mut self.admitted;
        let reply: Grant = a.wire.exchange(&RevalidateRequest {
            kind: "revalidate",
            version: 1,
            seq: 4,
            binding: &a.binding,
            session: &a.session,
            receipt: &self.receipt,
            context,
            acquisition_id: id,
            acquisition_nonce: helper_nonce,
            context_digest: &self.context,
        })?;
        if reply.kind != "grant"
            || reply.version != 1
            || reply.seq != 4
            || reply.binding != a.binding
            || reply.session != a.session
            || reply.context != self.context
            || reply.acquisition_id != id
            || reply.acquisition_nonce != helper_nonce
            || unhex(&reply.receipt).is_none()
            || reply.receipt == self.receipt
        {
            return Err(invalid());
        }
        Ok(Granted {
            pending: self,
            receipt: reply.receipt,
            id,
            nonce: helper_nonce.into(),
        })
    }
}
impl<V: FnMut() -> bool> Granted<V> {
    /// Ownership consumed even on timeout; no retry of a potentially committed sample.
    fn commit(mut self, context: &Context, text: &str, captured_at: &str) -> io::Result<()> {
        if context.digest()? != self.pending.context || text.len() > 1024 * 1024 {
            return Err(invalid());
        }
        let a = &mut self.pending.admitted;
        let reply: Committed = a.wire.exchange(&CommitRequest {
            kind: "commit",
            version: 1,
            seq: 5,
            binding: &a.binding,
            session: &a.session,
            receipt: &self.receipt,
            acquisition_id: self.id,
            acquisition_nonce: &self.nonce,
            sample: Sample {
                context,
                text,
                captured_at,
            },
        })?;
        if reply.kind != "committed"
            || reply.version != 1
            || reply.seq != 5
            || reply.binding != a.binding
            || reply.session != a.session
            || !reply.stored
        {
            return Err(invalid());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn writer_wire_actual_socketpair_complete_one_use_typed_sequence() {
        use serde_json::Value;
        use solum_managed_launch::LaunchChallenge;
        let challenge = LaunchChallenge::new().unwrap();
        let key = challenge.capture_writer_key();
        let peer_key = *key.as_bytes();
        let (host, mut peer) = UnixStream::pair().unwrap();
        let workspace = "abcd".repeat(8);
        let launch = "12".repeat(32);
        let policy = "[1,true,5,[],[],[],true,true]".to_owned();
        let binding =
            Binding::from_canonical(workspace.as_bytes(), launch.as_bytes(), policy.as_bytes());
        let peer_binding = binding.clone();
        let mut helper_session =
            super::super::native_capture_transport::tests::synthetic_session_for_binding(
                binding.clone(),
            );
        let session = helper_session
            .receipt_if_current()
            .unwrap()
            .session()
            .to_owned();
        let context = Context {
            active_app: AppSource {
                name: "Fixture editor".into(),
                bundle_id: "example.fixture".into(),
            },
            window_title: "Invented window".into(),
            window_identity: "fixture:1".into(),
            display_id: 1,
            visible_apps: vec![],
            visible_notification_apps: vec![],
            visible_window_titles: vec!["Invented window".into()],
            has_complete_source_inventory: true,
            secure_field_active: false,
        };
        let context_hash = context.digest().unwrap();
        let peer_context = context_hash.clone();
        let peer_session = session.clone();
        let w = workspace.clone();
        let l = launch.clone();
        let worker = std::thread::spawn(move || {
            peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            fn receive(peer: &mut UnixStream, key: &[u8; 32], salt: &str) -> Value {
                let mut buf = Vec::new();
                loop {
                    let mut b = [0];
                    peer.read_exact(&mut b).unwrap();
                    if b[0] == b'\n' {
                        break;
                    }
                    buf.push(b[0]);
                }
                let env: Envelope = serde_json::from_slice(&buf).unwrap();
                let body = STANDARD.decode(env.body).unwrap();
                auth(key, "host", salt, &body)
                    .verify_slice(&unhex(&env.mac).unwrap())
                    .unwrap();
                serde_json::from_slice(&body).unwrap()
            }
            fn send(peer: &mut UnixStream, key: &[u8; 32], salt: &str, value: &impl Serialize) {
                peer.write_all(&encode(key, "daemon", salt, value).unwrap())
                    .unwrap();
            }
            let hello = receive(&mut peer, &peer_key, "initial");
            let host_nonce = hello["hostNonce"].as_str().unwrap().to_owned();
            let daemon_nonce = "ef".repeat(32);
            send(
                &mut peer,
                &peer_key,
                "initial",
                &HelloResponse {
                    kind: "hello".into(),
                    version: 1,
                    seq: 1,
                    host_nonce: host_nonce.clone(),
                    daemon_nonce: daemon_nonce.clone(),
                    workspace_key: w,
                    launch_digest: l,
                    canonical_policy: policy,
                    binding: peer_binding.clone(),
                },
            );
            let salt = host_nonce + &daemon_nonce;
            let admit = receive(&mut peer, &peer_key, &salt);
            assert_eq!(admit["session"], peer_session);
            assert_eq!(admit["explicitConsent"], true);
            assert!(admit["helperPid"].as_u64().unwrap() > 1);
            assert!(admit["helperStartSeconds"].as_u64().unwrap() > 0);
            send(
                &mut peer,
                &peer_key,
                &salt,
                &AdmittedResponse {
                    kind: "admitted".into(),
                    version: 1,
                    seq: 2,
                    session: peer_session.clone(),
                    binding: peer_binding.clone(),
                },
            );
            let prepare = receive(&mut peer, &peer_key, &salt);
            assert_eq!(prepare["type"], "prepare");
            assert_eq!(prepare["seq"], 3);
            let receipt = "01".repeat(32);
            send(
                &mut peer,
                &peer_key,
                &salt,
                &Prepared {
                    kind: "prepared".into(),
                    version: 1,
                    seq: 3,
                    session: peer_session.clone(),
                    binding: peer_binding.clone(),
                    receipt: receipt.clone(),
                    context: peer_context.clone(),
                },
            );
            let grant = receive(&mut peer, &peer_key, &salt);
            assert_eq!(grant["receipt"], receipt);
            assert_eq!(grant["contextDigest"], peer_context);
            let helper = grant["acquisitionNonce"].as_str().unwrap().to_owned();
            let final_receipt = "02".repeat(32);
            send(
                &mut peer,
                &peer_key,
                &salt,
                &Grant {
                    kind: "grant".into(),
                    version: 1,
                    seq: 4,
                    session: peer_session.clone(),
                    binding: peer_binding.clone(),
                    receipt: final_receipt.clone(),
                    acquisition_id: 2,
                    acquisition_nonce: helper,
                    context: peer_context,
                },
            );
            let commit = receive(&mut peer, &peer_key, &salt);
            assert_eq!(commit["receipt"], final_receipt);
            assert_eq!(commit["sample"]["text"], "invented");
            send(
                &mut peer,
                &peer_key,
                &salt,
                &Committed {
                    kind: "committed".into(),
                    version: 1,
                    seq: 5,
                    session: peer_session,
                    binding: peer_binding,
                    stored: true,
                },
            );
        });
        let offered = WriterWire::hello(host, key, &workspace, &launch, || true).unwrap();
        let admitted = offered.admit(&mut helper_session).unwrap();
        let pending = admitted.prepare(&context).unwrap();
        let granted = pending
            .grant(&context, 2, &"99".repeat(32), &context_hash)
            .unwrap();
        granted
            .commit(&context, "invented", "2026-01-01T00:00:00.000Z")
            .unwrap();
        worker.join().unwrap();
        assert!(helper_session.unavailable().is_ok());
    }
    /// Explicit synthetic cross-language integration only. Requires the
    /// already-installed local Node/tsx, no actual daemon, signing or screen.
    #[test]
    #[ignore]
    fn actual_managed_launcher_node_writer_offer_is_dormant_and_not_delegated() {
        use solum_managed_launch::start_owned_authenticated_with_writer_channel;
        use std::{path::PathBuf, process::Command, sync::atomic::AtomicBool};
        let node = PathBuf::from(
            std::env::var_os("SOLUM_TEST_NODE_BIN").expect("explicit fixture Node path"),
        );
        assert!(node.is_absolute());
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/daemon")
            .canonicalize()
            .unwrap();
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("solum-capture-launch-fixture-{}", nonce()));
        std::fs::create_dir(&dir).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(dir.clone());
        // Normal managed startup still uses the exact old stdin EOF receipt,
        // and ambient descriptor hints cannot activate the optional channel.
        let normal_script = r#"
          import {readManagedLaunch,announceManagedReady} from './src/managedLaunch.ts';
          const managed=await readManagedLaunch();
          if(!managed||managed.captureWriter||process.env.SOLUM_MANAGED_WRITER_FD!==undefined)process.exit(8);
          announceManagedReady(managed.digest,47821);setTimeout(()=>process.exit(0),5000);
        "#;
        let mut normal = Command::new(&node);
        normal
            .current_dir(&root)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("SOLUM_MANAGED_WRITER_FD", "777")
            .args([
                "--import",
                "tsx",
                "--input-type=module",
                "-e",
                normal_script,
            ]);
        let (mut ordinary, _) = solum_managed_launch::start_owned_authenticated(
            &mut normal,
            47821,
            Duration::from_secs(4),
        )
        .unwrap();
        assert!(ordinary.take_capture_writer_channel().is_none());
        ordinary.terminate().unwrap();
        let generation = "synthetic-workspace-generation";
        let ws = hex(&Sha256::digest(
            serde_json::to_vec(&[dir.to_str().unwrap(), generation]).unwrap(),
        ))[..32]
            .to_owned();
        let script = r#"
          import {spawnSync} from 'node:child_process'; import {fstatSync} from 'node:fs'; import {createRequire} from 'node:module';
          import {OneDb} from '@solum/core'; import {readManagedLaunch,announceManagedReady} from './src/managedLaunch.ts';
          const fd=Number(process.env.SOLUM_MANAGED_WRITER_FD);
          const managed=await readManagedLaunch();
          if(!managed?.captureWriter||process.env.SOLUM_MANAGED_WRITER_FD!==undefined)process.exit(9);
          const own=fstatSync(fd,{bigint:true});
          // Optional test-only unsigned/fake-pin module, never product loading.
          const testAddon=process.env.SOLUM_TEST_CAPTURE_ATTESTATION;
          if(testAddon){const a=createRequire(import.meta.url)(testAddon);
            if(a.createAuthority(fd)!==null||a.current({})!==false||a.bindHelper({},123,456,0)!==false)process.exit(11);
          }
          const probe=spawnSync(process.execPath,['-e','try {const s=require("fs").fstatSync(Number(process.argv[1]),{bigint:true});process.exit(s.isSocket()&&s.dev.toString()===process.argv[2]&&s.ino.toString()===process.argv[3]?5:0)}catch{process.exit(0)}',String(fd),own.dev.toString(),own.ino.toString()],{stdio:'ignore',env:{PATH:'/usr/bin:/bin'}});
          if(probe.status!==0)process.exit(10);
          const db=new OneDb({workspaceDir:process.argv[1]});
          db.setSetting('workspace.generation',process.argv[2]);
          managed.captureWriter.attach(db,()=>true);
          announceManagedReady(managed.digest,47821);
          setTimeout(()=>{managed.captureWriter.close();db.close();process.exit(0)},5000);
        "#;
        let mut command = Command::new(node);
        command
            .current_dir(root)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .args([
                "--import",
                "tsx",
                "--input-type=module",
                "-e",
                script,
                dir.to_str().unwrap(),
                generation,
            ]);
        if let Some(test_addon) = std::env::var_os("SOLUM_TEST_CAPTURE_ATTESTATION") {
            let test_addon = PathBuf::from(test_addon);
            assert!(test_addon.is_absolute());
            command.env("SOLUM_TEST_CAPTURE_ATTESTATION", test_addon);
        }
        let cancel = AtomicBool::new(false);
        let (mut child, _) = start_owned_authenticated_with_writer_channel(
            command,
            47821,
            Duration::from_secs(4),
            &cancel,
        )
        .expect("actual Node inherited descriptor, readiness and descendant probe");
        let (stream, key, launch, live) = child.take_capture_writer_channel().unwrap().into_parts();
        let live_check = live.clone();
        let offered =
            WriterWire::hello(stream, key, &ws, &launch, move || live_check.is_live()).unwrap();
        let binding = offered.binding.clone();
        let mut helper_session =
            super::super::native_capture_transport::tests::synthetic_session_for_binding(binding);
        // Endpoint genuinely authenticated; production admission remains
        // unavailable absent actual signed helper and native direct consent.
        assert!(offered.admit(&mut helper_session).is_err());
        assert!(helper_session.unavailable().is_ok());
        child.terminate().unwrap();
        assert!(!live.is_live());
    }
    #[test]
    fn writer_rejects_typed_helper_receipt_for_different_offer_without_sending() {
        use solum_managed_launch::LaunchChallenge;
        let challenge = LaunchChallenge::new().unwrap();
        let (stream, mut peer) = UnixStream::pair().unwrap();
        let offered = Offered {
            wire: WriterWire {
                stream,
                key: challenge.capture_writer_key(),
                salt: "initial".into(),
                deadline: Instant::now() + FRESHNESS,
                current: || true,
            },
            binding: Binding::from_canonical(b"workspace", b"generation", b"policy"),
            canonical_policy: "policy".into(),
        };
        let mut mismatch =
            super::super::native_capture_transport::tests::synthetic_session_for_binding(
                Binding::from_canonical(b"workspace", b"generation", b"changed policy"),
            );
        peer.set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        assert!(offered.admit(&mut mismatch).is_err());
        assert!(mismatch.unavailable().is_ok());
        assert_eq!(peer.read(&mut [0u8; 1]).unwrap(), 0);
    }
    #[test]
    fn writer_admission_aborts_if_exact_helper_revoked_while_waiting() {
        use solum_managed_launch::LaunchChallenge;
        use std::sync::atomic::Ordering;
        let challenge = LaunchChallenge::new().unwrap();
        let (stream, mut peer) = UnixStream::pair().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_millis(50)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_millis(50)))
            .unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let binding = Binding::from_canonical(b"workspace", b"generation", b"policy");
        let offered = Offered {
            wire: WriterWire {
                stream,
                key: challenge.capture_writer_key(),
                salt: "initial".into(),
                deadline: Instant::now() + FRESHNESS,
                current: || true,
            },
            binding: binding.clone(),
            canonical_policy: "policy".into(),
        };
        let mut helper =
            super::super::native_capture_transport::tests::synthetic_session_for_binding(binding);
        let revoked = helper.synthetic_revocation();
        let peer_thread = std::thread::spawn(move || {
            let mut one = [0u8; 1];
            loop {
                peer.read_exact(&mut one).unwrap();
                if one[0] == b'\n' {
                    break;
                }
            }
            revoked.store(true, Ordering::Release);
            assert_eq!(peer.read(&mut one).unwrap(), 0);
        });
        let start = Instant::now();
        assert!(offered.admit(&mut helper).is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
        assert!(helper.claim_writer_receipt().is_err());
        peer_thread.join().unwrap();
    }
    #[test]
    fn writer_wire_known_vector_and_domain_separation() {
        let key: [u8; 32] = Sha256::digest(
            [
                b"solum-capture-writer-key-v1\0".as_slice(),
                b"00".repeat(32).as_slice(),
            ]
            .concat(),
        )
        .into();
        let request = HelloRequest {
            kind: "hello".into(),
            version: 1,
            seq: 1,
            host_nonce: "12".repeat(32),
        };
        let frame = encode(&key, "host", "initial", &request).unwrap();
        let outer: Envelope = serde_json::from_slice(&frame).unwrap();
        assert_eq!(
            outer.mac,
            "3b88ad23da9bea09ef101fd2c277a971a13159bcdfe7e6d09020ab362f08cac7"
        );
        assert!(decode::<HelloRequest>(&key, "host", "initial", &frame[..frame.len() - 1]).is_ok());
        assert!(
            decode::<HelloRequest>(&key, "daemon", "initial", &frame[..frame.len() - 1]).is_err()
        );
        assert!(decode::<HelloRequest>(&key, "host", "other", &frame[..frame.len() - 1]).is_err());
    }
}
