import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiInstaller, canInstall, INSTALLERS, programFolder, type InstallTools } from "./install.js";

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "solum-ai-")); vi.stubEnv("PATH", "/usr/bin:/bin"); vi.stubEnv("HOME", home); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

/** A program that is signed in once `login` has run. It writes down how it was started. */
const PROGRAM = `#!/bin/sh
echo "$@" >> "$HOME/calls"
case "$*" in
  --version) echo 1.0 ;;
  "auth status"|"login status") [ -f "$HOME/signed-in" ] && echo '{"loggedIn": true}' || { echo '{"loggedIn": false}'; exit 1; } ;;
  "auth login"|login) echo "https://claude.ai/oauth?code=secret"; [ -f "$HOME/no-login" ] && exit 1; touch "$HOME/signed-in" ;;
esac`;
const installs = (id: string, program = PROGRAM) => `#!/bin/sh
env > "$HOME/environment"
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/${id}" <<'PROGRAM'
${program}
PROGRAM
chmod +x "$HOME/.local/bin/${id}"`;
const answer = (body: string, { status = 200, url = "" } = {}) => vi.fn(async () => Object.defineProperty(new Response(body, { status }), "url", { value: url })) as unknown as typeof fetch;
const make = (tools: Partial<InstallTools>) => new AiInstaller({ home, platform: "linux", ...tools });
const calls = async () => (await readFile(join(home, "calls"), "utf8").catch(() => "")).trim().split("\n");
async function end(installer: AiInstaller, id: "claude" | "codex" = "claude") { installer.start(id); await installer.settled(); return installer.state(); }

describe("an AI that is not on this computer", () => {
  it.each(["claude", "codex"] as const)("%s comes from its maker, and goes on to its own sign-in", async (id) => {
    vi.stubEnv("SOLUM_SECRET", "hidden"); vi.stubEnv("OPENAI_API_KEY", "hidden");
    const fetched = answer(installs(id));
    expect(await end(make({ fetch: fetched }), id)).toEqual({ id, step: "done", installed: true });
    expect(fetched).toHaveBeenCalledExactlyOnceWith(INSTALLERS[id].url, expect.anything());
    expect(await calls()).toEqual(["--version", ...(id === "claude" ? ["auth status", "auth login", "auth status"] : ["login status", "login", "login status"])]);
    const environment = await readFile(join(home, "environment"), "utf8");
    expect(environment).not.toContain("hidden");
    // Its folder is on the PATH already, so an installer has no reason to change the settings of a terminal.
    expect(environment).toMatch(new RegExp(`^PATH=.*${programFolder(home)}`, "m"));
    // solumd finds it from now on.
    expect(process.env.PATH).toContain(programFolder(home));
  });

  it("is not fetched again when it is there, and only signed in", async () => {
    await mkdir(programFolder(home), { recursive: true });
    await writeFile(join(programFolder(home), "claude"), PROGRAM); await chmod(join(programFolder(home), "claude"), 0o755);
    const fetched = answer("");
    expect(await end(make({ fetch: fetched }))).toEqual({ id: "claude", step: "done", installed: true });
    expect(fetched).not.toHaveBeenCalled();
    // Somebody who is signed in is not asked again.
    await end(make({ fetch: fetched }));
    expect((await calls()).filter((call) => call === "auth login")).toHaveLength(1);
  });

  it("says that nobody is signed in when the sign-in was not finished, and tries only that again", async () => {
    await writeFile(join(home, "no-login"), "");
    const fetched = answer(installs("claude")), installer = make({ fetch: fetched });
    expect(await end(installer)).toMatchObject({ step: "failed", installed: true, problem: { key: expect.stringContaining("nobody is signed in yet"), params: { product: "Claude Code" } } });
    expect(JSON.stringify(installer.state())).not.toContain("secret");
    await rm(join(home, "no-login"));
    expect(await end(installer)).toEqual({ id: "claude", step: "done", installed: true });
    expect(fetched).toHaveBeenCalledOnce();
  });
});

