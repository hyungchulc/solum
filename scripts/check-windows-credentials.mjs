// Tries the real Credential Manager of Windows with a made-up password, and says how long each step took (#755, #658).
// The unit tests know it only by made-up answers. CI runs this on Windows after the build: node scripts/check-windows-credentials.mjs
// It changes nothing that it has not made itself, and takes away again what it has made, also when a step fails.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.platform !== "win32") {
  console.log("Only Windows has the Credential Manager, so there is nothing to try here.");
  process.exit(0);
}
const { Credentials } = await import(new URL("../packages/core/dist/security/credentials.js", import.meta.url).href);
const { CREDENTIAL_TARGET_PREFIX, credentialManagerAvailable, findPowerShell, MAX_BLOB, WindowsCredentialVault } = await import(new URL("../packages/core/dist/security/windowsCredentialManager.js", import.meta.url).href);

const workspace = mkdtempSync(join(tmpdir(), "solum-credential-check-")), folder = "credentials", index = join(workspace, ".solum-keyring", folder);
const vault = new WindowsCredentialVault(workspace, folder);
const step = async (name, work) => {
  const from = performance.now(), result = await work();
  console.log(`${String(Math.round(performance.now() - from)).padStart(6)} ms  ${name}`);
  return result;
};
/** What Windows itself lists of Solum. It never shows a password. */
const listed = () => {
  const { stdout } = spawnSync(join(process.env.SystemRoot, "System32", "cmdkey.exe"), ["/list"], { encoding: "latin1", windowsHide: true });
  return stdout.split(/\r?\n/).filter((line) => line.includes(CREDENTIAL_TARGET_PREFIX)).map((line) => line.slice(line.indexOf(CREDENTIAL_TARGET_PREFIX)).trim());
};
const sealed = () => readdirSync(index).filter((name) => name.endsWith(".sealed"));
// The first line after `v1:` has just as many bytes as fit, and one more does not.
const SHORT = "made-up: pässwörd 비밀 🔑\nline two", FULL = "x".repeat(MAX_BLOB - 3), LONG = "y".repeat(6000);
const NAMES = ["short", "full", "long", "legacy"], before = listed();

if (!(await step("ask whether it is there", () => credentialManagerAvailable()))) {
  // Without this nobody would know why: Solum itself only says that there is none.
  const tool = findPowerShell(), said = tool && spawnSync(tool, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"], { encoding: "utf8" });
  console.error("Windows PowerShell:", tool ?? "not found", said ? `${said.stdout} ${said.stderr}` : "");
  rmSync(workspace, { recursive: true, force: true });
  throw new Error("The Credential Manager cannot be reached.");
}
try {
  assert.equal(await step("read one that is not there", () => vault.get("short")), undefined);
  await step("save", () => vault.set("short", SHORT));
  assert.equal(await step("read", () => vault.get("short")), SHORT);
  assert.equal(listed().length, before.length + 1, "Windows lists the new item");
  await step("change", () => vault.set("short", SHORT + "!"));
  assert.equal(await step("read it changed", () => vault.get("short")), SHORT + "!");
  assert.equal(listed().length, before.length + 1, "a change makes no second item");

  await step(`save one of ${MAX_BLOB} bytes`, () => vault.set("full", FULL));
  assert.equal(await step("read it", () => vault.get("full")), FULL);
  assert.deepEqual(sealed(), [], "it fits, so no file is needed");
  await step("save one of 6000 bytes", () => vault.set("long", LONG));
  assert.equal(await step("read it", () => vault.get("long")), LONG);
  assert.equal(sealed().length, 1);
  await step("change it", () => vault.set("long", LONG + "z"));
  assert.equal(await step("read it changed", () => vault.get("long")), LONG + "z");
  assert.equal(sealed().length, 1, "the file from before is gone");
  for (const name of readdirSync(index)) assert.ok(!readFileSync(join(index, name), "latin1").includes("yyyy"), `${name} has nothing of the password`);

  // One that was saved as a file before moves on the first read.
  const passwords = new Credentials(workspace, folder, vault), file = join(workspace, folder, "legacy");
  mkdirSync(join(workspace, folder)); writeFileSync(file, "from a file");
  assert.equal(await step("move one from a file", () => passwords.get("legacy")), "from a file");
  assert.equal(existsSync(file), false);
  assert.equal(await vault.get("legacy"), "from a file");

  for (const name of NAMES) await step(`delete ${name}`, () => vault.delete(name));
  for (const name of NAMES) assert.equal(await vault.get(name), undefined);
  assert.deepEqual(sealed(), []);
  assert.deepEqual(listed(), before, "Windows lists what it did before");
  console.log("Everything went as it should.");
} finally {
  for (const name of NAMES) try { await vault.delete(name); } catch (error) { console.error(`${name} could not be removed: ${error.message}`); }
  rmSync(workspace, { recursive: true, force: true, maxRetries: 5 });
}
