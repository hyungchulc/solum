//! Read-only capture host identity preflight. No TCC/permission, capture,
//! process spawn or grant. Even a verified identity is NOT armed.
use serde::Serialize;
use std::{
    ffi::{c_char, c_void, CString},
    fs,
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    ptr,
};

// Production and explicitly local-development build profiles are mutually
// exclusive compile-time pins. Runtime environment is never authority.
const PINNED_TEAM: Option<&str> = option_env!("SOLUM_CAPTURE_SIGNING_TEAM_ID");
const LOCAL_TEAM: Option<&str> = option_env!("SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID");
const HOST_ID: &str = "dev.solum.app";
const RUNTIME_ID: &str = "dev.solum.app.capture-runtime";
const HELPER_ID: &str = "dev.solum.app.capture-helper";
const HELPER_NAME: &str = "solum-native-capture";
const ATTESTATION_ID: &str = "dev.solum.app.capture-attestation";
const ATTESTATION_NAME: &str = "solum-capture-attestation.node";

#[derive(Debug, Copy, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum CaptureHostIdentity {
    NoManagedChild,
    VerificationInProgress,
    UnsupportedCaller,
    NoReleasePin,
    SigningProfileInvalid,
    PackagePathInvalid,
    HelperNotStaged,
    AttestationNotStaged,
    SignatureRejected,
    ChildIdentityRejected,
    IdentityVerifiedNotArmed,
    LocalDevelopmentIdentityVerifiedNotArmed,
}

fn valid_team(team: &str) -> bool {
    team.len() == 10
        && team
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
enum Profile {
    DeveloperId,
    LocalDevelopment,
}
fn profile<'a>(
    release: Option<&'a str>,
    local: Option<&'a str>,
) -> Result<(Profile, &'a str), CaptureHostIdentity> {
    use CaptureHostIdentity as State;
    match (release, local) {
        (Some(team), None) if valid_team(team) => Ok((Profile::DeveloperId, team)),
        (None, Some(team)) if valid_team(team) => Ok((Profile::LocalDevelopment, team)),
        (None, None) => Err(State::NoReleasePin),
        _ => Err(State::SigningProfileInvalid),
    }
}
/// Only an explicit valid build-time capture profile selects the optional
/// private launcher channel. Ordinary builds keep their existing startup.
pub(super) fn capture_profile_configured() -> bool {
    profile(PINNED_TEAM, LOCAL_TEAM).is_ok()
}

