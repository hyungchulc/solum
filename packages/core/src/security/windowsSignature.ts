import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { findPowerShell, powerShellEnvironment } from "./windowsCredentialManager.js";

/** What Windows says about the signature of a file. */
export interface WindowsSignature {
  /** Its own word, such as "Valid", "NotSigned", "HashMismatch" or "NotTrusted". */
  status: string;
  /** The organisation in the certificate of whoever signed it. Missing when there is none, or not exactly one. */
  organisation?: string;
}

/**
 * Asks Windows' own PowerShell about one file, which it only reads. The path is a variable and no part of the script. The certificate comes
 * back whole, because its subject as a text could be read in more than one way.
 */
const SCRIPT = "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$s=Get-AuthenticodeSignature -LiteralPath $env:SOLUM_SIGNED_FILE;$c='';if($s.SignerCertificate){$c=[Convert]::ToBase64String($s.SignerCertificate.RawData)};[Console]::Out.Write([string]$s.Status+' '+$c)";

/** Undefined when Windows does not say it, which is never a yes. */
export function windowsSignature(file: string, { env = process.env, signal, powershell = findPowerShell() }: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; powershell?: string } = {}): Promise<WindowsSignature | undefined> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (!powershell) return resolve(undefined);
    execFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(SCRIPT, "utf16le").toString("base64")], { env: { ...powerShellEnvironment(powershell, env), SOLUM_SIGNED_FILE: file }, windowsHide: true, signal },
      (error, stdout) => { if (signal?.aborted) reject(signal.reason as Error); else resolve(error ? undefined : readSignature(stdout)); });
  });
}

/** Reads its answer: the word, and the certificate in base64. */
export function readSignature(said: string): WindowsSignature | undefined {
  const [, status, certificate] = /^([A-Za-z]{1,40}) ([A-Za-z0-9+/]*={0,2})\s*$/.exec(said) ?? [];
  if (!status) return undefined;
  if (!certificate) return { status };
  try {
    // One field of the subject, which OpenSSL has taken apart. With two of them it is a list, and then nobody can say which one counts.
    const organisation: unknown = new X509Certificate(Buffer.from(certificate, "base64")).toLegacyObject().subject.O;
    return { status, ...(typeof organisation === "string" && { organisation }) };
  } catch { return { status }; }
}
