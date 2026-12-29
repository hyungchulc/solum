//! Automatic launch, reuse, and clean shutdown of the bundled Solum daemon.
#![cfg(all(desktop, unix))]

use solum_managed_launch::{start_owned, OwnedChild, ShutdownOutcome};
use std::{
    collections::HashSet,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;

pub const DAEMON_PORT: u16 = 47821;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
const SHUTDOWN_GRACE: Duration = Duration::from_secs(3);
const HEALTH_TIMEOUT: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchStatus {
    Reused,
    Started,
    NotBundled,
}

#[derive(Default)]
struct HostState {
    child: Option<OwnedChild>,
    closed: bool,
}

#[derive(Default)]
pub struct ManagedDaemonHost {
    state: Mutex<HostState>,
}

impl ManagedDaemonHost {
    pub fn admit(&self, mut child: OwnedChild) -> bool {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.closed || guard.child.is_some() {
            drop(guard);
            let _ = child.shutdown_gracefully(SHUTDOWN_GRACE);
            return false;
        }
        guard.child = Some(child);
        true
    }

    pub fn has_owned_child(&self) -> bool {
        let guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.child.is_some()
    }

    pub fn is_closed(&self) -> bool {
        let guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.closed
    }

    pub fn shutdown(&self) -> Option<ShutdownOutcome> {
        let taken = {
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.closed = true;
            guard.child.take()
        };
        let mut child = taken?;
        match child.shutdown_gracefully(SHUTDOWN_GRACE) {
            Ok(outcome) => Some(outcome),
            Err(_) => {
                let _ = child.terminate();
                None
            }
        }
    }

    pub fn ensure_running(
        &self,
        resource_dir: Option<&Path>,
        workspace_dir: &str,
        port: u16,
    ) -> Result<LaunchStatus, String> {
        if self.is_closed() || self.has_owned_child() {
            return Ok(LaunchStatus::Reused);
        }
        if is_daemon_healthy(port) {
            return Ok(LaunchStatus::Reused);
        }
        let Some((node_path, entry_path)) = resolve_daemon_paths(resource_dir) else {
            return Ok(LaunchStatus::NotBundled);
        };

        let mut cmd = Command::new(&node_path);
        cmd.arg(&entry_path);
        cmd.env("SOLUM_HOST", "127.0.0.1");
        cmd.env("SOLUM_PORT", port.to_string());
        if std::env::var("SOLUM_WORKSPACE_DIR")
            .ok()
            .filter(|v| !v.is_empty())
            .is_none()
        {
            cmd.env("SOLUM_WORKSPACE_DIR", workspace_dir);
        }
        let current_path = std::env::var("PATH").ok();
        let home = std::env::var("HOME").ok();
        let login_path = login_shell_path();
        let merged = merge_path(current_path.as_deref(), login_path.as_deref());
        cmd.env(
            "PATH",
            enrich_path(merged.as_deref(), home.as_deref()),
        );

        let child = start_owned(&mut cmd, port, STARTUP_TIMEOUT)
            .map_err(|err| format!("Failed to start bundled daemon: {err:?}"))?;
        if self.admit(child) {
            Ok(LaunchStatus::Started)
        } else {
            Ok(LaunchStatus::Reused)
        }
    }
}

pub fn is_daemon_healthy(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, HEALTH_TIMEOUT) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(HEALTH_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HEALTH_TIMEOUT));
    if stream
        .write_all(b"GET /health HTTP/1.1
Host: 127.0.0.1
Connection: close

")
        .is_err()
    {
        return false;
    }
    let mut buf = [0u8; 64];
    match stream.read(&mut buf) {
        Ok(n) if n > 0 => {
            let head = String::from_utf8_lossy(&buf[..n]);
            head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
        }
        _ => false,
    }
}

pub fn resolve_daemon_paths(resource_dir: Option<&Path>) -> Option<(PathBuf, PathBuf)> {
    if let (Some(node), Some(entry)) = (
        nonempty_env_path("SOLUM_DAEMON_NODE"),
        nonempty_env_path("SOLUM_DAEMON_ENTRY"),
    ) {
        if node.is_file() && entry.is_file() {
            return Some((node, entry));
        }
    }

    let dir = resource_dir?;
    let candidates = [
        (
            dir.join("runtime/bin/node"),
            dir.join("daemon/daemon/dist/server.js"),
        ),
        (
            dir.join("resources/runtime/bin/node"),
            dir.join("resources/daemon/daemon/dist/server.js"),
        ),
    ];
    for (node, entry) in candidates {
        if node.is_file() && entry.is_file() {
            return Some((node, entry));
        }
    }
    None
}

