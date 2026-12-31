//! Managed daemon receipt framing and owned-child lifecycle primitives; no app integration.

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::Duration;

const MARKER: &[u8] = b"SOLUM_MANAGED_READY ";
const PROGRESS: &[u8] = b"SOLUM_MANAGED_PROGRESS ";
const HEX: &[u8; 16] = b"0123456789abcdef";
const MAX_LINE: usize = 4096;
const MAX_OUTPUT: usize = 64 * 1024;

fn hex32(bytes: &[u8; 32]) -> [u8; 64] {
    let mut out = [0; 64];
    for (i, byte) in bytes.iter().enumerate() {
        out[2 * i] = HEX[(byte >> 4) as usize];
        out[2 * i + 1] = HEX[(byte & 15) as usize];
    }
    out
}

/// A domain-separated per-launch HTTP credential (not the readiness digest).
/// Keep it inside the owning native process. Intentionally neither Debug nor Clone.
pub struct ManagedHttpToken([u8; 64]);
impl ManagedHttpToken {
    pub fn as_str(&self) -> &str {
        // All bytes are created by hex32.
        std::str::from_utf8(&self.0).expect("ASCII hex")
    }
}
impl Drop for ManagedHttpToken {
    fn drop(&mut self) {
        for byte in &mut self.0 {
            // SAFETY: each byte is uniquely borrowed; volatile writes prevent eliding the wipe.
            unsafe { std::ptr::write_volatile(byte, 0) }
        }
    }
}

/// Private writer-bridge root key, domain-separated from HTTP and receipt.
/// Never serialized, logged, moved to renderer, or stored on disk.
pub struct CaptureWriterKey([u8; 32]);
impl CaptureWriterKey {
    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}
