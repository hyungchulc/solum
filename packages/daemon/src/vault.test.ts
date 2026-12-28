import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { vaultFor } from "@solum/core";
import { afterEach, describe, expect, it } from "vitest";
import { createSolumServer } from "./app.js";
import { VaultRuntime } from "./vaultRuntime.js";

let workspaceDir = "";
let runtime: VaultRuntime | undefined;
let server: http.Server | undefined;

afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server!.close(resolve));
  await runtime?.stop();
  if (workspaceDir) vaultFor(workspaceDir).forget();
  if (workspaceDir) rmSync(workspaceDir, { recursive: true, force: true });
  server = undefined;
  runtime = undefined;
});

async function start() {
  runtime = await VaultRuntime.open({ workspaceDir, port: 0 });
  server = createSolumServer(runtime.ctx as never, runtime);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
}

async function restart() {
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server!.close(resolve));
  await runtime?.stop();
  await start();
}

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${runtime!.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

describe("encrypted vault daemon", () => {
  it("turns the vault on, locks it, and opens it again after a restart", async () => {
    workspaceDir = mkdtempSync(path.join(os.tmpdir(), "solum-vault-daemon-"));
    await start();
    expect((await call("GET", "/api/vault")).data).toMatchObject({ enabled: false, locked: false });

    const record = (await call("POST", "/api/records", { type: "note", title: "Vault note", provenance: "user_direct" })).data.record;
    const upload = await call("POST", "/api/upload", {
      recordId: record.id, name: "picture.png", mimeType: "image/png", contentBase64: PNG.toString("base64"),
    });
    expect(upload.status, JSON.stringify(upload.data)).toBeLessThan(300);
    const attachment = upload.data.attachment ?? upload.data;

    expect((await call("POST", "/api/vault/enable", { passphrase: "short" })).status).toBe(400);
    const enabled = await call("POST", "/api/vault/enable", { passphrase: "correct horse" });
    expect(enabled.status, JSON.stringify(enabled.data)).toBe(200);
    expect(enabled.data).toMatchObject({ enabled: true, locked: false });
    const stored = readdirSync(path.join(workspaceDir, "uploads")).map((name) => readFileSync(path.join(workspaceDir, "uploads", name)));
    expect(stored[0]!.subarray(0, 8).toString("latin1")).toBe("SOLUMVAU");

    const image = await call("GET", `/api/attachments/${attachment.id}/image`);
    expect(image.status, JSON.stringify(image.data)).toBe(200);
    expect(image.data.dataUrl).toBe(`data:image/png;base64,${PNG.toString("base64")}`);

    expect((await call("POST", "/api/vault/lock")).status).toBe(200);
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    expect((await call("GET", "/api/bootstrap")).status).toBe(423);
    expect((await call("GET", "/api/vault")).data).toMatchObject({ enabled: true, locked: true, databaseSealed: true });
    expect((await call("POST", "/api/vault/unlock", { passphrase: "wrong passphrase" })).status).toBe(401);
    expect((await call("GET", "/api/bootstrap")).status).toBe(423);

    const unlocked = await call("POST", "/api/vault/unlock", { passphrase: "correct horse" });
    expect(unlocked.status, JSON.stringify(unlocked.data)).toBe(200);
    const boot = await call("GET", "/api/bootstrap");
    expect(boot.status).toBe(200);
    expect(boot.data.records.map((item: { title: string }) => item.title)).toContain("Vault note");

    await restart();
    expect(runtime!.locked).toBe(true);
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    expect((await call("POST", "/api/vault/unlock", { passphrase: "correct horse" })).status).toBe(200);
    expect((await call("GET", `/api/attachments/${attachment.id}/image`)).data.dataUrl).toContain("data:image/png;base64,");

    expect((await call("POST", "/api/vault/disable", { passphrase: "correct horse" })).status).toBe(200);
    const plain = readdirSync(path.join(workspaceDir, "uploads")).map((name) => readFileSync(path.join(workspaceDir, "uploads", name)));
    expect(plain[0]!.equals(PNG)).toBe(true);
  });

  it("refuses vault changes from another website", async () => {
    workspaceDir = mkdtempSync(path.join(os.tmpdir(), "solum-vault-daemon-"));
    await start();
    const response = await fetch(`http://127.0.0.1:${runtime!.port}/api/vault`, { headers: { Origin: "https://example.com" } });
    expect(response.status).toBe(403);
  });
});
