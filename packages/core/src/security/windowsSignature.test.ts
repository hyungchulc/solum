import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { readSignature, windowsSignature } from "./windowsSignature.js";

/** Certificates of nobody, made for this test. Only the first one has exactly the organisation "Example, PBC". */
const GOOD = "MIIBzTCCAXOgAwIBAgIUfnLHLZ/4FCJ7tIIbNWFBqQOgh3UwCgYIKoZIzj0EAwIwOzELMAkGA1UEBhMCVVMxFTATBgNVBAoMDEV4YW1wbGUsIFBCQzEVMBMGA1UEAwwMRXhhbXBsZSwgUEJDMCAXDTI2MTIzMTAzMDI0M1oYDzIxMjYxMjA3MDMwMjQzWjA7MQswCQYDVQQGEwJVUzEVMBMGA1UECgwMRXhhbXBsZSwgUEJDMRUwEwYDVQQDDAxFeGFtcGxlLCBQQkMwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAS/cWSREOr3le/hczI7SKNnOYf9UXvXIeYlRDMiTxRuRtfT/xH938B9ORBlKuCOBQEk/T/gDZ/OvrrXtjd1vBu/o1MwUTAdBgNVHQ4EFgQUiEsU344n7spsenbacF7DO0NKtNQwHwYDVR0jBBgwFoAUiEsU344n7spsenbacF7DO0NKtNQwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiEArFyol6GcZ7Cxk+QNg3DxTi8lnkMvDnOdxOZahoR0zVsCICj5+FMjKTi41b+54M2i23b8iFWQVk8CNITwJ5sMLbJ3";
/** The same words, in a name and in a department of somebody else. */
const HIDDEN = "MIIB5zCCAY2gAwIBAgIUPC47fbFHah+jk6BKHIMW9vMc4pwwCgYIKoZIzj0EAwIwSDERMA8GA1UECgwIU29tZWJvZHkxGjAYBgNVBAMMEXgsIE89RXhhbXBsZSwgUEJDMRcwFQYDVQQLDA5PPUV4YW1wbGUsIFBCQzAgFw0yNjEyMzEwMzAyNDNaGA8yMTI2MTIwNzAzMDI0M1owSDERMA8GA1UECgwIU29tZWJvZHkxGjAYBgNVBAMMEXgsIE89RXhhbXBsZSwgUEJDMRcwFQYDVQQLDA5PPUV4YW1wbGUsIFBCQzBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABB5NFSaUytuHqlHsbGfdcxDwZVuBztuqUx7zy0dCjz7YUg/yzmFb3BBdFDBKMAxH0v66LzNPqTmI9wk93UAC0TajUzBRMB0GA1UdDgQWBBTPkqWfE2pVtyWlhVOQMSD01+PQBTAfBgNVHSMEGDAWgBTPkqWfE2pVtyWlhVOQMSD01+PQBTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIEs0OeJnQh//jFmojL+vjJSWdskjlAnDbx0iHj4C9OOYAiEAmy3H44XxEEyotHj7w/UWNcq4fKImSdyf8zIHYCtG8hI=";
/** Two organisations. */
const TWO = "MIIBwzCCAWmgAwIBAgIUAXL5NcA53gQOepRJFj1Ktby0yOYwCgYIKoZIzj0EAwIwNjEVMBMGA1UECgwMRXhhbXBsZSwgUEJDMREwDwYDVQQKDAhTb21lYm9keTEKMAgGA1UEAwwBeDAgFw0yNjEyMzEwMzAyNDNaGA8yMTI2MTIwNzAzMDI0M1owNjEVMBMGA1UECgwMRXhhbXBsZSwgUEJDMREwDwYDVQQKDAhTb21lYm9keTEKMAgGA1UEAwwBeDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABDc8oZDoqFUT9MjugHG//qWDpPSM99GHC8Ad2YAdgtoLu+5o7XE+5sZhUNgHbqH1qgpq8R6KNFCbwzXZ1qY/aq6jUzBRMB0GA1UdDgQWBBRtk4DZYJ6sl7lMzVig3UeiZJmkRzAfBgNVHSMEGDAWgBRtk4DZYJ6sl7lMzVig3UeiZJmkRzAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQCdVSS2b9dJqrdnkuo1puyccjXQ8l4SF18XXeRGkSzMUQIgDR5WeMfZsNrDXSqnR1/M32ExMio095WuEj7xhSQ5Q1c=";
const NONE = "MIIBhjCCASugAwIBAgIUMqtlBPy0oig5NVMXtC8lc9Lkr2owCgYIKoZIzj0EAwIwFzEVMBMGA1UEAwwMRXhhbXBsZSwgUEJDMCAXDTI2MTIzMTAzMDI0M1oYDzIxMjYxMjA3MDMwMjQzWjAXMRUwEwYDVQQDDAxFeGFtcGxlLCBQQkMwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAR6BmnmxNHWPM4Ww5zXA5+0/sZHw3F7WYc6aHYXC8D21Us98R9Rc44kt1qFpDvP/QcJtPoDfp8qZW2fgFiXTiP+o1MwUTAdBgNVHQ4EFgQUBv+JUTE+1d5yw9JrZN1XuNToNMAwHwYDVR0jBBgwFoAUBv+JUTE+1d5yw9JrZN1XuNToNMAwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEAw+oD12/HBGKY1bs/2+c9tFsXaWALXi4dS2RIYKh6JLgCIQCJ6Skqg+/FWZkp8u+gHuVaxUKpKlMTJNiSo6O8zKfZCw==";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-signature-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));

