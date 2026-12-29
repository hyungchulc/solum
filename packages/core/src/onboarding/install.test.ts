import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiInstaller, canInstall, INSTALLERS, programFolder, type InstallTools } from "./install.js";

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "solum-ai-")); vi.stubEnv("PATH", "/usr/bin:/bin"); vi.stubEnv("HOME", home); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

/** A program that puts itself into the user's folder, and is signed in once `login` has run. It writes down how it was started. */
const program = (install = "") => `#!/bin/sh
echo "$@" >> "$HOME/calls"; env >> "$HOME/environment"
case "$*" in
  install) ${install || `mkdir -p "$HOME/.local/bin" "$HOME/.local/share/claude/versions"; cp "$0" "$HOME/.local/share/claude/versions/2.1.400"; ln -sf "$HOME/.local/share/claude/versions/2.1.400" "$HOME/.local/bin/claude"`} ;;
  --version) echo 2.1.400 ;;
  "auth status"|"login status") [ -f "$HOME/strange" ] && exit 2; [ -f "$HOME/signed-in" ] && echo '{"loggedIn": true}' || { echo '{"loggedIn": false}'; exit 1; } ;;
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
async function end(installer: AiInstaller, what: "start" | "signIn" = "start", id: "claude" | "codex" = "claude") { installer[what](id); await installer.settled(); return installer.state(); }
const put = async (id: string, body = program()) => { await mkdir(programFolder(home), { recursive: true }); await writeFile(join(programFolder(home), id), body); await chmod(join(programFolder(home), id), 0o755); };

describe("an AI that is not on this computer", () => {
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

  it("is not fetched again when it is there", async () => {
    await put("claude");
    const fetched = site();
    expect(await end(await make({ fetch: fetched }))).toEqual({ id: "claude", step: "installed", installed: true });
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("a sign-in", () => {
  it("is not done when it was not finished, or when the program does not say that somebody is signed in", async () => {
    await put("claude"); await writeFile(join(home, "no-login"), "");
    const installer = await make(), problem = { key: expect.stringContaining("nobody is signed in yet"), params: { product: "Claude Code" } };
    expect(await end(installer, "signIn")).toMatchObject({ step: "failed", installed: true, problem });
    expect(JSON.stringify(installer.state())).not.toContain("secret");
    await rm(join(home, "no-login")); await writeFile(join(home, "strange"), "");
    expect(await end(installer, "signIn")).toMatchObject({ step: "failed", problem });
    await rm(join(home, "strange"));
    expect(await end(installer, "signIn")).toEqual({ id: "claude", step: "done", installed: true });
  });

  it("works for one that Solum cannot fetch, and says when it is gone", async () => {
    const installer = await make();
    expect(() => installer.start("codex")).toThrow("Solum cannot install this here");
    expect(await end(installer, "signIn", "codex")).toMatchObject({ step: "failed", problem: { key: "{product} is not on this computer any more." } });
    await put("codex");
    expect(await end(installer, "signIn", "codex")).toEqual({ id: "codex", step: "done", installed: true });
    expect(await lines("calls")).toEqual(["login status", "login", "login status"]);
    // Nobody has written down who signs it.
    expect(await lines("checked")).toEqual([]);
  });
});

describe("nothing is started", () => {
  const big = (size: number) => () => new Response(new ReadableStream({ pull(control) { control.enqueue(new Uint8Array(64 * 1024)); size -= 64 * 1024; if (size <= 0) control.close(); } }));
  it.each<[string, Record<string, Page>, string]>([
    ["a page instead of a version", { latest: "<!DOCTYPE html>" }, "version"],
    ["a version that leads elsewhere", { latest: "../../other" }, "version"],
    ["an endless version", { latest: big(1e12) }, "size"],
    ["an endless list", { "2.1.400/manifest.json": big(1e12) }, "size"],
    ["no list", { "2.1.400/manifest.json": () => new Response("", { status: 403 }) }, "403"],
    ["a list that is none", { "2.1.400/manifest.json": "<html>" }, "manifest"],
    ["a list without this computer", { "2.1.400/manifest.json": "{\"platforms\":{}}" }, "manifest"],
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

describe("an installation that goes wrong", () => {
  it.each([
    ["echo; printf '\\033[31mNot supported here\\033[0m\\n' >&2; exit 3", { key: "The installer of {product} stopped: {reason}", params: { product: "Claude Code", reason: "Not supported here" } }],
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
    expect(installer.state()).toEqual({ id: "claude", step: "stopped" });
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await expect(readFile(join(home, "late"))).rejects.toThrow();
  });
});

it("is offered only where the system can tell whose program it is", () => {
  const mac = { platform: "darwin", release: "24.1.0", arch: "arm64" } as const;
  expect(canInstall("claude", mac)).toBe(true);
  for (const other of [{ ...mac, release: "21.6.0" }, { ...mac, platform: "linux" as const }, { ...mac, platform: "win32" as const }, { ...mac, arch: "ia32" }]) expect(canInstall("claude", other)).toBe(false);
  for (const id of ["codex", "grok", "toString"]) expect(canInstall(id, mac)).toBe(false);
});
