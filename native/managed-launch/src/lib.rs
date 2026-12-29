//! Managed daemon receipt framing and Unix owned-child lifecycle primitives; no app integration.

use serde::Deserialize;
use sha2::{Digest, Sha256};

const MARKER: &[u8] = b"SOLUM_MANAGED_READY ";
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

const HTTP_DOMAIN: &[u8] = b"solum-managed-http-v1\0";
const PROOF_DOMAIN: &[u8] = b"solum-managed-proof-v1\0";

/// Derived HTTP capability for one managed launch. The receipt digest is not this value.
pub fn http_token(challenge_hex: &[u8]) -> [u8; 64] {
    let mut hasher = Sha256::new();
    hasher.update(HTTP_DOMAIN);
    hasher.update(challenge_hex);
    hex32(&hasher.finalize().into())
}

/// Proof the daemon returns for one nonce, keyed by the derived HTTP token.
pub fn http_proof(token: &[u8; 64], nonce_hex: &[u8]) -> [u8; 64] {
    hex32(&hmac_sha256(token, &[PROOF_DOMAIN, nonce_hex].concat()).into())
}

pub fn fresh_nonce() -> Result<[u8; 64], getrandom::Error> {
    let mut random = [0; 32];
    getrandom::fill(&mut random)?;
    Ok(hex32(&random))
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut block = [0u8; 64];
    if key.len() > block.len() {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner_key = [0x36u8; 64];
    let mut outer_key = [0x5cu8; 64];
    for i in 0..64 {
        inner_key[i] ^= block[i];
        outer_key[i] ^= block[i];
    }
    let mut inner = Sha256::new();
    inner.update(inner_key);
    inner.update(message);
    let mut outer = Sha256::new();
    outer.update(outer_key);
    outer.update(inner.finalize());
    outer.finalize().into()
}

/// A fresh challenge for one owned child; do not log or reuse it.
/// Intentionally neither Clone nor Debug.
pub struct LaunchChallenge {
    frame: [u8; 65],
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
    fn http_token_and_proof_match_the_daemon() {
        let challenge = b"abababababababababababababababababababababababababababababababab";
        let token = http_token(challenge);
        assert_eq!(
            &token,
            b"f58ea77495cd0ef61d9bda5752f8943433d4eeeb0ea06192acc389b5d920312e"
        );
        let nonce = b"cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
        assert_eq!(
            &http_proof(&token, nonce),
            b"c3ebd81cee203973d9e427de8625d0e6b330acc8907d8079084e9f7bb31fb7d2"
        );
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

#[cfg(unix)]
mod owned;
#[cfg(unix)]
pub use owned::{start_owned, OwnedChild, ShutdownError, ShutdownOutcome, StartupError};
