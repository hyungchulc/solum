import { existsSync, readdirSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { DESKTOP } from "./desktop.js";

const before = { ...DESKTOP };
let dir: string, downloads: string, ctx: SolumContext, server: http.Server;
/** What the program that opens things was asked for. */
const asked = () => existsSync(path.join(dir, "asked")) ? readFileSync(path.join(dir, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-desktop-")); downloads = path.join(dir, "Downloads");
  const open = path.join(dir, "open");
  await writeFile(open, `#!${process.execPath}\nrequire("fs").appendFileSync(${JSON.stringify(path.join(dir, "asked"))}, JSON.stringify(process.argv.slice(2)) + "\\n");`); await chmod(open, 0o755);
  Object.assign(DESKTOP, { open, downloads: () => downloads, show: (file: string) => ["-R", file] });
  ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  Object.assign(DESKTOP, before); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close();
  await rm(dir, { recursive: true, force: true });
});
async function call(what: "link" | "download", body: object, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const reply = await fetch(`http://127.0.0.1:${ctx.port}/api/desktop/${what}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: reply.status, data: await reply.json() as any };
}
const base64 = (text: string) => Buffer.from(text).toString("base64");

it.skipIf(process.platform === "win32")("opens web pages and mail addresses, and nothing else", async () => {
  for (const url of ["https://example.com/a?b=1&c=$(id)#d", "http://127.0.0.1:3000/", "mailto:kim@example.com"]) expect((await call("link", { url })).status).toBe(200);
  expect(asked()).toEqual([["https://example.com/a?b=1&c=$(id)#d"], ["http://127.0.0.1:3000/"], ["mailto:kim@example.com"]]);
  for (const url of ["file:///etc/passwd", "/Applications/Calculator.app", "-a Calculator", "javascript:alert(1)", "x-apple.systempreferences:", "https://me:secret@example.com/", ""]) expect((await call("link", { url })).status, url).toBe(400);
  // Another website cannot send that header, and a request without it starts nothing.
  expect((await call("link", { url: "https://example.com" }, {})).status).toBe(403);
  expect(asked()).toHaveLength(3);
});

it.skipIf(process.platform === "win32")("saves a file in the downloads, replaces none, and shows it", async () => {
  expect((await call("download", { name: "회의.txt".normalize("NFD"), contentBase64: base64("하나") })).data).toEqual({ name: "회의.txt" });
  expect((await call("download", { name: "회의.txt", contentBase64: base64("둘") })).data).toEqual({ name: "회의 2.txt" });
  expect([readFileSync(path.join(downloads, "회의.txt"), "utf8"), readFileSync(path.join(downloads, "회의 2.txt"), "utf8")]).toEqual(["하나", "둘"]);
  expect((await stat(path.join(downloads, "회의.txt"))).mode & 0o777).toBe(0o600);
  expect(asked()).toEqual([["-R", path.join(downloads, "회의.txt")], ["-R", path.join(downloads, "회의 2.txt")]]);
});

it("never leaves the folder of downloads", async () => {
  for (const [name, saved] of [["../../a.txt", "-..-a.txt"], ["/etc/b", "-etc-b"], [".zshrc", "zshrc"], ["c\u202Etxt.exe", "c-txt.exe"]]) expect((await call("download", { name, contentBase64: "" })).data, name).toEqual({ name: saved });
  for (const name of ["", "..", " . ", "x".repeat(201)]) expect((await call("download", { name, contentBase64: "" })).status, name).toBe(400);
  expect(readdirSync(dir).sort()).toEqual(expect.not.arrayContaining(["a.txt"])); expect(readdirSync(downloads)).toHaveLength(4);
});

it("says why when it cannot save", async () => {
  await mkdir(dir, { recursive: true }); await writeFile(downloads, "a file");
  const { status, data } = await call("download", { name: "a.txt", contentBase64: "" });
  expect(status).not.toBe(200); expect(data.text).toMatchObject({ key: "Solum could not save {name} in your downloads: {reason}", params: { name: "a.txt" } });
});