fn nonempty_env_path(key: &str) -> Option<PathBuf> {
    std::env::var(key)
        .ok()
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// macOS GUI apps launched from Finder/Dock receive a minimal PATH without
/// Homebrew or user-local bin directories. Preserve existing entries and append
/// standard CLI locations so provider discovery works on first launch.
pub fn enrich_path(existing: Option<&str>, home: Option<&str>) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push = |entry: String| {
        if !entry.is_empty() && seen.insert(entry.clone()) {
            parts.push(entry);
        }
    };

    if let Some(current) = existing {
        for segment in current.split(':') {
            push(segment.to_string());
        }
    }
    for standard in [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ] {
        push(standard.to_string());
    }
    if let Some(home_dir) = home.filter(|h| !h.is_empty()) {
        push(format!("{home_dir}/.local/bin"));
        push(format!("{home_dir}/.grok/bin"));
        push(format!("{home_dir}/.cargo/bin"));
    }
    parts.join(":")
}

fn merge_path(existing: Option<&str>, extra: Option<&str>) -> Option<String> {
    match (existing.filter(|value| !value.is_empty()), extra.filter(|value| !value.is_empty())) {
        (Some(left), Some(right)) => Some(format!("{left}:{right}")),
        (Some(left), None) => Some(left.to_string()),
        (None, Some(right)) => Some(right.to_string()),
        (None, None) => None,
    }
}

/// A GUI launch does not read the user's shell startup files. The login shell does, and its PATH
/// is the one that finds commands installed only for that user. A shell that hangs or prints
/// anything but a single PATH line is ignored, and the known folders still count.
fn login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok()?;
    if !shell.starts_with('/') || shell.contains('\n') || !Path::new(&shell).is_file() {
        return None;
    }
    let mut child = Command::new(&shell)
        .args(["-lc", "printf %s \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return None;
                }
                let mut stdout = String::new();
                child.stdout.take()?.read_to_string(&mut stdout).ok()?;
                let path = stdout.trim();
                if path.is_empty() || path.len() > 16_384 || path.contains('\n') || path.contains('\0') {
                    return None;
                }
                return Some(path.to_string());
            }
            Ok(None) if started.elapsed() < Duration::from_secs(2) => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

pub fn start_for_app(app: &tauri::App) {
    let resource_dir = app.path().resource_dir().ok();
    let workspace_dir = crate::resolve_default_workspace_dir();
    let host = app.state::<ManagedDaemonHost>();
    match host.ensure_running(resource_dir.as_deref(), &workspace_dir, DAEMON_PORT) {
        Ok(LaunchStatus::Started | LaunchStatus::Reused | LaunchStatus::NotBundled) => {}
        Err(err) => {
            eprintln!("Solum managed daemon startup warning: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn enrich_path_adds_standard_and_home_bins_without_duplicates() {
        let enriched = enrich_path(Some("/usr/bin:/opt/homebrew/bin"), Some("/Users/test"));
        let items: Vec<&str> = enriched.split(':').collect();
        assert_eq!(items[0], "/usr/bin");
        assert_eq!(items[1], "/opt/homebrew/bin");
        assert!(items.contains(&"/usr/local/bin"));
        assert!(items.contains(&"/Users/test/.local/bin"));
        assert!(items.contains(&"/Users/test/.grok/bin"));
        assert!(items.contains(&"/Users/test/.cargo/bin"));
        let unique: HashSet<&str> = items.iter().copied().collect();
        assert_eq!(unique.len(), items.len());
    }

    #[test]
    fn is_daemon_healthy_detects_200_and_unused_port() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 256];
                let _ = stream.read(&mut req);
                let _ = stream.write_all(b"HTTP/1.1 200 OK
Content-Length: 2

ok");
            }
        });
        assert!(is_daemon_healthy(port));
        let _ = handle.join();
        assert!(!is_daemon_healthy(port));
    }

    #[test]
    fn host_shutdown_marks_closed_and_is_idempotent() {
        let host = ManagedDaemonHost::default();
        assert!(!host.is_closed());
        assert!(!host.has_owned_child());
        assert!(host.shutdown().is_none());
        assert!(host.is_closed());
        assert!(host.shutdown().is_none());
    }
}