fn requirement(id: &str, team: &str, profile: Profile) -> Option<String> {
    if !valid_team(team) || !matches!(id, HOST_ID | RUNTIME_ID | HELPER_ID | ATTESTATION_ID) {
        return None;
    }
    // Apple TN3127 and WWDR CPS §4.11.23. Require the actual issuer
    // extension and leaf class, not an ambiguous identity display name.
    // Local requires unified Apple Development (both iOS and macOS OIDs);
    // no ad-hoc, legacy-only Mac Development, distribution or fallback.
    let class = match profile {
        Profile::DeveloperId => "certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
        Profile::LocalDevelopment => "certificate 1[field.1.2.840.113635.100.6.2.1] exists and certificate leaf[field.1.2.840.113635.100.6.1.2] exists and certificate leaf[field.1.2.840.113635.100.6.1.12] exists and !(certificate leaf[field.1.2.840.113635.100.6.1.13] exists)",
    };
    Some(format!("anchor apple generic and identifier \"{id}\" and certificate leaf[subject.OU] = \"{team}\" and {class}"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileIdentity {
    dev: u64,
    ino: u64,
    len: u64,
    mtime: i64,
    mtime_ns: i64,
    ctime: i64,
    ctime_ns: i64,
}
fn canonical_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .ok()
        .is_some_and(|m| m.is_dir() && !m.file_type().is_symlink())
        && path.canonicalize().ok().as_deref() == Some(path)
}
fn file_identity(path: &Path) -> Option<FileIdentity> {
    let m = fs::symlink_metadata(path).ok()?;
    if !m.is_file()
        || m.file_type().is_symlink()
        || m.permissions().mode() & 0o111 == 0
        || path.canonicalize().ok().as_deref() != Some(path)
    {
        return None;
    }
    Some(FileIdentity {
        dev: m.dev(),
        ino: m.ino(),
        len: m.len(),
        mtime: m.mtime(),
        mtime_ns: m.mtime_nsec(),
        ctime: m.ctime(),
        ctime_ns: m.ctime_nsec(),
    })
}
struct Candidate {
    app: PathBuf,
    executable: PathBuf,
    node: PathBuf,
    helper: PathBuf,
    attestation: PathBuf,
    executable_id: FileIdentity,
    node_id: FileIdentity,
    helper_id: FileIdentity,
    attestation_id: FileIdentity,
}
impl Candidate {
    fn unchanged(&self) -> bool {
        file_identity(&self.executable).as_ref() == Some(&self.executable_id)
            && file_identity(&self.node).as_ref() == Some(&self.node_id)
            && file_identity(&self.helper).as_ref() == Some(&self.helper_id)
            && file_identity(&self.attestation).as_ref() == Some(&self.attestation_id)
    }
}
fn candidate(resources: &Path, executable: &Path) -> Result<Candidate, CaptureHostIdentity> {
    use CaptureHostIdentity as State;
    let contents = resources.parent().ok_or(State::PackagePathInvalid)?;
    let app = contents.parent().ok_or(State::PackagePathInvalid)?;
    if resources.file_name().and_then(|v| v.to_str()) != Some("Resources")
        || contents.file_name().and_then(|v| v.to_str()) != Some("Contents")
        || app.extension().and_then(|v| v.to_str()) != Some("app")
        || ![app, contents, resources].iter().all(|p| canonical_dir(p))
        || executable.parent() != Some(contents.join("MacOS").as_path())
        || !canonical_dir(&contents.join("MacOS"))
    {
        return Err(State::PackagePathInvalid);
    }
    let executable_id = file_identity(executable).ok_or(State::PackagePathInvalid)?;
    let node = resources.join("runtime/bin/node");
    if !canonical_dir(&resources.join("runtime")) || !canonical_dir(&resources.join("runtime/bin"))
    {
        return Err(State::PackagePathInvalid);
    }
    let node_id = file_identity(&node).ok_or(State::PackagePathInvalid)?;
    // Proper nested-code location, not an arbitrary executable under the
    // workspace / PATH or a resource directory supplied by the renderer.
    let helpers = contents.join("Helpers");
    if !canonical_dir(&helpers) {
        return Err(State::HelperNotStaged);
    }
    let helper = helpers.join(HELPER_NAME);
    let helper_id = file_identity(&helper).ok_or(State::HelperNotStaged)?;
    let frameworks = contents.join("Frameworks");
    if !canonical_dir(&frameworks) {
        return Err(State::AttestationNotStaged);
    }
    let attestation = frameworks.join(ATTESTATION_NAME);
    let attestation_id = file_identity(&attestation).ok_or(State::AttestationNotStaged)?;
    Ok(Candidate {
        app: app.to_owned(),
        executable: executable.to_owned(),
        node,
        helper,
        attestation,
        executable_id,
        node_id,
        helper_id,
        attestation_id,
    })
}

type CFRef = *const c_void;
const NO_NETWORK: u32 = 1 << 29; // CSCommon.h, no certificate trust network access.
const STATIC_FLAGS: u32 = (1 << 0) | (1 << 3) | (1 << 4) | (1 << 7) | (1 << 12) | NO_NETWORK;
// SecStaticCode.h: all architectures, nested code, strict, restrict symlinks,
// single threaded. Do not disable resource/executable checks.

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(value: CFRef);
    fn CFStringCreateWithBytes(
        allocator: CFRef,
        bytes: *const u8,
        len: isize,
        encoding: u32,
        external: u8,
    ) -> CFRef;
    fn CFURLCreateFromFileSystemRepresentation(
        allocator: CFRef,
        bytes: *const u8,
        len: isize,
        is_directory: u8,
    ) -> CFRef;
    fn CFNumberCreate(allocator: CFRef, kind: isize, value: *const c_void) -> CFRef;
    fn CFDictionaryCreate(
        allocator: CFRef,
        keys: *const CFRef,
        values: *const CFRef,
        count: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFRef;
    static kCFTypeDictionaryKeyCallBacks: u8;
    static kCFTypeDictionaryValueCallBacks: u8;
}
#[link(name = "Security", kind = "framework")]
extern "C" {
    fn SecRequirementCreateWithString(text: CFRef, flags: u32, out: *mut CFRef) -> i32;
    fn SecCodeCopySelf(flags: u32, out: *mut CFRef) -> i32;
    fn SecStaticCodeCreateWithPath(path: CFRef, flags: u32, out: *mut CFRef) -> i32;
    fn SecCodeCheckValidity(code: CFRef, flags: u32, requirement: CFRef) -> i32;
    fn SecStaticCodeCheckValidity(code: CFRef, flags: u32, requirement: CFRef) -> i32;
    fn SecCodeCopyGuestWithAttributes(
        host: CFRef,
        attributes: CFRef,
        flags: u32,
        out: *mut CFRef,
    ) -> i32;
    static kSecGuestAttributePid: CFRef;
}
// Fixed same-package pre-load verifier uses public Security.framework APIs:
// validated static CodeDirectory + exact entitlements, live validity/not
// debugged, and actual dynamic code's canonical path. Does not load the addon.
extern "C" {
    fn solum_capture_static_profile(code: CFRef, node: bool) -> bool;
    fn solum_capture_live_profile(
        code: CFRef,
        expected: *const c_char,
        alternate: *const c_char,
        node: bool,
    ) -> bool;
}

fn live_profile(code: CFRef, expected: &Path, alternate: Option<&Path>, node: bool) -> bool {
    let Ok(expected) = CString::new(expected.as_os_str().as_bytes()) else {
        return false;
    };
    let alternate = match alternate {
        Some(path) => match CString::new(path.as_os_str().as_bytes()) {
            Ok(path) => Some(path),
            Err(_) => return false,
        },
        None => None,
    };
    unsafe {
        solum_capture_live_profile(
            code,
            expected.as_ptr(),
            alternate.as_ref().map_or(ptr::null(), |path| path.as_ptr()),
            node,
        )
    }
}

struct Cf(CFRef);
impl Cf {
    fn new(value: CFRef) -> Option<Self> {
        (!value.is_null()).then_some(Self(value))
    }
}
impl Drop for Cf {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}
fn create_requirement(id: &str, team: &str, profile: Profile) -> Option<Cf> {
    let text = requirement(id, team, profile)?;
    unsafe {
        let value = Cf::new(CFStringCreateWithBytes(
            ptr::null(),
            text.as_ptr(),
            text.len().try_into().ok()?,
            0x08000100,
            0,
        ))?;
        let mut out = ptr::null();
        if SecRequirementCreateWithString(value.0, 0, &mut out) != 0 {
            return None;
        }
        Cf::new(out)
    }
}
fn static_verify(path: &Path, directory: bool, id: &str, team: &str, profile: Profile) -> bool {
    let Some(req) = create_requirement(id, team, profile) else {
        return false;
    };
    let bytes = path.as_os_str().as_bytes();
    let Ok(len) = isize::try_from(bytes.len()) else {
        return false;
    };
    unsafe {
        let Some(url) = Cf::new(CFURLCreateFromFileSystemRepresentation(
            ptr::null(),
            bytes.as_ptr(),
            len,
            u8::from(directory),
        )) else {
            return false;
        };
        let mut code = ptr::null();
        if SecStaticCodeCreateWithPath(url.0, 0, &mut code) != 0 {
            return false;
        }
        let Some(code) = Cf::new(code) else {
            return false;
        };
        SecStaticCodeCheckValidity(code.0, STATIC_FLAGS, req.0) == 0
            && solum_capture_static_profile(code.0, id == RUNTIME_ID)
    }
}
fn verify_current(package: &Candidate, team: &str, profile: Profile) -> bool {
    let Some(req) = create_requirement(HOST_ID, team, profile) else {
        return false;
    };
    unsafe {
        let mut code = ptr::null();
        if SecCodeCopySelf(0, &mut code) != 0 {
            return false;
        }
        let Some(code) = Cf::new(code) else {
            return false;
        };
        SecCodeCheckValidity(code.0, NO_NETWORK, req.0) == 0
            && live_profile(code.0, &package.app, Some(&package.executable), false)
    }
}
fn verify_guest(pid: u32, expected: &Path, id: &str, team: &str, profile: Profile) -> bool {
    let Ok(pid) = i32::try_from(pid) else {
        return false;
    };
    if pid <= 0 {
        return false;
    }
    let Some(req) = create_requirement(id, team, profile) else {
        return false;
    };
    unsafe {
        let Some(value) = Cf::new(CFNumberCreate(ptr::null(), 3, (&pid as *const i32).cast()))
        else {
            return false;
        };
        // kCFNumberSInt32Type=3. Only this owned PID is supplied, with
        // host-side receipt/generation/liveness checks before and after.
        let keys = [kSecGuestAttributePid];
        let values = [value.0];
        let Some(attrs) = Cf::new(CFDictionaryCreate(
            ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            ptr::addr_of!(kCFTypeDictionaryKeyCallBacks).cast(),
            ptr::addr_of!(kCFTypeDictionaryValueCallBacks).cast(),
        )) else {
            return false;
        };
        let mut code = ptr::null();
        if SecCodeCopyGuestWithAttributes(ptr::null(), attrs.0, 0, &mut code) != 0 {
            return false;
        }
        let Some(code) = Cf::new(code) else {
            return false;
        };
        SecCodeCheckValidity(code.0, NO_NETWORK, req.0) == 0
            && live_profile(code.0, expected, None, id == RUNTIME_ID)
    }
}

/// Native-only, non-serializable identity binding. Not a user grant. The
/// transport requires it together with a fresh native consent and writer bridge.
pub(super) struct VerifiedCapturePackage {
    package: Candidate,
    profile: Profile,
    team: &'static str,
    daemon_pid: u32,
}
impl VerifiedCapturePackage {
    pub(super) fn helper(&self) -> &Path {
        &self.package.helper
    }
    pub(super) fn unchanged(&self) -> bool {
        self.package.unchanged()
            && verify_current(&self.package, self.team, self.profile)
            && static_verify(&self.package.app, true, HOST_ID, self.team, self.profile)
            && static_verify(
                &self.package.helper,
                false,
                HELPER_ID,
                self.team,
                self.profile,
            )
            && static_verify(
                &self.package.attestation,
                false,
                ATTESTATION_ID,
                self.team,
                self.profile,
            )
            && self.package.unchanged()
    }
    /// A proof for one daemon PID is not portable to another. Host additionally
    /// pins the exact retained managed launch generation, not only this PID.
    pub(super) fn daemon_verified(&self, pid: u32) -> bool {
        pid == self.daemon_pid
            && self.unchanged()
            && static_verify(
                &self.package.node,
                false,
                RUNTIME_ID,
                self.team,
                self.profile,
            )
            && verify_guest(pid, &self.package.node, RUNTIME_ID, self.team, self.profile)
            && self.package.unchanged()
    }
    pub(super) fn child_verified(&self, pid: u32) -> bool {
        self.unchanged()
            && verify_guest(pid, &self.package.helper, HELPER_ID, self.team, self.profile)
            && self.package.unchanged()
    }
}
/// Must be called with the live native-owned daemon generation (not a
/// renderer-supplied PID). No caller is wired to capture launch yet.
#[allow(dead_code)] // Dormant until native consent and the private writer bridge exist.
pub(super) fn verified_capture_package(
    resources: &Path,
    daemon_pid: u32,
) -> Option<VerifiedCapturePackage> {
    let (profile, team) = profile(PINNED_TEAM, LOCAL_TEAM).ok()?;
    let executable = std::env::current_exe().ok()?;
    let package = candidate(resources, &executable).ok()?;
    let verified = VerifiedCapturePackage {
        package,
        profile,
        team,
        daemon_pid,
    };
    if !verified.daemon_verified(daemon_pid) {
        return None;
    }
    Some(verified)
}

/// Only owned-child caller, never renderer-controlled paths/PID/team.
/// Static bundle verification seals the daemon JS resources as well as
/// the nested runtime/helper. Check canonical file identities again.
pub fn inspect_owned_package(resources: &Path, pid: u32) -> CaptureHostIdentity {
    use CaptureHostIdentity as State;
    let (profile, team) = match profile(PINNED_TEAM, LOCAL_TEAM) {
        Ok(value) => value,
        Err(state) => return state,
    };
    let Ok(executable) = std::env::current_exe() else {
        return State::PackagePathInvalid;
    };
    let package = match candidate(resources, &executable) {
        Ok(package) => package,
        Err(state) => return state,
    };
    if !verify_current(&package, team, profile)
        || !static_verify(&package.app, true, HOST_ID, team, profile)
        || !static_verify(&package.node, false, RUNTIME_ID, team, profile)
        || !static_verify(&package.helper, false, HELPER_ID, team, profile)
        || !static_verify(&package.attestation, false, ATTESTATION_ID, team, profile)
        || !package.unchanged()
    {
        return State::SignatureRejected;
    }
    if !verify_guest(pid, &package.node, RUNTIME_ID, team, profile) || !package.unchanged() {
        return State::ChildIdentityRejected;
    }
    // A future native-only grant must repeat these checks at every admission
    // boundary, verify actual helper/parent audit identity and TCC attribution.
    // This diagnostic deliberately cannot instantiate a NativeCaptureAuthority.
    match profile {
        Profile::DeveloperId => State::IdentityVerifiedNotArmed,
        Profile::LocalDevelopment => State::LocalDevelopmentIdentityVerifiedNotArmed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn team_pin_and_code_ids_cannot_be_supplied_as_requirement_syntax() {
        assert!(valid_team("ABCDE12345"));
        for bad in [
            "",
            "adhoc",
            "abcdef1234",
            "AAAAA1234\"",
            "AAAAA1234\n",
            "AAAAA123456",
        ] {
            assert!(!valid_team(bad));
            assert!(requirement(HOST_ID, bad, Profile::DeveloperId).is_none());
        }
        assert!(requirement("other.helper", "ABCDE12345", Profile::DeveloperId).is_none());
        assert!(requirement(HELPER_ID, "ABCDE12345", Profile::DeveloperId)
            .unwrap()
            .contains("certificate leaf[subject.OU]"));
    }
    #[test]
    fn security_framework_requirement_compiles_and_rejects_synthetic_test_binary() {
        // No live app, user configuration or TCC operations. This is only
        // the generated Rust test executable and a deliberately fictitious
        // release pin. Signature validation is explicitly no-network.
        assert!(create_requirement(HELPER_ID, "ABCDE12345", Profile::DeveloperId).is_some());
        let fixture = std::env::current_exe().unwrap().canonicalize().unwrap();
        assert!(!static_verify(
            &fixture,
            false,
            HELPER_ID,
            "ABCDE12345",
            Profile::DeveloperId
        ));
    }
    #[test]
    fn live_guest_preload_rejects_unsigned_or_wrong_role_fixture() {
        let fixture = std::env::current_exe().unwrap().canonicalize().unwrap();
        let pid = unsafe { libc::getpid() } as u32;
        assert!(!verify_guest(pid, &fixture, RUNTIME_ID, "ABCDE12345", Profile::LocalDevelopment));
        assert!(!verify_guest(pid, &fixture, RUNTIME_ID, "ABCDE12345", Profile::DeveloperId));
        assert!(!verify_guest(0, &fixture, RUNTIME_ID, "ABCDE12345", Profile::DeveloperId));
    }
    #[test]
    fn local_profile_is_explicit_distinct_and_compiles_without_real_key() {
        let team = "ABCDE12345";
        assert_eq!(profile(None, None), Err(CaptureHostIdentity::NoReleasePin));
        assert_eq!(
            profile(Some(team), Some(team)),
            Err(CaptureHostIdentity::SigningProfileInvalid)
        );
        assert_eq!(
            profile(None, Some("invalid")),
            Err(CaptureHostIdentity::SigningProfileInvalid)
        );
        assert_eq!(profile(Some(team), None), Ok((Profile::DeveloperId, team)));
        assert_eq!(
            profile(None, Some(team)),
            Ok((Profile::LocalDevelopment, team))
        );
        for id in [HOST_ID, RUNTIME_ID, HELPER_ID, ATTESTATION_ID] {
            let local = requirement(id, team, Profile::LocalDevelopment).unwrap();
            let release = requirement(id, team, Profile::DeveloperId).unwrap();
            assert!(local.contains("1.2.840.113635.100.6.1.12"));
            assert!(local.contains("1.2.840.113635.100.6.1.2]"));
            assert!(release.contains("1.2.840.113635.100.6.2.6"));
            assert!(!release.contains("1.2.840.113635.100.6.1.12"));
            assert!(create_requirement(id, team, Profile::LocalDevelopment).is_some());
            assert!(create_requirement(id, team, Profile::DeveloperId).is_some());
            let fixture = std::env::current_exe().unwrap().canonicalize().unwrap();
            assert!(!static_verify(
                &fixture,
                false,
                id,
                team,
                Profile::LocalDevelopment
            ));
        }
    }
    #[test]
    fn capture_candidate_binds_fixed_nested_files_to_same_app_and_rejects_replacement() {
        let dir = std::env::temp_dir().join(format!(
            "solum-capture-identity-fixture-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(dir.clone());
        let dir = dir.canonicalize().unwrap();
        let contents = dir.join("Fixture.app/Contents");
        let resources = contents.join("Resources");
        let node = resources.join("runtime/bin/node");
        let helper = contents.join("Helpers").join(HELPER_NAME);
        let executable = contents.join("MacOS/fixture");
        let attestation = contents.join("Frameworks").join(ATTESTATION_NAME);
        for path in [&node, &helper, &executable, &attestation] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"synthetic only").unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let package = candidate(&resources, &executable).unwrap();
        assert!(package.unchanged());
        assert!(candidate(&resources, &node).is_err());
        fs::remove_file(&helper).unwrap();
        std::os::unix::fs::symlink(&node, &helper).unwrap();
        assert!(!package.unchanged());
        assert!(matches!(
            candidate(&resources, &executable),
            Err(CaptureHostIdentity::HelperNotStaged)
        ));
        // Do not run Security.framework verification on real app or user files.
    }
}
