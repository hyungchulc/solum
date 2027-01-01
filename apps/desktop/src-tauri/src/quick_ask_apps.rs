//! Explicit local app selection, never an LLM action, path or shell input.
use serde::Serialize;
use std::{
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};
use tauri::{Manager, WebviewWindow};
const ROOTS: &[&str] = &[
    "/Applications",
    "/Applications/Utilities",
    "/System/Applications",
    "/System/Applications/Utilities",
];
const LIMIT: usize = 12;
#[derive(Clone, Debug, PartialEq, Eq)]
struct Candidate {
    path: PathBuf,
    name: String,
    dev: u64,
    ino: u64,
}
#[derive(Clone, Serialize)]
pub struct AppChoice {
    id: String,
    name: String,
}
struct Results {
    generation: u64,
    sequence: u64,
    items: Vec<Candidate>,
}
static RESULTS: Mutex<Results> = Mutex::new(Results {
    generation: 0,
    sequence: 0,
    items: Vec::new(),
});
pub fn clear() {
    if let Ok(mut state) = RESULTS.lock() {
        state.generation = 0;
        state.sequence = state.sequence.wrapping_add(1);
        state.items.clear();
    }
}
fn valid_query(query: &str) -> bool {
    (2..=80).contains(&query.chars().count()) && !query.chars().any(char::is_control)
}
fn candidate(root: &Path, path: &Path, verify: &impl Fn(&Path) -> bool) -> Option<Candidate> {
    let name = path.file_stem()?.to_str()?;
    if path.extension()?.to_str()? != "app"
        || name.is_empty()
        || name.chars().count() > 120
        || name.chars().any(char::is_control)
    {
        return None;
    }
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    if canonical.parent() != Some(root) {
        return None;
    }
    // The Info.plist and Contents directory must be regular bundle-owned items.
    let contents = canonical.join("Contents");
    let info = contents.join("Info.plist");
    if fs::symlink_metadata(&contents)
        .ok()?
        .file_type()
        .is_symlink()
    {
        return None;
    }
    let metadata_info = fs::symlink_metadata(&info).ok()?;
    if !metadata_info.is_file()
        || metadata_info.len() == 0
        || metadata_info.len() > 1024 * 1024
        || info.canonicalize().ok()?.parent() != Some(contents.as_path())
        || !verify(&info)
    {
        return None;
    }
    Some(Candidate {
        path: canonical,
        name: name.to_string(),
        dev: metadata.dev(),
        ino: metadata.ino(),
    })
}
fn scan(roots: &[&Path], query: &str, verify: &impl Fn(&Path) -> bool) -> Vec<Candidate> {
    let query = query.trim().to_lowercase();
    if !valid_query(&query) {
        return Vec::new();
    }
    let mut out = Vec::new();
    for root in roots {
        let Ok(root) = root.canonicalize() else {
            continue;
        };
        let Ok(entries) = fs::read_dir(&root) else {
            continue;
        };
        let mut matches = entries
            .take(512)
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_stem()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.to_lowercase().contains(&query))
            })
            .collect::<Vec<_>>();
        matches.sort();
        for path in matches.into_iter().take(LIMIT) {
            if let Some(item) = candidate(&root, &path, verify) {
                if !out
                    .iter()
                    .any(|existing: &Candidate| existing.path == item.path)
                {
                    out.push(item);
                }
            }
        }
    }
    out.sort_by(|a, b| {
        (
            !a.name.to_lowercase().starts_with(&query),
            a.name.to_lowercase(),
            &a.path,
        )
            .cmp(&(
                !b.name.to_lowercase().starts_with(&query),
                b.name.to_lowercase(),
                &b.path,
            ))
    });
    out.truncate(LIMIT);
    out
}
/// Inspect only the matched bundle's bounded package metadata, no account,
/// recent files, application execution or LaunchServices enumeration.
fn application_plist(path: &Path) -> bool {
    Command::new("/usr/bin/plutil")
        .args([
            "-extract",
            "CFBundlePackageType",
            "raw",
            "-expect",
            "string",
            "-o",
            "-",
            "--",
        ])
        .arg(path)
        .output()
        .is_ok_and(|result| {
            result.status.success()
                && result.stdout.strip_suffix(b"\n").unwrap_or(&result.stdout) == b"APPL"
        })
}
fn admitted(window: &WebviewWindow) -> Result<u64, String> {
    if !crate::managed_daemon::trusted_window(window) {
        return Err("Quick Ask unavailable".into());
    }
    crate::native_timeline::quick_ask_generation(window)
        .ok_or_else(|| "Quick Ask unavailable".into())
}
#[tauri::command]
pub async fn quick_ask_apps(
    window: WebviewWindow,
    query: String,
    generation: u64,
) -> Result<Vec<AppChoice>, String> {
    if admitted(&window)? != generation {
        return Err("Quick Ask unavailable".into());
    }
    if query.len() > 320 {
        return Err("Invalid app search".into());
    }
    let sequence = {
        let mut state = RESULTS.lock().map_err(|_| "Quick Ask unavailable")?;
        state.sequence = state.sequence.wrapping_add(1);
        state.generation = generation;
        state.items.clear();
        state.sequence
    };
    let items = tauri::async_runtime::spawn_blocking(move || {
        scan(
            &ROOTS.iter().map(Path::new).collect::<Vec<_>>(),
            &query,
            &application_plist,
        )
    })
    .await
    .map_err(|_| "App search unavailable")?;
    if admitted(&window)? != generation {
        return Err("Quick Ask unavailable".into());
    }
    let mut state = RESULTS.lock().map_err(|_| "Quick Ask unavailable")?;
    if state.generation != generation || state.sequence != sequence {
        return Ok(Vec::new());
    }
    let choices = items
        .iter()
        .enumerate()
        .map(|(index, item)| AppChoice {
            id: format!("{generation}:{sequence}:{index}"),
            name: item.name.clone(),
        })
        .collect();
    state.items = items;
    Ok(choices)
}
fn take_choice(state: &mut Results, generation: u64, id: &str) -> Option<Candidate> {
    if id.len() > 80 || state.generation != generation {
        return None;
    }
    let prefix = format!("{generation}:{}:", state.sequence);
    let index = id.strip_prefix(&prefix)?.parse::<usize>().ok()?;
    let item = state.items.get(index)?.clone();
    // One explicit selection, including when the OS later rejects the launch.
    state.items.clear();
    state.sequence = state.sequence.wrapping_add(1);
    Some(item)
}
#[tauri::command]
pub async fn launch_quick_ask_app(window: WebviewWindow, id: String) -> Result<(), String> {
    let generation = admitted(&window)?;
    let item = {
        let mut state = RESULTS.lock().map_err(|_| "Quick Ask unavailable")?;
        take_choice(&mut state, generation, &id).ok_or("App selection expired")?
    };
    // Read the bounded metadata on a worker, not the UI thread.
    let item = tauri::async_runtime::spawn_blocking(move || {
        let root = item.path.parent().ok_or("App selection expired")?;
        if candidate(root, &item.path, &application_plist).as_ref() != Some(&item) {
            return Err("App selection expired");
        }
        Ok(item)
    })
    .await
    .map_err(|_| "App launch unavailable")??;
    // Final visible generation and directory identity immediately before
    // creating the fixed native open process, with no intervening await.
    let (tx, rx) = std::sync::mpsc::channel();
    let app = window.app_handle().clone();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            if admitted(&window)? != generation {
                return Err("Quick Ask unavailable".to_string());
            }
            let meta = fs::symlink_metadata(&item.path).map_err(|_| "App selection expired")?;
            if !meta.is_dir() || meta.dev() != item.dev || meta.ino() != item.ino {
                return Err("App selection expired".to_string());
            }
            Command::new("/usr/bin/open")
                .arg("-a")
                .arg(item.path)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|_| "App launch unavailable".to_string())
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "App launch unavailable")?;
    let mut child = rx.recv().map_err(|_| "App launch unavailable")??;
    let status = tauri::async_runtime::spawn_blocking(move || {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status),
                Err(e) => return Err(e),
                Ok(None) => {}
            }
            if std::time::Instant::now() >= until {
                let _ = child.kill();
                let _ = child.wait();
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "app launch status unknown",
                ));
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    })
    .await
    .map_err(|_| "App launch unavailable")?;
    if status.is_ok_and(|value| value.success()) {
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            crate::native_timeline::close_after_app_launch(&target, generation)
        });
        Ok(())
    } else {
        Err("App launch unavailable".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_exact_selection_refuses_stale_generation_and_duplicate() {
        let item = Candidate {
            path: "/fixture/Finder.app".into(),
            name: "Finder".into(),
            dev: 1,
            ino: 2,
        };
        let mut state = Results {
            generation: 4,
            sequence: 9,
            items: vec![item.clone()],
        };
        assert!(take_choice(&mut state, 3, "4:9:0").is_none());
        assert!(take_choice(&mut state, 4, "/Applications/Finder.app").is_none());
        assert_eq!(take_choice(&mut state, 4, "4:9:0"), Some(item));
        assert!(take_choice(&mut state, 4, "4:9:0").is_none());
    }
    #[test]
    fn synthetic_bundle_requires_direct_real_child_and_matching_explicit_query() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!(
            "solum-quick-app-fixture-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let bundle = root.join("Fixture.app/Contents");
        fs::create_dir_all(&bundle).unwrap();
        fs::write(bundle.join("Info.plist"), "synthetic").unwrap();
        symlink(root.join("Fixture.app"), root.join("FixtureAlias.app")).unwrap();
        let verify = |_: &Path| true;
        assert!(scan(&[&root], "", &verify).is_empty());
        assert_eq!(
            scan(&[&root], "fixture", &verify)
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            vec!["Fixture"]
        );
        assert!(scan(&[&root], "fixture", &|_| false).is_empty());
        assert!(scan(&[&root], "other", &verify).is_empty());
        // Actual macOS property-list utility, but only our invented owned file.
        assert!(!application_plist(&bundle.join("Info.plist")));
        fs::write(bundle.join("Info.plist"),r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundlePackageType</key><string>APPL</string></dict></plist>"#).unwrap();
        assert!(application_plist(&bundle.join("Info.plist")));
        fs::remove_dir_all(&root).unwrap();
    }
}
