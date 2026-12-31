import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const json = async (url) => { const r = await fetch(url, { redirect: "error" }); if (!r.ok) throw new Error(url + " " + r.status); return r.json(); };
const sign = (file) => console.log(file, execFileSync("powershell.exe", ["-NoProfile", "-Command", `$s = Get-AuthenticodeSignature -LiteralPath '${resolve(file)}'; "$($s.Status) | $($s.SignerCertificate.Subject) | $($s.SignerCertificate.Issuer) | $($s.StatusMessage)"`], { encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath")) }).trim());
const get = async (url, sum, algorithm, encoding, name) => {
  const r = await fetch(url, { redirect: "error" }), bytes = Buffer.from(await r.arrayBuffer());
  const own = createHash(algorithm).update(bytes).digest(encoding); console.log(url, r.status, bytes.length, "checksum", own === sum ? "is right" : `is ${own} and not ${sum}`); writeFileSync(name, bytes);
};
mkdirSync("out", { recursive: true });
for (const arch of ["amd64", "arm64"]) try {
  const m = await json(`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_${arch}.json`); console.log(JSON.stringify(m));
  const name = `out/agy-${arch}` + (/\.zip$/.test(m.url) ? ".zip" : ".exe"); await get(m.url, m.sha512, "sha512", "hex", name);
  if (name.endsWith(".zip")) { execFileSync("tar", ["-xf", name, "-C", "out"]); } else sign(name);
} catch (error) { console.log("antigravity", arch, String(error)); }
for (const arch of ["x64", "arm64"]) try {
  const m = await json(`https://registry.npmjs.org/@opencode/cli-windows-${arch}/latest`); console.log(m.version, JSON.stringify(m.dist).slice(0, 400), JSON.stringify(m.bin));
  const tgz = `out/oc-${arch}.tgz`; await get(m.dist.tarball, m.dist.integrity.replace("sha512-", ""), "sha512", "base64", tgz);
  mkdirSync(`out/oc-${arch}`); execFileSync("tar", ["-xf", tgz, "-C", `out/oc-${arch}`]);
} catch (error) { console.log("opencode", arch, String(error)); }
for (const f of readdirSync("out", { recursive: true })) { if (/\.exe$/i.test(f)) sign(join("out", f)); }
