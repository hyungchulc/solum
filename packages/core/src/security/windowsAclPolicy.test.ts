import { describe, expect, it } from "vitest";
import { assessWindowsAcl, credentialFilePassesWindowsAcl, type WindowsAclSnapshot } from "./windowsAclPolicy.js";

const USER = "S-1-5-21-111-222-333-1001";
const OTHER = "S-1-5-21-111-222-333-1002";
const SYSTEM = "S-1-5-18", ADMIN = "S-1-5-32-544", OWNER = "S-1-3-4", EVERYONE = "S-1-1-0", USERS = "S-1-5-32-545";
const allow = (sid: string, mask = 0x1f01ff, flags = 0): WindowsAclSnapshot["aces"][number] => ({ sid, type: "allow", mask, flags });
const file = (patch: Partial<WindowsAclSnapshot> = {}): WindowsAclSnapshot => ({
  kind: "file", currentUserSid: USER, ownerSid: USER, complete: true, dacl: "present",
  aces: [allow(USER), allow(SYSTEM), allow(ADMIN), allow(OWNER)], ...patch,
});

describe("Windows DACL policy (synthetic descriptors only)", () => {
  it("accepts only known trusted SIDs, including valid owner rights and inheritance", () => {
    const f = file({ aces: [allow(USER, 0x80000000, 0x10), allow(SYSTEM), allow(ADMIN), allow(OWNER)] });
    expect(assessWindowsAcl(f)).toEqual({ rights: "private", reason: "trusted-only", untrustedInheritableGrant: false });
    expect(credentialFilePassesWindowsAcl(f)).toBe(true);
    expect(assessWindowsAcl(file({ownerSid: ADMIN})).rights).toBe("private");
    const entra = "S-1-12-1-11-22-33-44";
    expect(credentialFilePassesWindowsAcl(file({currentUserSid:entra,ownerSid:entra,aces:[allow(entra)]}))).toBe(true);
  });

  it.each([EVERYONE, USERS, OTHER, "S-1-5-11", "S-1-5-21-111-222-333-513"])("warns for external SID %s", sid => {
    for (const rights of [1, 2, 0x40000, 0x80000000, 0x40000000, 0x10000000]) {
      const f = file({aces: [allow(USER), allow(sid, rights)]});
      expect(assessWindowsAcl(f)).toMatchObject({rights:"shared",reason:"untrusted-allow"});
      expect(credentialFilePassesWindowsAcl(f)).toBe(false);
    }
  });

  it("does not assume deny entries cancel a broad group grant", () => {
    const deny = {...allow(EVERYONE),type: "deny" as const};
    expect(assessWindowsAcl(file({aces:[deny,allow(EVERYONE),allow(USER)]})).rights).toBe("shared");
    expect(assessWindowsAcl(file({aces:[deny,allow(USER)]})).rights).toBe("private");
    expect(assessWindowsAcl(file({aces:[allow(EVERYONE,0),allow(USER)]})).rights).toBe("private");
  });

  it("does not trust OWNER RIGHTS for an external owner or ignore implicit owner control", () => {
    const f = file({ownerSid:OTHER,aces:[allow(USER),allow(OWNER)]});
    expect(assessWindowsAcl(f)).toMatchObject({rights:"shared",reason:"untrusted-owner"});
    expect(credentialFilePassesWindowsAcl(f)).toBe(false);
  });

  it("distinguishes null or absent DACL from an empty one", () => {
    for (const dacl of ["null","absent"] as const) {
      const f=file({dacl,aces:[]});
      expect(assessWindowsAcl(f)).toMatchObject({rights:"shared",reason:"unprotected-dacl"});
      expect(credentialFilePassesWindowsAcl(f)).toBe(false);
    }
    expect(assessWindowsAcl(file({aces:[]})).rights).toBe("private");
    expect(assessWindowsAcl(file({dacl:"null"})).rights).toBe("unknown");
  });

  it("isolates inheritance and never uses directory privacy to authorize writing a credential", () => {
    const dir=file({kind:"directory",aces:[allow(USER),allow(EVERYONE,1,0x0b)]});
    expect(assessWindowsAcl(dir)).toEqual({rights:"private",reason:"trusted-only",untrustedInheritableGrant:true});
    expect(credentialFilePassesWindowsAcl(dir)).toBe(false);
    const broadDir=file({kind:"directory",aces:[allow(EVERYONE,1,0x13)]});
    expect(assessWindowsAcl(broadDir)).toEqual({rights:"shared",reason:"untrusted-allow",untrustedInheritableGrant:true});
    expect(assessWindowsAcl(file({aces:[allow(EVERYONE,1,0x13)]})).rights).toBe("shared");
    expect(assessWindowsAcl(file({aces:[allow(EVERYONE,1,0x0b)]})).rights).toBe("unknown");
  });

  it("fails closed for malformed, incomplete and unsupported descriptor projections", () => {
    const cases: unknown[] = [
      null, {}, file({complete:false}), {...file(),kind:"link"}, {...file(),aces:null}, {...file(),ownerSid:""},
      {...file(),currentUserSid:"BUILTIN\\Users"}, file({ownerSid:"S-1-5-4294967296"}),
      file({currentUserSid:"S-1-281474976710656-1"}), file({currentUserSid:EVERYONE}), file({currentUserSid:USERS}), file({ownerSid:"S-1-5-01"}),
      file({aces:[allow("not a SID")]}), file({aces:[allow(USER,-1)]}), file({aces:[allow(USER,0x100000000)]}),
      file({aces:[allow(USER,1.5)]}), file({aces:[allow(USER,1,0x40)]}),
      file({kind:"directory",aces:[allow(USER,1,0x08)]}),
      {...file(),aces:[{...allow(USER),type:"conditional-allow"}]},
      {...file(),aces:[null]},
    ];
    for (const input of cases) {
      expect(assessWindowsAcl(input)).toEqual({rights:"unknown",reason:"unverified-descriptor",untrustedInheritableGrant:null});
      expect(credentialFilePassesWindowsAcl(input)).toBe(false);
    }
  });
});
