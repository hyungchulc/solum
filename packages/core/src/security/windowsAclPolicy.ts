/**
 * Pure Windows file-system DACL policy (#239), not an ACL reader or writer.
 * `windowsAcl.ts` reads what it judges. Whatever does so must supply a complete, lossless projection
 * of the object's security descriptor and the current token's user SID.
 * Do not construct it from localized icacls labels or partial Get-Acl output.
 */
export interface WindowsAclSnapshot {
  kind: "file" | "directory";
  currentUserSid: string;
  ownerSid: string;
  complete: boolean;
  dacl: "present" | "null" | "absent";
  aces: readonly {
    sid: string;
    /** Raw ACE type (only simple ACCESS_ALLOWED/ACCESS_DENIED are supported). */
    type: "allow" | "deny";
    /** Unsigned DWORD, including generic and standard access bits. */
    mask: number;
    /** Raw ACE flags; unsupported flags/types must not be normalized away. */
    flags: number;
  }[];
}

export type WindowsAclRights = "private" | "shared" | "unknown";
export type WindowsAclAssessment = {
  /** Applies only to the exact object whose complete DACL was inspected. */
  rights: WindowsAclRights;
  reason: "trusted-only" | "unprotected-dacl" | "untrusted-owner" | "untrusted-allow" | "unverified-descriptor";
  /** A broad inheritable grant is a warning, not a proof of actual child rights. */
  untrustedInheritableGrant: boolean | null;
};

const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";
const OWNER_RIGHTS = "S-1-3-4";
const OBJECT_INHERIT = 0x01;
const CONTAINER_INHERIT = 0x02;
const INHERIT_ONLY = 0x08;
const SUPPORTED_FLAGS = 0x1f; // includes no-propagate and inherited ACE flags

const unknown = (): WindowsAclAssessment => ({
  rights: "unknown", reason: "unverified-descriptor", untrustedInheritableGrant: null,
});

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function sid(value: unknown): value is string {
  // Windows SIDs have at most 15 32-bit subauthorities and a 48-bit authority.
  if (typeof value !== "string" || value.length > 184 || !/^S-1-(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*)){1,15}$/.test(value)) return false;
  const [, , authority, ...parts] = value.split("-");
  return Number(authority) <= 0xffffffffffff && parts.every(part => Number(part) <= 0xffffffff);
}

function tokenUserSid(value: unknown): value is string {
  // Recognize the usual local/domain and Microsoft Entra account SID forms,
  // plus the well-known service accounts. Anything else stays unknown until
  // the native collector explicitly supports it; a group is not a user.
  return sid(value) && (/^S-1-5-21-\d+-\d+-\d+-\d+$/.test(value) ||
    /^S-1-12-1-\d+-\d+-\d+-\d+$/.test(value) ||
    [SYSTEM, "S-1-5-19", "S-1-5-20"].includes(value));
}

function dword(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

/**
 * This is a conservative confidentiality policy, not Windows AccessCheck:
 * group membership, deny ordering, privileges and conditional ACEs are not
 * solved here. Any nonzero direct allow to an untrusted SID is reported shared,
 * even if a deny might narrow it. This intentionally errs toward warning.
 * An empty DACL can be private but inaccessible; successful file I/O and a
 * post-write check are still required. A directory result never proves its
 * children or future files private.
 */
export function assessWindowsAcl(value: unknown): WindowsAclAssessment {
  const input = record(value);
  if (!input || input.complete !== true || (input.kind !== "file" && input.kind !== "directory") ||
      !tokenUserSid(input.currentUserSid) || !sid(input.ownerSid) || !Array.isArray(input.aces)) return unknown();
  if (input.dacl === "null" || input.dacl === "absent") {
    if (input.aces.length) return unknown();
    return { rights: "shared", reason: "unprotected-dacl", untrustedInheritableGrant: null };
  }
  if (input.dacl !== "present") return unknown();

  // The current user is the token's actual user SID, not an arbitrary group
  // supplied by the file owner. The collector must establish that identity.
  const trusted = new Set([input.currentUserSid, SYSTEM, ADMINISTRATORS]);
  const ownerTrusted = trusted.has(input.ownerSid);
  let broad = false, inherits = false;
  for (const raw of input.aces) {
    const ace = record(raw);
    if (!ace || !sid(ace.sid) || (ace.type !== "allow" && ace.type !== "deny") ||
        !dword(ace.mask) || !dword(ace.flags) || ace.flags > SUPPORTED_FLAGS) return unknown();
    const isInheritOnly = (ace.flags & INHERIT_ONLY) !== 0;
    const inheritable = (ace.flags & (OBJECT_INHERIT | CONTAINER_INHERIT)) !== 0;
    if (isInheritOnly && !inheritable) return unknown();
    // A file cannot confer inheritance to child objects. Treat unexpected
    // inherit-only file ACEs as unverified rather than skipping them silently.
    if (input.kind === "file" && isInheritOnly) return unknown();
    const trustedAce = trusted.has(ace.sid) || (ace.sid === OWNER_RIGHTS && ownerTrusted);
    if (ace.type !== "allow" || ace.mask === 0 || trustedAce) continue;
    if (!isInheritOnly) broad = true;
    if (inheritable && input.kind === "directory") inherits = true;
  }
  // A nontrusted owner can generally change the DACL. OWNER RIGHTS ACEs can
  // change that effective access, but we do not infer a safe denial here.
  if (!ownerTrusted) return { rights: "shared", reason: "untrusted-owner", untrustedInheritableGrant: inherits };
  return { rights: broad ? "shared" : "private", reason: broad ? "untrusted-allow" : "trusted-only", untrustedInheritableGrant: inherits };
}

/** A credential write requires a verified private *file* DACL, not just a folder. */
export function credentialFilePassesWindowsAcl(value: unknown): boolean {
  return record(value)?.kind === "file" && assessWindowsAcl(value).rights === "private";
}
