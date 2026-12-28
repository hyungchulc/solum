import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { isSealedFile, Vault, vaultFor } from "./vault.js";

let dir: string;
let db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(os.tmpdir(), "solum-vault-"));
  db = new OneDb({ workspaceDir: dir });
});

afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  vaultFor(dir).forget();
  rmSync(dir, { recursive: true, force: true });
});

const uploads = () => readdirSync(join(dir, "uploads")).map((name) => readFileSync(join(dir, "uploads", name)));

describe("encrypted vault", () => {
  it("is off by default and leaves attachments as they are", () => {
    const vault = vaultFor(dir);
    expect(vault.status()).toMatchObject({ enabled: false, locked: false, databaseSealed: false });
    db.addAttachment({ name: "note.txt", mimeType: "text/plain", bytes: Buffer.from("plain text") });
    expect(uploads()[0]!.toString()).toBe("plain text");
  });

  it("encrypts attachments when it is turned on, and new ones after that", () => {
    const record = db.createRecord({ type: "note", title: "Files", provenance: "user_direct" });
    db.addAttachment({ recordId: record.id, name: "before.txt", mimeType: "text/plain", bytes: Buffer.from("before the vault") });
    const vault = vaultFor(dir);
    vault.enable("correct horse", db.sqlite);
    db.addAttachment({ recordId: record.id, name: "after.txt", mimeType: "text/plain", bytes: Buffer.from("after the vault") });
    for (const bytes of uploads()) {
      expect(isSealedFile(bytes)).toBe(true);
      expect(bytes.toString()).not.toContain("the vault");
    }
    expect(uploads().map((bytes) => vault.revealFile(bytes).toString()).sort()).toEqual(["after the vault", "before the vault"]);
    expect(vault.status()).toMatchObject({ enabled: true, locked: false, attachments: { encrypted: 2, plain: 0 } });
    expect(readFileSync(join(dir, "vault", "vault.json"), "utf8")).not.toContain("correct horse");
  });

  it("refuses a short passphrase and a second enabling", () => {
    const vault = vaultFor(dir);
    expect(() => vault.enable("short", db.sqlite)).toThrow(/at least 8/);
    vault.enable("long enough", db.sqlite);
    expect(() => vault.enable("long enough", db.sqlite)).toThrow(/already on/);
  });

  it("seals the database, and opens it again only with the passphrase", () => {
    db.createRecord({ type: "note", title: "Kept in the vault", provenance: "user_direct" });
    const vault = vaultFor(dir);
    vault.enable("correct horse", db.sqlite);
    vault.sealDatabase(db.sqlite);
    db.close();
    vault.removePlainDatabase();
    vault.forget();
    expect(existsSync(join(dir, "solum.db"))).toBe(false);
    const sealed = readFileSync(join(dir, "vault", "solum.db.enc"));
    expect(sealed.includes(Buffer.from("Kept in the vault"))).toBe(false);

    const next = new Vault(dir);
    expect(next.needsUnlock()).toBe(true);
    expect(next.status()).toMatchObject({ enabled: true, locked: true, databaseSealed: true });
    expect(() => next.unlock("wrong passphrase")).toThrow(/does not open/);
    next.unlock("correct horse");
    next.unsealDatabase();
    db = new OneDb({ workspaceDir: dir });
    expect(db.listRecords().map((record) => record.title)).toContain("Kept in the vault");
  });

  it("keeps a plain database that a crash left behind, because it is the newer one", () => {
    const vault = vaultFor(dir);
    vault.enable("correct horse", db.sqlite);
    vault.sealDatabase(db.sqlite);
    db.createRecord({ type: "note", title: "Written after the seal", provenance: "user_direct" });
    db.close();
    const next = new Vault(dir);
    next.unlock("correct horse");
    next.unsealDatabase();
    db = new OneDb({ workspaceDir: dir });
    expect(db.listRecords().map((record) => record.title)).toContain("Written after the seal");
  });

  it("notices a sealed database that was changed", () => {
    const vault = vaultFor(dir);
    vault.enable("correct horse", db.sqlite);
    vault.sealDatabase(db.sqlite);
    db.close();
    vault.removePlainDatabase();
    const path = join(dir, "vault", "solum.db.enc");
    const bytes = readFileSync(path);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    writeFileSync(path, bytes);
    const next = new Vault(dir);
    next.unlock("correct horse");
    expect(() => next.unsealDatabase()).toThrow(/changed or damaged/);
  });

  it("changes the passphrase without encrypting the files again", () => {
    db.addAttachment({ name: "a.txt", mimeType: "text/plain", bytes: Buffer.from("same bytes") });
    const vault = vaultFor(dir);
    vault.enable("first passphrase", db.sqlite);
    const before = uploads()[0]!;
    expect(() => vault.changePassphrase("wrong one here", "second passphrase")).toThrow(/does not open/);
    vault.changePassphrase("first passphrase", "second passphrase");
    expect(uploads()[0]!.equals(before)).toBe(true);
    const next = new Vault(dir);
    expect(() => next.unlock("first passphrase")).toThrow(/does not open/);
    next.unlock("second passphrase");
    expect(next.revealFile(uploads()[0]!).toString()).toBe("same bytes");
  });

  it("turns encryption off and writes the attachments plain again", () => {
    db.addAttachment({ name: "a.txt", mimeType: "text/plain", bytes: Buffer.from("back to plain") });
    const vault = vaultFor(dir);
    vault.enable("correct horse", db.sqlite);
    expect(() => vault.disable("not the one", db.sqlite)).toThrow(/does not open/);
    vault.disable("correct horse", db.sqlite);
    expect(uploads()[0]!.toString()).toBe("back to plain");
    expect(existsSync(join(dir, "vault"))).toBe(false);
    expect(vault.status().enabled).toBe(false);
  });
});
