/** A small Chrome DevTools Protocol client over Node's own WebSocket, for scripts/check-layout.mjs (#948). */
import { spawn } from "node:child_process";
import { createServer } from "node:net";

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export async function waitFor(work, { timeout = 30_000, every = 150, label = "condition" } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      const value = await work();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error;
    }
    await sleep(every);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${label}: ${String(last)}`);
}

export class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.events = new Map(); }
  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject; });
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const waiting = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) waiting.reject(new Error(JSON.stringify(message.error)));
        else waiting.resolve(message.result);
      } else {
        for (const listener of this.events.get(message.method) ?? []) listener(message.params);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, listener) {
    if (!this.events.has(method)) this.events.set(method, []);
    this.events.get(method).push(listener);
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "page evaluation failed");
    }
    return result.result.value;
  }
  close() { this.ws?.close(); }
}

/** Chrome paths this repository has seen: GitHub's Linux runner and a local Chromium build. */
export function findChrome() {
  const fromEnv = process.env.CHROME_PATH || process.env.CHROME;
  const candidates = [fromEnv, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean);
  return candidates.find(candidate => {
    try { return spawnSyncOk(candidate); } catch { return false; }
  });
}
import { execFileSync } from "node:child_process";
function spawnSyncOk(binary) {
  try { execFileSync(binary, ["--version"], { stdio: "ignore", timeout: 5000 }); return true; } catch { return false; }
}

export async function launchChrome(executable, { port, userDataDir, log = () => {} }) {
  const args = [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--hide-scrollbars", "--force-device-scale-factor=1", "--disable-extensions",
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, "about:blank",
  ];
  const child = spawn(executable, args, { env: process.env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.on("exit", code => log(`chrome exited ${code}`));
  const page = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!response.ok) return undefined;
    const targets = await response.json();
    return targets.find(target => target.type === "page");
  }, { timeout: 20_000, label: "Chrome DevTools endpoint" }).catch(error => { throw new Error(`${error.message}\n${stderr.slice(-1500)}`); });
  return { child, page, stderr: () => stderr };
}