it("takes the organisation out of its field, and not out of the text around it", () => {
  expect(readSignature(`Valid ${GOOD}\r\n`)).toEqual({ status: "Valid", organisation: "Example, PBC" });
  expect(readSignature(`Valid ${HIDDEN}`)).toEqual({ status: "Valid", organisation: "Somebody" });
  for (const certificate of [TWO, NONE, "QUJD"]) expect(readSignature(`Valid ${certificate}`)).toEqual({ status: "Valid" });
  expect(readSignature("NotSigned ")).toEqual({ status: "NotSigned" });
  for (const said of ["", "Valid", " QUJD", "Valid not base64!", `Valid ${GOOD}\nValid ${GOOD}`]) expect(readSignature(said)).toBeUndefined();
});

/** Stands for PowerShell, which no other system has. */
const powershell = (said: string, code = 0) => runnable(join(dir, "powershell"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(dir, "asked"))}, JSON.stringify({ args: process.argv.slice(2), file: process.env.SOLUM_SIGNED_FILE, given: process.env.SOLUM_TEST })); process.stdout.write(${JSON.stringify(said)}); process.exitCode = ${code};\n`);

it("asks with a script that is always the same, and gives the file beside it", async () => {
  const file = join(dir, "민수 '; exit [1].exe");
  expect(await windowsSignature(file, { env: { ...process.env, SOLUM_TEST: "given" }, powershell: powershell(`Valid ${GOOD}`) })).toEqual({ status: "Valid", organisation: "Example, PBC" });
  const asked = JSON.parse(readFileSync(join(dir, "asked"), "utf8")) as { args: string[]; file: string; given?: string };
  expect(asked).toMatchObject({ file, given: "given" }); expect(asked.args.join(" ")).not.toContain("exit");
  expect(Buffer.from(asked.args.at(-1)!, "base64").toString("utf16le")).toContain("Get-AuthenticodeSignature -LiteralPath $env:SOLUM_SIGNED_FILE;");
});

it("takes no answer for a yes", async () => {
  expect(await windowsSignature("x", { powershell: powershell(`Valid ${GOOD}`, 1) })).toBeUndefined();
  expect(await windowsSignature("x", { powershell: powershell("") })).toBeUndefined();
  expect(await windowsSignature("x", { powershell: join(dir, "nothing") })).toBeUndefined();
  await expect(windowsSignature("x", { powershell: powershell(`Valid ${GOOD}`), signal: AbortSignal.abort(new Error("stopped")) })).rejects.toThrow("stopped");
});

it.runIf(process.platform === "win32")("hears from Windows itself who has signed one of its programs, and that a changed or a new one is signed by nobody", async () => {
  const own = join(process.env.SystemRoot!, "System32", "reg.exe"), changed = join(dir, "민수 [1] 'reg'.exe");
  expect(await windowsSignature(own)).toEqual({ status: "Valid", organisation: "Microsoft Corporation" });
  // Windows knows its own programs by what is in them, so a mere copy is signed as well.
  copyFileSync(own, changed);
  expect(await windowsSignature(changed)).toEqual({ status: "Valid", organisation: "Microsoft Corporation" });
  appendFileSync(changed, "x");
  expect((await windowsSignature(changed))?.status).toMatch(/^(?:NotSigned|HashMismatch)$/);
  expect(await windowsSignature(runnable(join(dir, "new"), "#!nothing\n"))).toEqual({ status: "NotSigned" });
  expect((await windowsSignature(join(dir, "not-there.exe")))?.status).not.toBe("Valid");
}, 120_000);
