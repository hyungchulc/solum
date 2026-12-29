# Windows DACL policy foundation (part of #239)

This is an isolated, platform-independent policy module in
`packages/core/src/security/windowsAclPolicy.ts`. It does not inspect or
modify an ACL, run a program, query an account, or change any existing
Windows, Linux or macOS behaviour. The Windows collector, workspace handling,
credential write enforcement, daemon diagnostics and native verification
remain open in #239.

## Trusted collector contract

A future Windows collector must obtain the current process token's **user SID**
(not a group or the file owner's SID), the object's owner SID, object kind,
whether its DACL is present/null/absent, and a complete projection of the raw
DACL. Each projected ACE records its SID, exact unsigned 32-bit mask, type and
raw flags. Only simple access-allowed/access-denied ACEs are supported.
If the descriptor is inaccessible, incomplete, or an ACE cannot be represented
without loss (including callback, object-specific or conditional ACEs), set
`complete: false` or let the policy return unknown. Do not parse localized ACL
display labels or silently drop unsupported ACEs. The initial policy recognizes
standard local/domain and Microsoft Entra account SID shapes and the three
well-known system service account SIDs; other token-user forms are unknown
until the native collector explicitly supports them. The collector must still
obtain the actual token user, not infer it from a SID shape.

A null/absent DACL is shared; an empty DACL is distinct and can be private, but
does not prove that the user can actually open it. The allow list is the
current user, LocalSystem, built-in Administrators and Owner Rights only
when the owner is trusted. Other owners, or any nonzero direct allow for
another SID, are conservatively reported shared. Deny ACEs are not used to
infer that a broad allow is harmless. This is a conservative diagnostic,
not a replacement for native AccessCheck, group resolution, privilege checks,
or disk encryption.

The classification applies to the **one object inspected**. Inherit-only
directory ACEs do not affect that directory's direct access, but broad
inheritable grants are reported separately. No directory result proves that
existing or future children are private. The database, WAL, SHM, uploads,
backups and credential files need their actual descriptors inspected.

`credentialFilePassesWindowsAcl` returns true only for a complete private
**file** assessment. Unknown/shared must not authorize a credential write.
A private result alone is not a proof that file I/O succeeds or that the
descriptor remains unchanged. The native integration must create files without
an exposure window, recheck the actual target, and handle failures without
retaining a plaintext secret. The initial policy does not implement this.

## References

- [Null and empty DACLs](https://learn.microsoft.com/en-us/windows/win32/SecAuthZ/null-dacls-and-empty-dacls)
- [File security and access rights](https://learn.microsoft.com/en-us/windows/win32/FileIO/file-security-and-access-rights)
- [DACLs and ACEs](https://learn.microsoft.com/en-us/windows/win32/SecAuthZ/dacls-and-aces)
- [Well-known security identifiers](https://learn.microsoft.com/en-us/windows/security/identity-protection/access-control/security-identifiers)
- [Access mask layout](https://learn.microsoft.com/en-us/windows/win32/secauthz/access-mask)

No actual Windows ACL was read or changed in the tests; all SIDs and descriptors
are synthetic. Native Windows testing remains necessary.
