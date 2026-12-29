//! Native-only lifetime boundary for an already-vetted direct daemon child.
//! This state is inert until a future authenticated launcher hands it a child.
use solum_managed_launch::{OwnedChild, ShutdownError, ShutdownOutcome};
use std::{sync::Mutex, time::Duration};

const EXIT_GRACE: Duration = Duration::from_secs(3);

#[derive(Default)]
struct Slot {
    closed: bool,
    child: Option<OwnedChild>,
}

#[derive(Default)]
pub(crate) struct ManagedDaemonHost(Mutex<Slot>);

// Reserved for the future trusted native launcher, not a webview command.
#[allow(dead_code)]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum AdmitError {
    Closed,
    Occupied,
}

impl ManagedDaemonHost {
    /// Retain only a direct child created by the already-vetted native launcher.
    /// A startup receipt alone is not HTTP authentication; the caller must
    /// establish the command/resource/endpoint trust before handing it here.
    /// A refused incoming child drops its own handle, not the retained child.
    #[allow(dead_code)]
    pub(crate) fn admit(&self, child: OwnedChild) -> Result<(), AdmitError> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if slot.closed {
            return Err(AdmitError::Closed);
        }
        if slot.child.is_some() {
            return Err(AdmitError::Occupied);
        }
        slot.child = Some(child);
        Ok(())
    }

    /// Capability of the child this host already admitted. Absent while the host is inert.
    pub(crate) fn http_token(&self) -> Option<[u8; 64]> {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        slot.child.as_ref().map(|child| *child.http_token())
    }

    /// Final app exit, not a cancellable window-close or exit request. Admission
    /// stays closed even if graceful shutdown fails. Taking ownership before
    /// waiting keeps the lock free and makes repeated calls harmless.
    pub(crate) fn close(&self) -> Option<Result<ShutdownOutcome, ShutdownError>> {
        let child = {
            let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
            slot.closed = true;
            slot.child.take()
        };
        child.map(|mut child| child.shutdown_gracefully(EXIT_GRACE))
        // OwnedChild drops here, including on error, and attempts force cleanup.
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use solum_managed_launch::start_owned;
    use std::{
        io::{Read, Write},
        process::Command,
        thread,
    };

    const PORT: u16 = 43217;

    #[test]
    #[ignore = "spawned only by the host lifecycle tests"]
    fn fake_child() {
        let mut frame = String::new();
        std::io::stdin().read_to_string(&mut frame).unwrap();
        let digest: String = Sha256::digest(frame.trim_end_matches('\n').as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        println!("\nSOLUM_MANAGED_READY {{\"version\":1,\"digest\":\"{digest}\",\"pid\":{},\"port\":{PORT}}}",std::process::id());
        std::io::stdout().flush().unwrap();
        // No listener, external process, workspace or user data.
        thread::sleep(Duration::from_secs(15));
    }

    fn child() -> OwnedChild {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.env_clear().args([
            "--exact",
            "managed_daemon::tests::fake_child",
            "--ignored",
            "--nocapture",
        ]);
        start_owned(&mut command, PORT, Duration::from_secs(4)).unwrap()
    }

    #[test]
    fn inert_host_closes_without_launching_or_admitting_later() {
        let host = ManagedDaemonHost::default();
        assert!(host.close().is_none());
        assert_eq!(host.admit(child()), Err(AdmitError::Closed));
        assert!(host.close().is_none());
    }

    #[test]
    fn keeps_one_owned_child_and_closes_only_that_slot_once() {
        let host = ManagedDaemonHost::default();
        let original = child();
        let pid = original.id();
        assert_eq!(host.admit(original), Ok(()));
        assert_eq!(host.admit(child()), Err(AdmitError::Occupied));
        {
            let mut slot = host.0.lock().unwrap();
            let kept = slot.child.as_mut().unwrap();
            assert_eq!(kept.id(), pid);
            assert!(kept.try_wait().unwrap().is_none());
        }
        assert!(matches!(
            host.close(),
            Some(Ok(ShutdownOutcome::AfterTerm(_)))
        ));
        assert!(host.close().is_none());
        assert_eq!(host.admit(child()), Err(AdmitError::Closed));
    }

    #[test]
    fn final_exit_and_admission_cannot_leave_a_child_in_the_slot() {
        use std::sync::Barrier;
        let host = ManagedDaemonHost::default();
        let candidate = child();
        let gate = Barrier::new(2);
        let (admission, closed) = thread::scope(|scope| {
            let attempt = scope.spawn(|| {
                gate.wait();
                host.admit(candidate)
            });
            gate.wait();
            let closed = host.close();
            (attempt.join().unwrap(), closed)
        });
        match admission {
            Ok(()) => assert!(matches!(closed, Some(Ok(ShutdownOutcome::AfterTerm(_))))),
            Err(AdmitError::Closed) => assert!(closed.is_none()),
            Err(AdmitError::Occupied) => panic!("there was no earlier child"),
        }
        assert!(host.close().is_none());
        assert!(host.0.lock().unwrap().closed);
    }
}
