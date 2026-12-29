import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkedSource, SkillSources, type SkillSource } from "./skillSources.js";

/** What GitHub says of one repository, by https://docs.github.com/en/rest/git/trees and /rest/commits. */
type Item = { mode?: string; content?: string; size?: number };
let server: http.Server, asked: { url: string; accept?: string; agent?: string; auth?: string }[], repo: Record<string, Item>, refs: Record<string, string>, change: (url: string, res: http.ServerResponse) => boolean, sources: SkillSources, dir: string;
const COMMIT = "a".repeat(40), OLD = "b".repeat(40), sha1 = (text: string) => createHash("sha1").update(text).digest("hex");
const blob = (text = "") => sha1(`blob ${Buffer.byteLength(text)}\0${text}`), treeOf = (path: string) => (path ? sha1(`tree ${path}`) : COMMIT);
const md = "---\nname: pdf\ndescription: Reads PDF files.\n---\nRead it.\n";

function tree(base: string, all: boolean) {
  const under = Object.keys(repo).filter((path) => !base || path.startsWith(`${base}/`)).map((path) => (base ? path.slice(base.length + 1) : path)), folders = new Set(under.flatMap((path) => path.split("/").slice(0, -1).map((_, n) => path.split("/").slice(0, n + 1).join("/"))));
  const full = (path: string) => (base ? `${base}/${path}` : path);
  return [...[...folders].map((path) => ({ path, mode: "040000", type: "tree", sha: treeOf(full(path)) })), ...under.map((path) => { const { mode = "100644", content = "", size } = repo[full(path)]!; return { path, mode, type: mode === "160000" ? "commit" : "blob", sha: blob(content), size: size ?? Buffer.byteLength(content) }; })].filter(({ path }) => all || !path.includes("/"));
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-skill-sources-"));
  asked = []; change = () => false; refs = { HEAD: COMMIT, main: COMMIT, "feature/x": OLD, [OLD]: OLD };
  repo = { "README.md": { content: "hi" }, "skills/pdf/SKILL.md": { content: md }, "skills/pdf/scripts/읽기 1.py": { content: "print(1)", mode: "100755" }, "skills/web/SKILL.md": { content: md.replace("pdf", "web") }, "skills/web/.DS_Store": { content: "x" } };
  server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url!);
    asked.push({ url, accept: req.headers.accept, agent: req.headers["user-agent"], auth: req.headers.authorization });
    if (change(url, res)) return;
    const [, ref] = /^\/repos\/me\/tools\/commits\/(.+)$/.exec(url) ?? [], [, sha, all] = /^\/repos\/me\/tools\/git\/trees\/(\w+)(\?recursive=1)?$/.exec(url) ?? [], [, commit, path] = /^\/me\/tools\/(\w{40})\/(.+)$/.exec(url) ?? [];
    if (ref) return void (refs[ref] ? res.end(refs[ref]) : res.writeHead(422).end());
    if (sha) return void res.end(JSON.stringify({ truncated: false, tree: tree(["", "skills", "skills/pdf", "skills/web"].find((one) => treeOf(one) === sha || (!one && sha === OLD))!, !!all) }));
    if (commit && repo[path!]) return void res.end(repo[path!]!.content);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const place = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sources = new SkillSources(dir, { api: place, raw: place });
});
afterEach(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
const pdf: SkillSource = { type: "github", ref: "me/tools", path: "skills/pdf", commit: COMMIT };

it("lists the skills of a repository, and reads one of them exactly as the commit has it", async () => {
  expect(await sources.find("https://github.com/me/tools")).toEqual({ source: { type: "github", ref: "me/tools", path: "", commit: COMMIT }, paths: ["skills/pdf", "skills/web"] });
  expect(asked.map(({ url }) => url)).toEqual(["/repos/me/tools/commits/HEAD", `/repos/me/tools/git/trees/${COMMIT}?recursive=1`]);
  const { source, files } = await sources.read(pdf);
  expect([source, files.map(({ path, executable, content }) => [path, executable, content.toString()])]).toEqual([pdf, [["SKILL.md", false, md], ["scripts/읽기 1.py", true, "print(1)"]]]);
  // The list of files is there already.
  expect(asked.slice(2).map(({ url }) => url).sort()).toEqual([`/me/tools/${COMMIT}/skills/pdf/SKILL.md`, `/me/tools/${COMMIT}/skills/pdf/scripts/읽기 1.py`]);
  expect(asked.every(({ agent, auth }) => agent === "solum" && auth === undefined)).toBe(true);
});

it("takes the ways in which people paste an address", async () => {
  const branch = (name: string, commit = COMMIT) => ({ type: "github", ref: "me/tools", path: "skills/pdf", commit, branch: name });
  for (const [text, source] of [
    ["github.com/me/tools/tree/main/skills/pdf/", branch("main")], ["https://github.com/me/tools/blob/main/skills/pdf/SKILL.md?plain=1#L3", branch("main")],
    ["https://raw.githubusercontent.com/me/tools/refs/heads/main/skills/pdf/SKILL.md", branch("main")], ["https://github.com/me/tools/tree/feature/x/skills/pdf", branch("feature/x", OLD)], [`https://github.com/me/tools/tree/${OLD}/skills/pdf`, branch(OLD, OLD)],
  ] as const) expect(await sources.find(text), text).toEqual({ source, paths: ["skills/pdf"] });
  expect((await sources.find("https://github.com/me/tools.git")).paths).toHaveLength(2);
  for (const bad of ["https://github.com/me/tools/issues/1", "https://github.com/me", "https://github.com/../x", "https://github.com/me/tools/tree/main/%2e%2e%2f/x"]) await expect(sources.find(bad), bad).rejects.toThrow("leads to no folder");
  for (const bad of ["", "pdf", "https://example.com/SKILL.md", "me/tools"]) await expect(sources.find(bad), bad).rejects.toThrow("Paste an address on GitHub");
  await expect(sources.find("https://github.com/me/none")).rejects.toThrow("GitHub shows no repository me/none");
  await expect(sources.find("https://github.com/me/tools/tree/main/skills/none")).rejects.toThrow("There is no SKILL.md in this folder.");
  sources = new SkillSources(dir, sources["places"]);
  await expect(sources.find("https://github.com/me/tools/tree/main/skills/none")).rejects.toThrow("There is no folder at me/tools/skills/none");
  // A name that looks like another one is not offered.
  repo["skills/\u202efdp/SKILL.md"] = { content: md }; expect((await sources.find("https://github.com/me/tools")).paths).toEqual(["skills/pdf", "skills/web"]);
  delete repo["skills/pdf/SKILL.md"]; sources = new SkillSources(dir, sources["places"]); await expect(sources.find("https://github.com/me/tools/tree/main/skills/pdf")).rejects.toThrow("There is no SKILL.md");
});

it("refuses what is not what the commit has, and what it cannot take", async () => {
  const fails = async (words: string) => { sources = new SkillSources(dir, sources["places"]); await expect(sources.read(pdf)).rejects.toThrow(words); };
  change = (url, res) => url.endsWith("SKILL.md") && !!res.end(md.replace("Read", "Send"));
  await fails("another content for SKILL.md");
  change = (url, res) => url.endsWith("SKILL.md") && !!res.end("x".repeat(10_000)); await fails("more than Solum takes");
  change = (url, res) => url.includes("trees") && !!res.end("<html>"); await fails("no answer that Solum can read");
  change = (url, res) => url.includes("trees") && !!res.end(JSON.stringify({ tree: [{ path: "a", sha: "../x" }] })); await fails("no answer that Solum can read");
  change = (url, res) => url.includes("recursive") && !!res.end(JSON.stringify({ tree: [], truncated: true })); await fails("too large to look through");
  // Another address is never followed.
  change = (_, res) => !!res.writeHead(302, { Location: "http://127.0.0.1:1/" }).end(); await fails("error 302");
  change = (_, res) => !!res.writeHead(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) }).end(); await fails("Try it again in 10 minutes.");
  change = () => false;
  const links: [Item, string][] = [[{ mode: "120000", content: "/etc/passwd" }, "There is a link"], [{ mode: "160000" }, "no file"], [{ size: 20_000_000 }, "larger than 10 MB"], [{ content: "version https://git-lfs.github.com/spec/v1\noid x" }, "Git LFS"]];
  for (const [item, words] of links) { repo["skills/pdf/x"] = item; await fails(words); }
  delete repo["skills/pdf/x"]; repo["skills/pdf/skill.md"] = {}; await fails("would not be the same on every computer");
});

