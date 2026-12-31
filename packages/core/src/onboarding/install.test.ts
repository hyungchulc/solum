import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiInstaller, canInstall, INSTALLERS, failureCode, programEnvironment, programFolder, type InstallTools } from "./install.js";

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "solum-ai-")); vi.stubEnv("PATH", "/usr/bin:/bin"); vi.stubEnv("HOME", home); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

/** A program that puts itself into the user's folder, and is signed in once `login` has run. It writes down how it was started. */
const program = (install = "") => `#!/bin/sh
echo "$@" >> "$HOME/calls"; env >> "$HOME/environment"
case "$*" in
  install) ${install || `mkdir -p "$HOME/.local/bin" "$HOME/.local/share/claude/versions"; cp "$0" "$HOME/.local/share/claude/versions/2.1.400"; ln -sf "$HOME/.local/share/claude/versions/2.1.400" "$HOME/.local/bin/claude"`} ;;
  --version) echo 2.1.400 ;;
  "auth status"|"login status"|"login --status") [ -f "$HOME/strange" ] && exit 2; [ -f "$HOME/signed-in" ] && echo '{"loggedIn": true}' || { echo '{"loggedIn": false}'; exit 1; } ;;
  "auth login"|login) echo "https://claude.ai/oauth?code=secret"; [ -f "$HOME/no-login" ] && exit 1; touch "$HOME/signed-in" ;;
esac
exit 0`;
const REPO = INSTALLERS.claude.release.url, sum = (body: string) => createHash("sha256").update(body).digest("hex");
type Page = string | (() => Response | Promise<Response>);
/** The maker's releases, with something else in place of one of them. */
const site = (body = program(), more: Record<string, Page> = {}) => {
  const pages: Record<string, Page> = {
    latest: "2.1.400\n", "2.1.400/manifest.json": JSON.stringify({ platforms: { "darwin-arm64": { checksum: sum(body) }, "linux-x64": { checksum: "0".repeat(64) } } }), "2.1.400/darwin-arm64/claude": body, ...more,
  };
  return vi.fn(async (address: string | URL | Request) => {
    const page = pages[String(address).slice(REPO.length + 1)];
    return page === undefined ? new Response("", { status: 404 }) : typeof page === "string" ? new Response(page) : page();
  }) as unknown as typeof fetch;
};
/** Says yes only to a file with the right words in it, like macOS does with a signature. */
const signature = async (yes: string) => {
  const path = join(home, "codesign");
  await writeFile(path, `#!/bin/sh\nfor last; do :; done\necho "$@" >> "$HOME/checked"\n${yes}`); await chmod(path, 0o755);
  return path;
};
const make = async (tools: Partial<InstallTools> = {}, yes = "exit 0") => new AiInstaller({ home, platform: "darwin", release: "24.1.0", arch: "arm64", codesign: await signature(yes), fetch: site(), ...tools });
const lines = async (name: string) => (await readFile(join(home, name), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
/** Without the number of the run, which is another one each time. */
const seen = (installer: AiInstaller) => { const { run, ...state } = installer.state()!; expect(run).toMatch(/^[0-9a-f-]{36}$/); return state; };
async function end(installer: AiInstaller, what: "start" | "signIn" = "start", id: Parameters<AiInstaller["start"]>[0] = "claude") { installer[what](id); await installer.settled(); return seen(installer); }
const put = async (id: string, body = program()) => { await mkdir(programFolder(home), { recursive: true }); await writeFile(join(programFolder(home), id), body); await chmod(join(programFolder(home), id), 0o755); };

/** Solum fetches these programs only on a Mac, and the stand-ins here are scripts for `sh` that start and end others in a group. #757 has the way of Windows. */
const NO_SHELL = process.platform === "win32";
describe.skipIf(NO_SHELL)("an AI that is not on this computer", () => {
  it("comes from its maker, is checked by the system before it is started, and signs in only when asked", async () => {
    vi.stubEnv("SOLUM_SECRET", "hidden"); vi.stubEnv("ANTHROPIC_API_KEY", "hidden");
    const fetched = site(), installer = await make({ fetch: fetched });
    expect(await end(installer)).toEqual({ id: "claude", step: "installed", installed: true });
    expect(vi.mocked(fetched).mock.calls.map(([address, how]) => [address, how?.redirect])).toEqual(["latest", "2.1.400/manifest.json", "2.1.400/darwin-arm64/claude"].map((page) => [`${REPO}/${page}`, "error"]));
    expect(await lines("calls")).toEqual(["install", "--version"]);
    // Once as it came, and once as it was put into the folder.
    const checked = await lines("checked");
    expect(checked).toHaveLength(2);
    expect(checked[0]).toMatch(/^--verify --strict -R=anchor apple generic and identifier "com\.anthropic\.claude-code" and certificate leaf\[subject\.OU\] = "Q6L2SF6YDW" .*solum-install-/);
    expect(checked[1]).toMatch(/versions\/2\.1\.400$/);
    // solumd finds it from now on.
    expect(process.env.PATH).toContain(programFolder(home));

    expect(await end(installer, "signIn")).toEqual({ id: "claude", step: "done", installed: true });
    expect((await lines("calls")).slice(2)).toEqual(["auth status", "auth login", "auth status"]);
    expect(await lines("checked")).toHaveLength(3);
    expect(await readFile(join(home, "environment"), "utf8")).not.toContain("hidden");
    // Somebody who is signed in is not asked again.
    await end(installer, "signIn");
    expect((await lines("calls")).filter((call) => call === "auth login")).toHaveLength(1);
    expect((await readdir(tmpdir())).filter((name) => name.startsWith("solum-install-"))).toEqual([]);
  });

  /** An archive as `tar` makes it. */
  const tar = (name: string, body: string, { type = "0", size = body.length, more = "" } = {}) => {
    const head = Buffer.alloc(512);
    head.write(name, 0); head.write("0000755\0", 100); head.write(size.toString(8).padStart(11, "0") + "\0", 124); head.write("        ", 148); head.write(type, 156); head.write("ustar\x0000", 257);
    head.write(head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    return gzipSync(Buffer.concat([head, Buffer.from(body), Buffer.alloc((512 - body.length % 512) % 512), Buffer.from(more), Buffer.alloc(1024)]));
  };
  const NAME = "codex-aarch64-apple-darwin", OPENAI = INSTALLERS.codex.release.url;
  const openai = (archive: Buffer, { digest = createHash("sha256").update(archive).digest("hex"), tag = "rust-v0.180.0" } = {}) => vi.fn(async (address: string | URL | Request) => {
    const page = { "channels/latest": JSON.stringify({ tag_name: tag, assets: [null, { name: `${NAME}.zst`, digest: "sha256:0" }, { name: `${NAME}.tar.gz`, digest: `sha256:${digest}`, url: "https://example.com/other" }] }), [`releases/0.180.0/${NAME}.tar.gz`]: archive }[String(address).slice(OPENAI.length + 1)];
    return page === undefined ? new Response("", { status: 404 }) : new Response(page as BodyInit);
  }) as unknown as typeof fetch;

  it("Codex comes as one program in an archive, and goes into the user's folder", async () => {
    const fetched = openai(tar(NAME, program())), installer = await make({ fetch: fetched });
    expect(await end(installer, "start", "codex")).toEqual({ id: "codex", step: "installed", installed: true });
    expect(vi.mocked(fetched).mock.calls.map(([address]) => address)).toEqual([`${OPENAI}/channels/latest`, `${OPENAI}/releases/0.180.0/${NAME}.tar.gz`]);
    expect(await lines("calls")).toEqual(["--version"]);
    const checked = await lines("checked");
    expect(checked).toHaveLength(2); expect(checked[1]).toBe(`--verify --strict -R=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2" ${join(programFolder(home), "codex")}`);
    expect(await readdir(programFolder(home))).toEqual(["codex"]);
    expect((await stat(join(programFolder(home), "codex"))).mode & 0o777).toBe(0o755);
    expect(await end(installer, "signIn", "codex")).toEqual({ id: "codex", step: "done", installed: true });
    expect((await lines("calls")).slice(1)).toEqual(["login status", "login", "login status"]);
  });

  it.each<[string, Buffer]>([
    ["another name", tar("codex", program())], ["a way out of the folder", tar(`../${NAME}`, program())], ["a link", tar(NAME, program(), { type: "2" })], ["a folder", tar(NAME, program(), { type: "5" })],
    ["a second file", tar(NAME, program(), { more: "x".repeat(512) })], ["less than it says", tar(NAME, program(), { size: 1e6 })], ["nothing in it", gzipSync(Buffer.alloc(1024))], ["no archive", Buffer.from("<html>")], ["zeros without an end", gzipSync(Buffer.concat([gunzipSync(tar(NAME, program())), Buffer.alloc(200 * 1024)]))],
  ])("refuses an archive with %s", async (_, archive) => {
    expect(await end(await make({ fetch: openai(archive) }), "start", "codex")).toMatchObject({ step: "failed", problem: { params: { maker: "OpenAI", reason: "archive" } } });
    expect([await lines("calls"), await lines("checked"), await readdir(home)]).toEqual([[], [], ["codesign"]]);
  });

  it("refuses a Codex with another sum, or without a version", async () => {
    for (const [how, reason] of [[{ digest: "0".repeat(64) }, "checksum"], [{ digest: "" }, "list"], [{ tag: "rust-v../../x" }, "version"]] as const) {
      expect(await end(await make({ fetch: openai(tar(NAME, program()), how) }), "start", "codex")).toMatchObject({ step: "failed", problem: { params: { reason } } });
    }
    expect(await lines("calls")).toEqual([]);
  });

  /** The pages of a maker by their whole address. */
  const pages = (all: Record<string, string | Buffer>) => vi.fn(async (address: string | URL | Request) => all[String(address)] === undefined ? new Response("", { status: 404 }) : new Response(all[String(address)] as BodyInit)) as unknown as typeof fetch;
  const asked = (fetched: typeof fetch) => vi.mocked(fetched).mock.calls.map(([address, how]) => { expect(how?.redirect).toBe("error"); return address; });
  const sha512 = (body: Buffer, as: "hex" | "base64" = "hex") => createHash("sha512").update(body).digest(as);
  const failed = (reason: string) => ({ step: "failed", problem: { params: { reason } } });

  it("Antigravity comes from the folder that its list names, and only from there", async () => {
    const { url, files } = INSTALLERS.agy.release, archive = tar("antigravity", program()), own = `${files}/1.6.6-5246849309868032/darwin-arm/cli_mac_arm64.tar.gz`;
    const list = (more: object = {}) => JSON.stringify({ version: "1.6.6", url: own, sha512: sha512(archive), ...more });
    const fetched = pages({ [`${url}/darwin_arm64.json`]: list(), [own]: archive }), installer = await make({ fetch: fetched });
    expect(await end(installer, "start", "agy")).toEqual({ id: "agy", step: "installed", installed: true });
    expect(asked(fetched)).toEqual([`${url}/darwin_arm64.json`, own]);
    expect((await lines("checked"))[1]).toBe(`--verify --strict -R=anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV" ${join(programFolder(home), "agy")}`);
    expect(await end(installer, "signIn", "agy")).toEqual({ id: "agy", step: "done", installed: true });
    expect(await lines("calls")).toEqual(["--version", "login --status", "login", "login --status"]);
    await rm(join(programFolder(home), "agy")); await rm(join(home, "calls"));
    for (const [more, reason] of [
      [{ url: "https://example.com/1.6.6-1/darwin-arm/cli_mac_arm64.tar.gz" }, "list"], [{ url: `${files}/1.6.6-../../x/y` }, "list"], [{ url: own.replace("1.6.6", "1.6.5") }, "list"], [{ url: undefined }, "list"],
      [{ version: "../x" }, "version"], [{ sha512: sha512(Buffer.from("other")) }, "checksum"], [{ sha512: "0".repeat(64) }, "list"],
    ] as const) expect(await end(await make({ fetch: pages({ [`${url}/darwin_arm64.json`]: list(more), [own]: archive }) }), "start", "agy")).toMatchObject(failed(reason));
    expect(await lines("calls")).toEqual([]);
  });

  /** Several entries in one archive. */
  const bundle = (...parts: Buffer[]) => gzipSync(Buffer.concat([...parts.map((part) => gunzipSync(part).subarray(0, -1024)), Buffer.alloc(1024)]));
  it("OpenCode is taken out of its package, without the rest of it, and needs no sign-in", async () => {
    const { url } = INSTALLERS.opencode.release, name = "cli-darwin-arm64", file = `${url}/${name}/-/${name}-2.7.0.tgz`, own = tar("package/bin/opencode", program());
    const folder = tar("package/", "", { type: "5" }), other = tar("package/package.json", "{}");
    const site = (archive: Buffer, integrity = `sha512-${sha512(archive, "base64")}`) => pages({ [`${url}/${name}/latest`]: JSON.stringify({ version: "2.7.0", dist: { integrity, tarball: "https://example.com/x" } }), [file]: archive });
    const fetched = site(bundle(folder, other, own)), installer = await make({ fetch: fetched });
    expect(await end(installer, "start", "opencode")).toEqual({ id: "opencode", step: "done", installed: true });
    expect(asked(fetched)).toEqual([`${url}/${name}/latest`, file]);
    expect(await readdir(programFolder(home))).toEqual(["opencode"]); expect(await readFile(join(programFolder(home), "opencode"), "utf8")).toBe(program());
    expect(() => installer.signIn("opencode")).toThrow("Solum starts no sign-in for this.");
    await rm(join(programFolder(home), "opencode")); await rm(join(home, "calls"));
    for (const archive of [bundle(other), bundle(own, own), bundle(tar("package/bin/opencode", "", { type: "5" })), bundle(own, tar("package/x", "", { type: "2" })), bundle(tar("bin/opencode", program()))])
      expect(await end(await make({ fetch: site(archive) }), "start", "opencode")).toMatchObject(failed("archive"));
    expect(await end(await make({ fetch: site(bundle(own), `sha512-${sha512(Buffer.from("other"), "base64")}`) }), "start", "opencode")).toMatchObject(failed("checksum"));
    expect(await end(await make({ fetch: site(bundle(own), "sha1-abc") }), "start", "opencode")).toMatchObject(failed("list"));
    expect(await lines("calls")).toEqual([]);
  });

  it("Grok has no list with checksums, so only its signature counts, and Solum does not sign in to it", async () => {
    const { url } = INSTALLERS.grok.release, file = `${url}/grok-1.0.122-macos-aarch64.gz`, fetched = pages({ [`${url}/stable`]: "1.0.122\n", [file]: gzipSync(program()) });
    expect(await end(await make({ fetch: fetched }), "start", "grok")).toEqual({ id: "grok", step: "done", installed: true });
    expect(asked(fetched)).toEqual([`${url}/stable`, file]);
    expect((await lines("checked"))[0]).toContain('identifier "xai-grok-pager" and certificate leaf[subject.OU] = "5Y6N3AJ54S"');
    await rm(join(programFolder(home), "grok")); await rm(join(home, "calls"));
    expect(await end(await make({ fetch: fetched }, "exit 1"), "start", "grok")).toMatchObject({ step: "failed", problem: { key: expect.stringContaining("does not have the signature") } });
    expect(await end(await make({ fetch: pages({ [`${url}/stable`]: "1.0.122", [file]: Buffer.from("<html>") }) }), "start", "grok")).toMatchObject(failed("archive"));
    expect(await lines("calls")).toEqual([]);
  });

  it("does not take one from elsewhere for what it has installed", async () => {
    const other = join(home, "elsewhere"); await mkdir(other); await writeFile(join(other, "claude"), program()); await chmod(join(other, "claude"), 0o755);
    // Here when somebody presses "Install", and there only after the installer has run.
    vi.stubEnv("PATH", `/usr/bin:/bin:${other}`);
    expect(await end(await make())).toMatchObject({ step: "failed", problem: { key: "{product} is on this computer already. Sign in to it." } });
    expect(await lines("calls")).toEqual([]);
    vi.stubEnv("PATH", "/usr/bin:/bin:" + join(home, "late"));
    const installer = await make({ fetch: site(program(`mkdir "$HOME/late"; cp "$0" "$HOME/late/claude"`)) });
    expect(await end(installer)).toMatchObject({ step: "failed", problem: { key: expect.stringContaining("the program is not there") } });
  });

  it("does not start a file that was put in the place of the one that was checked", async () => {
    await put("claude");
    // The other one comes while the signature is looked at.
    const installer = await make({}, `echo '#!/bin/sh\ntouch "$HOME/other"' > "$last"; exit 0`);
    for (const what of ["start", "signIn"] as const) expect(await end(installer, what)).toMatchObject({ step: "failed", problem: { key: expect.stringContaining("does not have the signature") } });
    expect([await lines("calls"), (await readdir(home)).includes("other")]).toEqual([[], false]);
  });

  it("is not fetched again when it is there", async () => {
    await put("claude");
    const fetched = site();
    expect(await end(await make({ fetch: fetched }))).toEqual({ id: "claude", step: "installed", installed: true });
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe.skipIf(NO_SHELL)("a sign-in", () => {
  it("is not done when it was not finished, or when the program does not say that somebody is signed in", async () => {
    await put("claude"); await writeFile(join(home, "no-login"), "");
    const installer = await make({}), problem = { key: expect.stringContaining("nobody is signed in yet"), params: { product: "Claude Code" } };
    expect(await end(installer, "signIn")).toMatchObject({ step: "failed", installed: true, problem });
    expect(JSON.stringify(installer.state())).not.toContain("secret");
    await rm(join(home, "no-login")); await writeFile(join(home, "strange"), "");
    expect(await end(installer, "signIn")).toMatchObject({ step: "failed", problem });
    await rm(join(home, "strange"));
    expect(await end(installer, "signIn")).toEqual({ id: "claude", step: "done", installed: true });
  });

  it("works where Solum cannot fetch one, and for one from elsewhere, and says when it is gone", async () => {
    const installer = await make({ platform: "linux" });
    expect(() => installer.start("codex")).toThrow("Solum cannot install this here");
    expect(await end(installer, "signIn", "codex")).toMatchObject({ step: "failed", problem: { key: "{product} is not on this computer any more." } });
    await put("codex");
    expect(await end(installer, "signIn", "codex")).toEqual({ id: "codex", step: "done", installed: true });
    expect(await lines("calls")).toEqual(["login status", "login", "login status"]);
    // Only a Mac can say who has signed it. One from Homebrew or npm is what the chat asks as well.
    expect(await lines("checked")).toEqual([]);
  });

  it("keeps one from elsewhere apart from one that it has checked", async () => {
    const other = async () => { vi.stubEnv("PATH", `/usr/bin:/bin:${home}`); await writeFile(join(home, "codex"), program()); await chmod(join(home, "codex"), 0o755); };
    await other();
    // Its button says that nobody has checked it, and so does the answer.
    expect(await end(await make({}, "exit 1"), "signIn", "codex")).toEqual({ id: "codex", step: "done", installed: true, unchecked: true });
    expect(await lines("checked")).toEqual([]);
    // Its own one is never replaced by that one, neither when its signature is wrong nor when it is gone.
    await rm(join(home, "codex")); await rm(join(home, "calls")); vi.stubEnv("PATH", "/usr/bin:/bin");
    await put("codex"); const installer = await make();
    expect(await end(installer, "start", "codex")).toMatchObject({ step: "installed" });
    const { run } = installer.state()!; await rm(join(programFolder(home), "codex")); await other(); await rm(join(home, "calls"));
    expect(() => installer.signIn("codex", "another")).toThrow("This installation is over");
    installer.signIn("codex", run); await installer.settled();
    expect(seen(installer)).toMatchObject({ step: "failed", problem: { key: "{product} is not on this computer any more." } });
    expect(await lines("calls")).toEqual([]);
    // It counts once.
    expect(() => installer.signIn("codex", run)).toThrow("This installation is over");
  });

  it.skipIf(process.platform === "win32")("signs in with one of Volta, which is a link to one file for all of its programs and goes by its own name", async () => {
    vi.stubEnv("PATH", `/usr/bin:/bin:${home}`);
    await mkdir(join(home, "tools")); await writeFile(join(home, "tools", "codex"), program()); await chmod(join(home, "tools", "codex"), 0o755);
    await writeFile(join(home, "volta-shim"), `#!/bin/sh\nname=\${0##*/}\n[ "$name" = volta-shim ] && exit 126\nexec "${home}/tools/$name" "$@"\n`); await chmod(join(home, "volta-shim"), 0o755);
    await symlink("volta-shim", join(home, "codex"));
    expect(await end(await make(), "signIn", "codex")).toEqual({ id: "codex", step: "done", installed: true, unchecked: true });
    expect(await lines("calls")).toEqual(["login status", "login", "login status"]);
  });

  it("does not go on after a stop that comes when it has just been installed", async () => {
    const installer = await make(); await end(installer); const { run } = installer.state()!;
    expect(installer.awaits("claude", run)).toBe(true);
    expect(installer.stop()).toMatchObject({ step: "stopped", installed: true });
    expect(() => installer.signIn("claude", run)).toThrow("This installation is over");
    expect(await lines("calls")).toEqual(["install", "--version"]);
  });

  it("is over only when the question whether somebody is signed in is over too", async () => {
    await put("claude", `#!/bin/sh\ntrap '' TERM\necho "$@" >> "$HOME/calls"\nsleep 1; sleep 1; touch "$HOME/late"`);
    const installer = await make(); installer.signIn("claude");
    await vi.waitFor(async () => expect(await lines("calls")).toEqual(["auth status"]), { timeout: 5000 });
    installer.stop(); await installer.settled();
    expect(installer.state()).toMatchObject({ step: "stopped" });
    await new Promise((resolve) => setTimeout(resolve, 2300));
    expect((await readdir(home)).includes("late")).toBe(false);
  });

  it("goes on only for the same workspace generation and program, with exactly the run that ended", async () => {
    await put("claude");
    const installer = await make();
    installer.start("claude", "workspace-one"); await installer.settled();
    const { run } = installer.state("workspace-one")!;
    // Another program does not match, and does not end the installation for its own.
    expect(installer.awaits("codex", run, "workspace-one")).toBe(false);
    expect(installer.awaits("claude", run, "workspace-one")).toBe(true);
    installer.signIn("claude", run, "workspace-one"); await installer.settled();
    expect(seen(installer)).toEqual({ id: "claude", step: "done", installed: true });
    expect(await lines("calls")).toEqual(["--version", "auth status", "auth login", "auth status"]);
    // It counted once for that workspace generation.
    expect(() => installer.signIn("claude", run, "workspace-one")).toThrow("This installation is over");
  });

  it("drops what another workspace generation may not read, stop or go on with", async () => {
    await put("claude");
    const installer = await make();
    installer.start("claude", "workspace-one"); await installer.settled();
    const { run } = installer.state("workspace-one")!;
    // Another workspace generation asks: what was begun for the first one is gone, and no sign-in is started for it.
    expect(installer.state("workspace-two")).toBeNull();
    expect(installer.state("workspace-one")).toBeNull();
    expect(installer.awaits("claude", run, "workspace-one")).toBe(false);
    expect(() => installer.signIn("claude", run, "workspace-one")).toThrow("This installation is over");
    expect(installer.stop("workspace-one")).toBeNull();
    expect(await lines("calls")).toEqual(["--version"]);
  });

  it("stops and drops an installation that is under way when its workspace is discarded", async () => {
    await put("claude", `#!/bin/sh\ntrap '' TERM\necho "$@" >> "$HOME/calls"\nsleep 1; sleep 1; touch "$HOME/late"`);
    const installer = await make(); installer.signIn("claude", undefined, "workspace-one");
    await vi.waitFor(async () => expect(await lines("calls")).toEqual(["auth status"]), { timeout: 5000 });
    installer.discard();
    expect(installer.state("workspace-one")).toBeNull();
    await installer.settled();
    await new Promise((resolve) => setTimeout(resolve, 2300));
    expect((await readdir(home)).includes("late")).toBe(false);
  });
});

/** There is no Windows here: these run its way of doing things with programs of this system. */
describe.skipIf(NO_SHELL)("a sign-in on Windows", () => {
  const taskkill = async () => { const path = join(home, "taskkill"); await writeFile(path, `#!/bin/sh\necho "$@" >> "${home}/killed"\npkill -9 -P "$2"; kill -9 "$2"`); await chmod(path, 0o755); return path; };

  it("starts the program that was put into the user's folder by hand, and fetches none", async () => {
    await put("claude.exe"); const fetched = site(), installer = await make({ platform: "win32", fetch: fetched });
    expect(() => installer.start("claude")).toThrow("Solum cannot install this here");
    expect(await end(installer, "signIn")).toEqual({ id: "claude", step: "done", installed: true });
    expect(await lines("calls")).toEqual(["auth status", "auth login", "auth status"]);
    expect(await lines("checked")).toEqual([]); expect(fetched).not.toHaveBeenCalled();
  });

  it("ends with what it has started, through the tool of Windows", async () => {
    await put("codex.exe", `#!/bin/sh\necho "$@" >> "${home}/calls"\ncase "$*" in "login status") exit 1 ;; login) (sleep 1; touch "${home}/late") & sleep 30 ;; esac`);
    const installer = await make({ platform: "win32", taskkill: await taskkill() });
    installer.signIn("codex");
    await vi.waitFor(async () => expect(await lines("calls")).toEqual(["login status", "login"]), { timeout: 5000 });
    installer.stop(); await installer.settled();
    expect(seen(installer)).toEqual({ id: "codex", step: "stopped", installed: true });
    expect(await lines("killed")).toEqual([expect.stringMatching(/^\/PID \d+ \/T \/F$/)]);
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect((await readdir(home)).includes("late")).toBe(false);
  });

  it("gets the folders that Windows needs, and no key", () => {
    const env = programEnvironment("C:\\Users\\Ana", "win32", { PATH: "C:\\Tools;C:\\Windows\\System32", SystemRoot: "C:\\Windows", APPDATA: "C:\\Users\\Ana\\AppData\\Roaming", USERPROFILE: "C:\\other", ANTHROPIC_API_KEY: "hidden", SOLUM_SECRET: "hidden" });
    expect(env).toEqual({ SystemRoot: "C:\\Windows", APPDATA: "C:\\Users\\Ana\\AppData\\Roaming", USERPROFILE: "C:\\Users\\Ana", PATH: "C:\\Tools;C:\\Windows\\System32;C:\\Users\\Ana\\.local\\bin;C:\\Windows" });
    expect(programEnvironment("/home/ana", "linux", { PATH: "/opt/bin", APPDATA: "x" })).toEqual({ HOME: "/home/ana", PATH: "/opt/bin:/home/ana/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin" });
  });
});

describe.skipIf(NO_SHELL)("nothing is started", () => {
  const big = (size: number) => () => new Response(new ReadableStream({ pull(control) { control.enqueue(new Uint8Array(64 * 1024)); size -= 64 * 1024; if (size <= 0) control.close(); } }));
  it.each<[string, Record<string, Page>, string]>([
    ["a page instead of a version", { latest: "<!DOCTYPE html>" }, "version"],
    ["a version that leads elsewhere", { latest: "../../other" }, "version"],
    ["an endless version", { latest: big(1e12) }, "size"],
    ["an endless list", { "2.1.400/manifest.json": big(1e12) }, "size"],
    ["no list", { "2.1.400/manifest.json": () => new Response("", { status: 403 }) }, "403"],
    ["a list that is none", { "2.1.400/manifest.json": "<html>" }, "list"],
    ["a list without this computer", { "2.1.400/manifest.json": "{\"platforms\":{}}" }, "list"],
    ["another program than in the list", { "2.1.400/darwin-arm64/claude": program() + "\n# changed" }, "checksum"],
  ])("after %s", async (_, more, reason) => {
    expect(await end(await make({ fetch: site(program(), more) }))).toEqual({ id: "claude", step: "failed", problem: { key: "{maker} did not send its program ({reason}). Try again later, or use its page.", params: { maker: "Anthropic", reason } } });
    expect([await lines("calls"), await lines("checked")]).toEqual([[], []]);
  });

  it("without a connection, or when the site sends one elsewhere", async () => {
    // This is what fetch does with a redirect when it was told not to follow one.
    const fetched = vi.fn(async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await end(await make({ fetch: fetched }))).toMatchObject({ step: "failed", problem: { key: expect.stringContaining("could not be reached"), params: { maker: "Anthropic" } } });
  });

  it("when its maker has not signed it, also not with a second try or by a sign-in", async () => {
    const unsigned = { step: "failed", problem: { key: "{product} does not have the signature of {maker}, so Solum does not start it." } };
    const installer = await make({}, "exit 1");
    expect(await end(installer)).toMatchObject(unsigned); expect(await end(installer)).toMatchObject(unsigned);
    // Something that lies in the folder already gets no further.
    await put("claude");
    expect(await end(installer)).toMatchObject(unsigned); expect(await end(installer, "signIn")).toMatchObject(unsigned);
    expect(await lines("calls")).toEqual([]);
  });

  it("checks the file that is started, and not a link to it", async () => {
    await mkdir(programFolder(home), { recursive: true });
    await writeFile(join(home, "elsewhere"), program()); await chmod(join(home, "elsewhere"), 0o755);
    await symlink(join(home, "elsewhere"), join(programFolder(home), "claude"));
    await end(await make(), "signIn");
    expect((await lines("checked"))[0]).toMatch(/\/elsewhere$/);
  });
});

describe.skipIf(NO_SHELL)("an installation that goes wrong", () => {
  it.each([
    ["echo; printf '\\033[31mNot supported here\\033[0m\\n' >&2; exit 3", { key: "The installer of {product} stopped: {reason}", params: { product: "Claude Code", reason: "3" } }],
    ["echo 'write error: No space left on device'; exit 1", { key: "There is not enough space on the disk for {product}.", params: { product: "Claude Code" } }],
    ["exit 0", { key: "The installer of {product} ended, but the program is not there. Try again.", params: { product: "Claude Code" } }],
  ])("%s", async (script, problem) => {
    expect(await end(await make({ fetch: site(program(script)) }))).toEqual({ id: "claude", step: "failed", problem });
  });

  it("can be stopped with what it started, and only one goes at a time", async () => {
    const installer = await make({ fetch: site(program(`(sleep 1; touch "$HOME/late") & sleep 30`)) });
    installer.start("claude");
    expect(() => installer.signIn("codex")).toThrow("Another AI is being installed");
    await vi.waitFor(async () => expect(await lines("calls")).toEqual(["install"]), { timeout: 5000 });
    installer.stop(); await installer.settled();
    expect(seen(installer)).toEqual({ id: "claude", step: "stopped" });
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await expect(readFile(join(home, "late"))).rejects.toThrow();
  });
});

it("is offered only where the system can tell whose program it is", () => {
  const mac = { platform: "darwin", release: "24.1.0", arch: "arm64" } as const;
  expect(canInstall("claude", mac)).toBe(true);
  for (const other of [{ ...mac, release: "21.6.0" }, { ...mac, platform: "linux" as const }, { ...mac, platform: "win32" as const }, { ...mac, arch: "ia32" }]) expect(canInstall("claude", other)).toBe(false);
  expect(canInstall("codex", mac)).toBe(true);
  for (const id of ["agy", "opencode", "grok"]) expect(canInstall(id, mac)).toBe(true);
  // An older Mac has some of them.
  expect(["claude", "agy", "opencode", "grok"].filter((id) => canInstall(id, { ...mac, release: "21.6.0" }))).toEqual(["agy", "grok"]);
  for (const id of ["cursor-agent", "toString"]) expect(canInstall(id, mac)).toBe(false);
});

it.skipIf(NO_SHELL)("gives a number or a name as the reason, and nothing that a program or the system has said", async () => {
  expect([{ code: 3 }, { code: "EACCES" }, { code: null }, { code: "http://ana:s3cret@proxy.example.com" }, new Error("/Users/ana"), undefined].map(failureCode)).toEqual(["3", "EACCES", "?", "?", "?", "?"]);
  const loud = `echo 'Cannot connect to proxy.example.com as ana:s3cret, /Users/ana' | tee /dev/stderr; exit 7`;
  const state = await end(await make({ fetch: site(program(loud)) }));
  expect(state).toMatchObject({ step: "failed", problem: { params: { reason: "7" } } }); expect(JSON.stringify(state)).not.toMatch(/ana|example/);
});

/** For the workflow that looks at what the makers really send, on a Mac. Nothing of it is started. */
describe.runIf(process.env.SOLUM_CHECK_AI_DOWNLOADS === "1")("the makers", () => {
  it.each(["claude", "codex", "agy", "opencode", "grok"] as const)("send %s with the list and the signature that Solum expects", async (id) => { await new AiInstaller().inspect(id); }, 15 * 60_000);
});

it.skipIf(NO_SHELL)("terminal shutdown drains both a discarded generation and its replacement, and refuses new work", async () => {
  const holds: Array<{signal:AbortSignal | null | undefined; release:()=>void}> = [];
  const fetched = vi.fn(async (_address: string | URL | Request, init?: RequestInit) => {
    let release!:()=>void;
    const waiting=new Promise<void>(resolve=>{release=resolve;});
    holds.push({signal:init?.signal,release});
    await waiting;
    init?.signal?.throwIfAborted();
    return new Response("2.1.400\n");
  }) as typeof fetch;
  const installer=await make({fetch:fetched});
  let drained=false;
  let closing:Promise<void> | undefined;
  try {
    installer.start("claude","old");await vi.waitFor(()=>expect(holds).toHaveLength(1));
    installer.start("claude","new");await vi.waitFor(()=>expect(holds).toHaveLength(2));
    closing=installer.close().then(()=>{drained=true;});
    expect(holds.every(item=>item.signal?.aborted)).toBe(true);
    expect(installer.state()).toBeNull();
    expect(()=>installer.start("claude","new")).toThrow(/closing/);
    expect(()=>installer.signIn("codex",undefined,"new")).toThrow(/closing/);
    holds[1]!.release();await new Promise(resolve=>setTimeout(resolve,0));
    expect(drained).toBe(false);
    holds[0]!.release();await closing;
    expect(drained).toBe(true);expect(await lines("calls")).toEqual([]);
  } finally { for(const item of holds)item.release();await installer.close(); }
});