describe("an installer that is not run", () => {
  it.each([
    ["a page instead of a script", answer("<!DOCTYPE html>"), "did not send its installer"],
    ["an error", answer("#!/bin/sh", { status: 403 }), "did not send its installer"],
    ["another site", answer(installs("claude"), { url: "https://claude.ai.example.com/install.sh" }), "did not send its installer"],
    ["a site without encryption", answer(installs("claude"), { url: "http://claude.ai/install.sh" }), "did not send its installer"],
    ["no connection", vi.fn(async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch, "could not be reached"],
  ])("%s", async (_, fetched, text) => {
    expect(await end(make({ fetch: fetched }))).toMatchObject({ step: "failed", problem: { key: expect.stringContaining(text), params: { maker: "Anthropic" } } });
    expect(await calls()).toEqual([""]);
  });
});

describe("an installation that goes wrong", () => {
  it.each([
    ["echo; printf '\\033[31mNot supported here\\033[0m\\n' >&2; exit 3", { key: "The installer of {product} stopped: {reason}", params: { product: "Claude Code", reason: "Not supported here" } }],
    ["echo 'curl: write error: No space left on device'; exit 1", { key: "There is not enough space on the disk for {product}.", params: { product: "Claude Code" } }],
    ["exit 0", { key: "The installer of {product} ended, but the program is not there. Try again.", params: { product: "Claude Code" } }],
  ])("%s", async (script, problem) => {
    expect(await end(make({ fetch: answer("#!/bin/sh\n" + script) }))).toEqual({ id: "claude", step: "failed", problem });
  });

  it("can be stopped with everything that it started, and only one goes at a time", async () => {
    const installer = make({ fetch: answer(`#!/bin/sh\n(sleep 2; touch "$HOME/late") &\nsleep 30`) });
    installer.start("claude");
    expect(() => installer.start("codex")).toThrow("Another AI is being installed");
    await vi.waitFor(() => expect(installer.state()!.step).toBe("install"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    installer.stop(); await installer.settled();
    expect(installer.state()).toEqual({ id: "claude", step: "stopped" });
    await new Promise((resolve) => setTimeout(resolve, 2200));
    await expect(readFile(join(home, "late"))).rejects.toThrow();
  });

  it("does not start a program on a Mac that its maker has not signed", async () => {
    const codesign = join(home, "codesign");
    await writeFile(codesign, `#!/bin/sh\necho "$@" > "$HOME/checked"\n[ -f "$HOME/good" ]`); await chmod(codesign, 0o755);
    const mac = { fetch: answer(installs("claude")), platform: "darwin" as const, release: "24.1.0", codesign };
    expect(await end(make(mac))).toMatchObject({ step: "failed", problem: { key: expect.stringContaining("does not have the signature of {maker}") } });
    expect(await calls()).toEqual([""]);
    expect(await readFile(join(home, "checked"), "utf8")).toContain("Q6L2SF6YDW");
    await rm(join(home, ".local"), { recursive: true }); await writeFile(join(home, "good"), "");
    expect(await end(make({ ...mac, fetch: answer(installs("claude")) }))).toMatchObject({ step: "done" });
  });
});

it("is offered only where the maker's installer works, and only for programs on the list", () => {
  expect(canInstall("claude", { platform: "darwin", release: "22.0.0" })).toBe(true);
  expect(canInstall("claude", { platform: "darwin", release: "21.6.0" })).toBe(false);
  expect(canInstall("codex", { platform: "win32", release: "10.0" })).toBe(false);
  for (const id of ["grok", "ollama", "toString", "../claude"]) expect(canInstall(id, { platform: "darwin", release: "24.0.0" })).toBe(false);
  expect(() => make({ platform: "win32" }).start("claude")).toThrow("Solum cannot install this here");
});