it("finds the newest commit of the branch when it is asked without one, and can be stopped", async () => {
  refs.main = OLD;
  expect((await sources.read({ ...pdf, commit: undefined, branch: "main" })).source.commit).toBe(OLD);
  await expect(sources.read({ ...pdf, commit: undefined, branch: "gone" })).rejects.toThrow("not this branch");
  const stop = new AbortController(); change = () => { stop.abort(new Error("Stopped")); return true; };
  await expect(new SkillSources(dir, sources["places"]).find("https://github.com/me/tools", stop.signal)).rejects.toThrow("Stopped");
});

it("finds the skills in a folder of this computer", async () => {
  const put = (path: string, text = md) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), text); };
  put("s/a/SKILL.md"); put("s/b/c/SKILL.md"); put("s/node_modules/x/SKILL.md"); put("s/.git/x/SKILL.md"); symlinkSync("/", join(dir, "s", "all"));
  expect(await sources.find(` ${join(dir, "s")}/ `)).toEqual({ source: { type: "folder", ref: join(dir, "s"), path: "" }, paths: ["a", "b/c"] });
  expect(await sources.find("~/s/a/SKILL.md")).toEqual({ source: { type: "folder", ref: join(dir, "s", "a"), path: "" }, paths: [""] });
  expect((await sources.read({ type: "folder", ref: join(dir, "s"), path: "b/c" })).files.map(({ path }) => path)).toEqual(["SKILL.md"]);
  await expect(sources.find(join(dir, "none"))).rejects.toThrow("There is no folder at"); expect(asked).toEqual([]);
});

it("takes back only a source that it could have given", () => {
  expect(checkedSource({ ...pdf, branch: "main" })).toEqual({ ...pdf, branch: "main" });
  for (const bad of [{ commit: undefined }, { commit: "main" }, { ref: "me" }, { ref: "me/.." }, { path: "../x" }, { path: "a//b" }, { branch: "../../../x" }, { type: "folder", ref: "x" }]) expect(() => checkedSource({ ...pdf, ...bad } as SkillSource), JSON.stringify(bad)).toThrow();
});