impl Drop for CaptureWriterKey {
    fn drop(&mut self) {
        for byte in &mut self.0 {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

/// A fresh challenge for one owned child; do not log or reuse it.
/// Intentionally neither Clone nor Debug.
pub struct LaunchChallenge {
    frame: [u8; 65],
}

impl Drop for LaunchChallenge {
    fn drop(&mut self) {
        for byte in &mut self.frame {
            // SAFETY: unique borrow.
            unsafe { std::ptr::write_volatile(byte, 0) }
        }
    }
}

impl LaunchChallenge {
    /// Obtain all 32 bytes from the operating system RNG, or fail closed.
    pub fn new() -> Result<Self, getrandom::Error> {
        let mut random = [0; 32];
        getrandom::fill(&mut random)?;
        Ok(Self::from_bytes(random))
    }

    fn from_bytes(random: [u8; 32]) -> Self {
        let mut frame = [b'\n'; 65];
        frame[..64].copy_from_slice(&hex32(&random));
        Self { frame }
    }

    /// Write these exact bytes to the child's piped stdin, then close it.
    pub fn frame(&self) -> &[u8; 65] {
        &self.frame
    }

    /// Derive the HTTP credential before consuming the launch challenge. The
    /// daemon derives the same value from the pipe frame, never a public receipt.
    pub fn http_token(&self) -> ManagedHttpToken {
        let mut hash = Sha256::new();
        hash.update(b"solum-managed-http-v1\0");
        hash.update(&self.frame[..64]);
        ManagedHttpToken(hex32(&hash.finalize().into()))
    }

    /// For the separately inherited native-only writer stream; no HTTP use.
    /// The existing ordinary launcher does not create that stream yet.
    pub fn capture_writer_key(&self) -> CaptureWriterKey {
        let mut hash = Sha256::new();
        hash.update(b"solum-capture-writer-key-v1\0");
        hash.update(&self.frame[..64]);
        CaptureWriterKey(hash.finalize().into())
    }

    /// Consume the challenge and bind the expected receipt to the PID of the
    /// owned child and the port requested by the launcher.
    pub fn expect_receipt(self, pid: u32, port: u16) -> Result<ReceiptMatcher, ReceiptError> {
        if pid == 0 || port == 0 {
            return Err(ReceiptError::InvalidExpectation);
        }
        let digest = hex32(&Sha256::digest(&self.frame[..64]).into());
        Ok(ReceiptMatcher {
            digest,
            pid,
            port,
            line: [0; MAX_LINE],
            used: 0,
            seen: 0,
            state: Ok(ReceiptState::Pending),
            progress: None,
            news: false,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReceiptState {
    Pending,
    /// Only the receipt matches, not a guarantee of current process liveness.
    Matched,
}

/// Errors deliberately contain no challenge, logs or receipt content.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReceiptError {
    InvalidExpectation,
    OutputLimit,
    LineLimit,
    InvalidReceipt,
    IdentityMismatch,
    MissingReceipt,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    version: u32,
    digest: String,
    pid: u32,
    port: u16,
}

/// What a start is doing. Only these fixed names, so nothing that belongs to
/// the user can come through here.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum StartStep {
    /// Another service still holds the workspace.
    Lock,
    /// The prepared copy of a backup is checked.
    Restore,
    /// It takes the place of the workspace.
    Exchange,
    /// SQLite checks the database.
    Database,
    /// The database is damaged, and a sound backup is looked for.
    Recover,
    /// The database is opened, with what a new version changes in it.
    Open,
    Memory,
    Start,
}
impl StartStep {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lock => "lock",
            Self::Restore => "restore",
            Self::Exchange => "exchange",
            Self::Database => "database",
            Self::Recover => "recover",
            Self::Open => "open",
            Self::Memory => "memory",
            Self::Start => "start",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StartProgress {
    pub step: StartStep,
    pub done: Option<u64>,
    pub total: Option<u64>,
    pub percent: Option<u64>,
    pub bytes: Option<u64>,
    /// How long this step may say nothing, because it cannot say how far it is.
    pub quiet: Option<Duration>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProgressLine {
    version: u32,
    digest: String,
    step: StartStep,
    done: Option<u64>,
    total: Option<u64>,
    percent: Option<u64>,
    bytes: Option<u64>,
    quiet: Option<u64>,
}

/// Bounded streaming protocol matcher. Feed only the owned child's stdout.
/// Arbitrary ordinary log lines are ignored. A line claiming to be a receipt
/// but failing validation is terminal; never scan for a later replacement.
pub struct ReceiptMatcher {
    digest: [u8; 64],
    pid: u32,
    port: u16,
    line: [u8; MAX_LINE],
    used: usize,
    seen: usize,
    state: Result<ReceiptState, ReceiptError>,
    progress: Option<StartProgress>,
    news: bool,
}

impl ReceiptMatcher {
    /// Feed a chunk of stdout, including any partial lines. A complete receipt
    /// ends with LF. Stop matching after success or failure; the launcher must
    /// keep draining the pipe independently to avoid blocking its child.
    pub fn push(&mut self, chunk: &[u8]) -> Result<ReceiptState, ReceiptError> {
        if self.state != Ok(ReceiptState::Pending) {
            return self.state;
        }
        for &byte in chunk {
            self.seen += 1;
            if self.seen > MAX_OUTPUT {
                self.state = Err(ReceiptError::OutputLimit);
                break;
            }
            if byte == b'\n' {
                if let Some(json) = self.line[..self.used].strip_prefix(MARKER) {
                    self.state = self.validate(json);
                    break;
                }
                let line = &self.line[..self.used];
                let progress = line.strip_prefix(PROGRESS).and_then(|x| self.advance(x));
                if progress.is_some() && progress != self.progress {
                    // It says something new, so it is no flood of output. The
                    // same again is one, and no sign of life either.
                    self.progress = progress;
                    self.news = true;
                    self.seen -= self.used + 1;
                }
                self.used = 0;
            } else if self.used == MAX_LINE {
                self.state = Err(ReceiptError::LineLimit);
                break;
            } else {
                self.line[self.used] = byte;
                self.used += 1;
            }
        }
        self.state
    }

    /// Notify the matcher of EOF. An incomplete receipt never succeeds.
    pub fn end(&mut self) -> Result<ReceiptState, ReceiptError> {
        if self.state == Ok(ReceiptState::Pending) {
            self.state = Err(ReceiptError::MissingReceipt);
        }
        self.state
    }

    /// The newest progress that was not taken yet. It proves nothing about
    /// readiness; it only tells a slow start from a silent one.
    pub fn take_progress(&mut self) -> Option<StartProgress> {
        std::mem::take(&mut self.news)
            .then_some(self.progress)
            .flatten()
    }

    /// Anything that is not exactly a progress line of this launch counts as
    /// ordinary output.
    fn advance(&self, json: &[u8]) -> Option<StartProgress> {
        let line: ProgressLine = serde_json::from_slice(json).ok()?;
        let counted = line.done.unwrap_or(0) <= line.total.unwrap_or(0);
        if line.version != 1
            || line.digest.as_bytes() != self.digest
            || !counted
            || line.percent.unwrap_or(0) > 100
        {
            return None;
        }
        Some(StartProgress {
            step: line.step,
            done: line.done,
            total: line.total,
            percent: line.percent,
            bytes: line.bytes,
            quiet: line.quiet.map(Duration::from_secs),
        })
    }

    fn validate(&self, json: &[u8]) -> Result<ReceiptState, ReceiptError> {
        let receipt: Receipt =
            serde_json::from_slice(json).map_err(|_| ReceiptError::InvalidReceipt)?;
        if receipt.version != 1
            || receipt.digest.as_bytes() != self.digest
            || receipt.pid != self.pid
            || receipt.port != self.port
        {
            return Err(ReceiptError::IdentityMismatch);
        }
        Ok(ReceiptState::Matched)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Independent Node/Python SHA-256 fixture for ASCII "00" repeated 32 times.
    const DIGEST: &str = "60e05bd1b195af2f94112fa7197a5c88289058840ce7c6df9693756bc6250f55";
    fn matcher() -> ReceiptMatcher {
        LaunchChallenge::from_bytes([0; 32])
            .expect_receipt(123, 47821)
            .unwrap()
    }
    fn receipt(version: u32, digest: &str, pid: u32, port: u16) -> String {
        format!(
            "SOLUM_MANAGED_READY {{\"version\":{version},\"digest\":\"{digest}\",\"pid\":{pid},\"port\":{port}}}\n"
        )
    }

    #[test]
    fn capture_writer_key_is_separate_from_http_and_receipt() {
        let challenge = LaunchChallenge::from_bytes([0; 32]);
        let key = challenge.capture_writer_key();
        let expected = [
            0x62, 0xbf, 0x10, 0xe2, 0x37, 0x43, 0x9c, 0xa0, 0x39, 0xd8, 0x04, 0xd2, 0xdc, 0x03,
            0x86, 0xef, 0x3f, 0x9d, 0xc6, 0x36, 0x53, 0x37, 0x0d, 0x89, 0x03, 0xfe, 0xcb, 0x19,
            0xc7, 0x70, 0xfd, 0x17,
        ];
        assert_eq!(key.as_bytes(), &expected);
        assert_ne!(
            &hex32(key.as_bytes()),
            challenge.http_token().as_str().as_bytes()
        );
        assert_ne!(&hex32(key.as_bytes()), DIGEST.as_bytes());
    }
    #[test]
    fn http_token_is_domain_separated_and_matches_contract() {
        let challenge = LaunchChallenge::from_bytes([0; 32]);
        let token = challenge.http_token();
        assert_eq!(
            token.as_str(),
            "611ef42c25ae22ea850afc4b85f07fee94fea1448c5192adf2f1c4b47fd0ef32"
        );
        let digest = hex32(&Sha256::digest(&challenge.frame()[..64]).into());
        assert_ne!(token.as_str().as_bytes(), digest);
    }

    #[test]
    fn challenge_frame_is_lower_hex_lf_and_fresh() {
        let challenge = LaunchChallenge::from_bytes([0xab; 32]);
        assert_eq!(
            &challenge.frame()[..64],
            b"abababababababababababababababababababababababababababababababab"
        );
        assert_eq!(challenge.frame()[64], b'\n');
        let first = LaunchChallenge::new().unwrap();
        let second = LaunchChallenge::new().unwrap();
        assert_ne!(first.frame(), second.frame());
        assert!(first.frame()[..64].iter().all(|c| HEX.contains(c)));
    }

    #[test]
    fn exact_receipt_at_every_chunk_boundary() {
        let text = format!(
            "Starting up\nordinary log\n{}",
            receipt(1, DIGEST, 123, 47821)
        );
        for split in 0..text.len() {
            let mut m = matcher();
            assert_eq!(m.push(&text.as_bytes()[..split]), Ok(ReceiptState::Pending));
            assert_eq!(m.push(&text.as_bytes()[split..]), Ok(ReceiptState::Matched));
        }
        let mut m = matcher();
        for byte in &text.as_bytes()[..text.len() - 1] {
            assert_eq!(m.push(&[*byte]), Ok(ReceiptState::Pending));
        }
        assert_eq!(m.push(b"\n"), Ok(ReceiptState::Matched));
        assert_eq!(m.end(), Ok(ReceiptState::Matched));
    }

    #[test]
    fn all_expected_identity_fields_must_match() {
        for wrong in [
            receipt(2, DIGEST, 123, 47821),
            receipt(1, &"0".repeat(64), 123, 47821),
            receipt(1, DIGEST, 124, 47821),
            receipt(1, DIGEST, 123, 47822),
        ] {
            let mut m = matcher();
            assert_eq!(
                m.push(wrong.as_bytes()),
                Err(ReceiptError::IdentityMismatch)
            );
            assert_eq!(
                m.push(receipt(1, DIGEST, 123, 47821).as_bytes()),
                Err(ReceiptError::IdentityMismatch)
            );
        }
        // A matching PID and port cannot match an old challenge.
        let mut m = LaunchChallenge::from_bytes([1; 32])
            .expect_receipt(123, 47821)
            .unwrap();
        assert_eq!(
            m.push(receipt(1, DIGEST, 123, 47821).as_bytes()),
            Err(ReceiptError::IdentityMismatch)
        );
    }

    #[test]
    fn malformed_receipts_fail_closed() {
        for bad in [
            "not json".to_string(),
            format!("{{\"version\":1,\"digest\":\"{DIGEST}\",\"pid\":123}}"),
            format!("{{\"version\":1,\"version\":1,\"digest\":\"{DIGEST}\",\"pid\":123,\"port\":47821}}"),
            format!("{{\"version\":1,\"digest\":\"{DIGEST}\",\"pid\":123,\"port\":47821,\"unexpected\":true}}"),
        ] {
            let mut m = matcher();
            assert_eq!(m.push(format!("SOLUM_MANAGED_READY {bad}\n").as_bytes()), Err(ReceiptError::InvalidReceipt));
        }
        let mut m = matcher();
        assert_eq!(
            m.push(b"SOLUM_MANAGED_READY \xff\n"),
            Err(ReceiptError::InvalidReceipt)
        );
    }

    #[test]
    fn prefixed_log_and_missing_lf_are_not_receipts() {
        let valid = receipt(1, DIGEST, 123, 47821);
        let mut m = matcher();
        assert_eq!(
            m.push(format!("log says: {valid}").as_bytes()),
            Ok(ReceiptState::Pending)
        );
        assert_eq!(m.end(), Err(ReceiptError::MissingReceipt));
        let mut m = matcher();
        assert_eq!(
            m.push(&valid.as_bytes()[..valid.len() - 1]),
            Ok(ReceiptState::Pending)
        );
        assert_eq!(m.end(), Err(ReceiptError::MissingReceipt));
        assert_eq!(m.push(b"\n"), Err(ReceiptError::MissingReceipt));
    }

    #[test]
    fn exact_bounds_and_sticky_errors() {
        let mut m = matcher();
        assert_eq!(m.push(&[b'x'; MAX_LINE]), Ok(ReceiptState::Pending));
        assert_eq!(m.push(b"x"), Err(ReceiptError::LineLimit));
        assert_eq!(m.end(), Err(ReceiptError::LineLimit));
        let mut m = matcher();
        assert_eq!(m.push(&vec![b'\n'; MAX_OUTPUT]), Ok(ReceiptState::Pending));
        assert_eq!(m.push(b"\n"), Err(ReceiptError::OutputLimit));
        let mut m = matcher();
        let text = receipt(1, DIGEST, 123, 47821);
        assert_eq!(
            m.push(&vec![b'\n'; MAX_OUTPUT - text.len()]),
            Ok(ReceiptState::Pending)
        );
        assert_eq!(m.push(text.as_bytes()), Ok(ReceiptState::Matched));
        assert_eq!(m.push(&vec![b'x'; MAX_LINE + 1]), Ok(ReceiptState::Matched));
    }

    fn progress(rest: &str) -> String {
        format!("SOLUM_MANAGED_PROGRESS {{\"version\":1,\"digest\":\"{DIGEST}\",{rest}}}\n")
    }

    #[test]
    fn progress_is_told_once_and_is_no_receipt() {
        let mut m = matcher();
        let line = progress(
            "\"step\":\"restore\",\"done\":12000,\"total\":86000,\"percent\":14,\"bytes\":9,\"quiet\":60",
        );
        assert_eq!(m.push(line.as_bytes()), Ok(ReceiptState::Pending));
        assert_eq!(
            m.take_progress(),
            Some(StartProgress {
                step: StartStep::Restore,
                done: Some(12000),
                total: Some(86000),
                percent: Some(14),
                bytes: Some(9),
                quiet: Some(Duration::from_secs(60)),
            })
        );
        assert_eq!(m.take_progress(), None);
        // The same words again are no news.
        assert_eq!(m.push(line.as_bytes()), Ok(ReceiptState::Pending));
        assert_eq!(m.take_progress(), None);
        assert_eq!(
            m.push(progress("\"step\":\"open\"").as_bytes()),
            Ok(ReceiptState::Pending)
        );
        assert_eq!(m.take_progress().map(|p| p.step), Some(StartStep::Open));
        assert_eq!(
            m.push(receipt(1, DIGEST, 123, 47821).as_bytes()),
            Ok(ReceiptState::Matched)
        );
    }

    #[test]
    fn progress_of_another_launch_or_form_is_ordinary_output() {
        for bad in [
            progress("\"step\":\"open\"").replace(DIGEST, &"0".repeat(64)),
            progress("\"step\":\"open\"").replace("\"version\":1", "\"version\":2"),
            progress("\"step\":\"/Users/somebody\""),
            progress("\"step\":\"restore\",\"done\":2,\"total\":1"),
            progress("\"step\":\"restore\",\"percent\":101"),
            progress("\"step\":\"open\",\"message\":\"text\""),
            "SOLUM_MANAGED_PROGRESS \n".to_string(),
        ] {
            let mut m = matcher();
            assert_eq!(m.push(bad.as_bytes()), Ok(ReceiptState::Pending), "{bad}");
            assert_eq!(m.take_progress(), None, "{bad}");
        }
    }

    #[test]
    fn a_long_start_is_not_cut_off_by_the_output_limit_but_a_repeat_is() {
        let mut m = matcher();
        for done in 0..2000 {
            let line = progress(&format!(
                "\"step\":\"restore\",\"done\":{done},\"total\":2000"
            ));
            assert_eq!(m.push(line.as_bytes()), Ok(ReceiptState::Pending));
        }
        let mut m = matcher();
        let same = progress("\"step\":\"open\"").repeat(1000);
        assert_eq!(m.push(same.as_bytes()), Err(ReceiptError::OutputLimit));
    }

    #[test]
    fn invalid_expectation_rejected() {
        assert!(matches!(
            LaunchChallenge::from_bytes([0; 32]).expect_receipt(0, 47821),
            Err(ReceiptError::InvalidExpectation)
        ));
        assert!(matches!(
            LaunchChallenge::from_bytes([0; 32]).expect_receipt(123, 0),
            Err(ReceiptError::InvalidExpectation)
        ));
    }
}

mod earlier;
mod owned;
#[cfg(any(windows, test))]
mod windows_text;
pub use earlier::{earlier_service, waiting_restore, EarlierService, Ended, WaitingRestore};
pub use owned::{
    start_owned, start_owned_authenticated, start_owned_authenticated_cancellable, OwnedChild,
    ShutdownError, ShutdownOutcome, StartupError,
};
#[cfg(unix)]
pub use owned::{
    start_owned_authenticated_with_writer_channel, CaptureWriterLiveness, OwnedCaptureWriterChannel,
};
