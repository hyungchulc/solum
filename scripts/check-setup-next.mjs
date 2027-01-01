#!/usr/bin/env node
/**
 * A real-browser check for Setup's Next button (#935): one press on Next shows the second page and saves nothing,
 * the same with a double press, with Enter and with the space bar on the button; a workspace set up with the old
 * fault gets the one-time line on the Dashboard, once, and a new one never.
 *
 *   pnpm --filter @solum/core build
 *   pnpm --filter @solum/daemon build
 *   pnpm exec playwright install chromium webkit
 *   node scripts/check-setup-next.mjs                       # Chromium and WebKit
 *   node scripts/check-setup-next.mjs --browsers chromium   # one engine
 *
 * It starts the built solumd on a temporary workspace and Vite's dev server, and drives the real app with Playwright.
 * A jsdom test cannot see the fault: the browser carries out the click after React has changed the button.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm, access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";

const repo = path.resolve(import.meta.dirname, "..");
const DAEMON_PORT = 47821, APP_URL = "http://127.0.0.1:1420/";

function option(name, fallback) {
  const index = process.argv.indexOf("--" + name);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith("--") ? next : true;
}
const verbose = !!option("verbose", false), keep = !!option("keep", false);
const engines = String(option("browsers", "chromium,webkit")).split(",").map(x => x.trim()).filter(Boolean);
const enginesOf = { chromium, webkit };

async function exists(file, mode = fsConstants.R_OK) { try { await access(file, mode); return true; } catch { return false; } }
async function alive(url) { try { const response = await fetch(url); return response.ok; } catch { return false; } }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(work, { timeout = 30_000, every = 100, label = "condition" } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try { const value = await work(); if (value) return value; last = value; } catch (error) { last = error; }
    await sleep(every);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${label}: ${String(last)}`);
}

const temp = await mkdtemp(path.join(os.tmpdir(), "solum-setup-next-"));
const home = path.join(temp, "home"), workspaceDir = path.join(temp, "workspace");
const log = (...parts) => { if (verbose) console.log(...parts); };
const children = [];
const stop = command => { try { command.kill("SIGTERM"); } catch { /* already gone */ } };
function spawnLogged(command, args, options, name) {
  const child = spawn(command, args, options);
  child.stderr?.on("data", chunk => { if (verbose) process.stderr.write(`[${name}] ${chunk}`); });
  child.stdout?.on("data", chunk => { if (verbose) process.stdout.write(`[${name}] ${chunk}`); });
  children.push(child);
  return child;
}

let failed = false;
let browser;
try {
  if (!(await exists(path.join(repo, "packages/daemon/dist/server.js")))) {
    throw new Error("packages/daemon/dist/server.js is missing. Run `pnpm build` (or build @solum/core and @solum/daemon) first.");
  }
  if (!(await exists(path.join(repo, "apps/desktop/node_modules/.bin/vite"), fsConstants.X_OK))) {
    throw new Error("apps/desktop/node_modules/.bin/vite is missing. Run `pnpm install` first.");
  }
  if (await alive(`http://127.0.0.1:${DAEMON_PORT}/health`)) throw new Error(`Port ${DAEMON_PORT} is already answering; stop the other solumd first.`);
  if (await alive(APP_URL)) throw new Error(`Port 1420 is already answering; stop the other Vite server first.`);

  const daemon = spawnLogged(process.execPath, [path.join(repo, "packages/daemon/dist/server.js")], {
    cwd: repo,
    env: { ...process.env, HOME: home, USERPROFILE: home, SOLUM_WORKSPACE_DIR: workspaceDir, SOLUM_PORT: String(DAEMON_PORT) },
    stdio: ["ignore", "ignore", "pipe"],
  }, "solumd");
  const vite = spawnLogged(path.join(repo, "apps/desktop/node_modules/.bin/vite"), ["--port", "1420", "--host", "127.0.0.1"], {
    cwd: path.join(repo, "apps/desktop"), env: { ...process.env, TMPDIR: os.tmpdir() }, stdio: ["ignore", "ignore", "pipe"],
  }, "vite");
  await waitFor(() => alive(`http://127.0.0.1:${DAEMON_PORT}/health`), { timeout: 40_000, label: "solumd health" });
  await waitFor(() => alive(APP_URL), { timeout: 40_000, label: "Vite dev server" });

  const bootstrap = await (await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/bootstrap`)).json();
  const workspaceKey = bootstrap.workspaceKey;
  const headers = { "Content-Type": "application/json", "X-Solum-Workspace": workspaceKey, "X-Solum-Request": "1" };
  const patchSettings = async patch => {
    const response = await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/settings`, { method: "PATCH", headers, body: JSON.stringify(patch) });
    if (!response.ok) throw new Error(`settings PATCH failed: ${response.status} ${await response.text()}`);
  };
  const stateNow = async () => (await (await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/bootstrap`, { headers })).json());

  const memoryName = state => {
    const active = state.memoryStatuses.find(status => status.kind === state.activeMemorySystem);
    return active?.name ?? (state.activeMemorySystem === "llm-wiki" ? "LLM Wiki" : "Memory Forest");
  };

  const failures = [];
  const check = (condition, message) => { if (!condition) failures.push(message); };

  for (const engine of engines) {
    const launch = enginesOf[engine];
    if (!launch) throw new Error(`Unknown browser ${engine}. Use chromium or webkit.`);
    log(`=== ${engine}`);
    browser = await launch.launch(engine === "chromium" ? { headless: true, args: ["--no-sandbox"] } : { headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" });
    const page = await context.newPage();
    const writes = [];
    page.on("request", request => {
      if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return;
      try { const url = new URL(request.url()); if (url.pathname.startsWith("/api/")) writes.push(`${request.method()} ${url.pathname}`); } catch { /* not a URL */ }
    });
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(String(error)));

    const firstPage = async () => {
      await patchSettings({ general: { onboardingCompleted: false, memoryChoiceOffered: false } });
      await page.goto(APP_URL, { waitUntil: "load" });
      await page.locator(".setup-frame").waitFor({ timeout: 25_000 });
      await page.getByRole("heading", { name: "Models and agents" }).waitFor();
      const next = page.getByRole("button", { name: "Next" });
      await waitFor(() => next.isEnabled(), { timeout: 15_000, label: "Next enabled" });
      await page.waitForTimeout(150);
      writes.length = 0;
    };
    const secondPageShown = async label => {
      await page.getByRole("heading", { name: "Workspace & Memory" }).waitFor({ timeout: 5_000 });
      await page.getByRole("button", { name: "Finish setup" }).waitFor({ timeout: 5_000 });
      await page.waitForTimeout(900); // longer than the 205 ms a submit of the old button took
      check(await page.getByRole("heading", { name: "Workspace & Memory" }).isVisible(), `${engine}/${label}: second page is not shown`);
      check(await page.locator(".first-screen").count() === 0, `${engine}/${label}: Setup closed and the Dashboard is on the screen`);
      check(writes.length === 0, `${engine}/${label}: a request saved something: ${writes.join(", ")}`);
      const state = await stateNow();
      check(state.settings.general.onboardingCompleted === false, `${engine}/${label}: onboardingCompleted became true`);
    };

    // 1. One press on Next shows the second page, and nothing is saved.
    await firstPage();
    await page.getByRole("button", { name: "Next" }).click();
    await secondPageShown("single press");
    const nameField = page.getByLabel("Assistant name");
    check(await nameField.isVisible(), `${engine}/single press: Assistant name is not shown`);
    check(await nameField.isEnabled(), `${engine}/single press: Assistant name is disabled`);
    check(await page.getByRole("button", { name: "Finish setup" }).isVisible(), `${engine}/single press: Finish setup is not shown`);

    // 2. A double press on Next stays on the second page: the second press must not finish Setup.
    await firstPage();
    const box = await page.getByRole("button", { name: "Next" }).boundingBox();
    if (!box) throw new Error(`${engine}: Next has no box`);
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await secondPageShown("double press");

    // 3. Enter on Next goes to the second page and saves nothing. A repeated Enter must not finish either.
    await firstPage();
    await page.getByRole("button", { name: "Next" }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await secondPageShown("Enter");

    // CI has no signed-in AI. Exercise Enter on a real model tile without depending on the host's accounts.
    const bootstrapPath = url => url.pathname === "/api/bootstrap";
    const offerLocalModel = async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.models = [...json.models.filter(model => model.id !== "apple-intelligence"),
        { id: "apple-intelligence", name: "Apple Intelligence", kind: "local", available: true, note: "" }];
      await route.fulfill({ response, json });
    };
    await page.route(bootstrapPath, offerLocalModel);
    try {
      await firstPage();
      const field = page.getByRole("radio", { name: /Apple Intelligence/ });
      await field.focus({ timeout: 5_000 });
      await page.keyboard.press("Enter");
      await secondPageShown("Enter in a field");
    } finally {
      await page.unroute(bootstrapPath, offerLocalModel);
    }

    // 4. The space bar on Next goes there too, and a second press saves nothing.
    await firstPage();
    await page.getByRole("button", { name: "Next" }).focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Space");
    await secondPageShown("Space");

    // 5. An explicit press of Finish setup on the second page finishes Setup, and that new workspace never gets the line.
    const finish = page.getByRole("button", { name: "Finish setup" });
    await waitFor(() => finish.isEnabled(), { timeout: 5_000, label: "Finish setup enabled" });
    await finish.click();
    await page.locator(".first-screen").waitFor({ timeout: 20_000 });
    const completed = await stateNow();
    check(completed.settings.general.onboardingCompleted === true, `${engine}/finish: onboardingCompleted is not true`);
    check(completed.settings.general.memoryChoiceOffered === true, `${engine}/finish: memoryChoiceOffered is not true`);
    await page.waitForTimeout(300);
    check(await page.getByText("You have not chosen a memory yet.").count() === 0, `${engine}/finish: a new workspace shows the memory line`);
    await page.reload({ waitUntil: "load" });
    await page.locator(".first-screen").waitFor({ timeout: 20_000 });
    check(await page.getByText("You have not chosen a memory yet.").count() === 0, `${engine}/finish: the memory line came back after a reload`);

    // 6. A workspace set up with the old fault gets the line once, with what is in use now.
    await patchSettings({ general: { onboardingCompleted: true, memoryChoiceOffered: false } });
    await page.reload({ waitUntil: "load" });
    await page.locator(".first-screen").waitFor({ timeout: 20_000 });
    const line = page.getByText("You have not chosen a memory yet.");
    await line.waitFor({ timeout: 10_000 });
    const current = memoryName(await stateNow());
    check(await page.getByText(`${current} is in use now.`).isVisible(), `${engine}/old fault: it does not say that ${current} is in use now`);
    check(await page.getByRole("region", { name: "Choose a memory" }).count() === 1, `${engine}/old fault: the line is shown more than once`);

    // Its button opens Setup on the second page, not the first.
    await page.getByRole("button", { name: "Choose a memory" }).click();
    await page.locator("dialog.setup-dialog[open]").waitFor({ timeout: 10_000 });
    check(await page.getByRole("heading", { name: "Workspace & Memory" }).isVisible(), `${engine}/old fault: Choose a memory does not open the second page`);
    check(await page.getByText("2 of 2").isVisible(), `${engine}/old fault: Setup does not say 2 of 2`);
    await page.getByRole("button", { name: "Close" }).click();
    await page.locator("dialog.setup-dialog[open]").waitFor({ state: "detached", timeout: 5_000 }).catch(() => undefined);
    await line.waitFor({ timeout: 5_000 });

    // Closing it for good takes it away, and it stays away after a reload.
    await page.getByRole("button", { name: "Do not show this again" }).click();
    await line.waitFor({ state: "detached", timeout: 10_000 });
    const closed = await stateNow();
    check(closed.settings.general.memoryChoiceOffered === true, `${engine}/old fault: closing the line did not record it`);
    await page.reload({ waitUntil: "load" });
    await page.locator(".first-screen").waitFor({ timeout: 20_000 });
    check(await page.getByText("You have not chosen a memory yet.").count() === 0, `${engine}/old fault: the line came back after it was closed for good`);

    // Opening the second page from the line and finishing there also settles it.
    await patchSettings({ general: { onboardingCompleted: true, memoryChoiceOffered: false } });
    await page.reload({ waitUntil: "load" });
    await page.locator(".first-screen").waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Choose a memory" }).click();
    await page.locator("dialog.setup-dialog[open]").waitFor({ timeout: 10_000 });
    const dialogFinish = page.locator("dialog.setup-dialog").getByRole("button", { name: "Finish setup" });
    await waitFor(() => dialogFinish.isEnabled(), { timeout: 5_000, label: "Setup dialog Finish enabled" });
    await dialogFinish.click();
    await page.locator("dialog.setup-dialog[open]").waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForTimeout(300);
    check(await page.getByText("You have not chosen a memory yet.").count() === 0, `${engine}/old fault: the line stays after the second page was finished`);
    const settled = await stateNow();
    check(settled.settings.general.memoryChoiceOffered === true, `${engine}/old fault: finishing the second page did not record the choice`);

    check(pageErrors.length === 0, `${engine}: the page threw: ${pageErrors.join(" | ")}`);

    await context.close();
    await browser.close();
    browser = undefined;
    log(`${engine}: done`);
  }

  for (const failure of failures) console.log(`  FAIL ${failure}`);
  console.log(`setup next check: ${engines.join(", ")} — ${failures.length} failure(s)`);
  if (failures.length) failed = true;
} catch (error) {
  console.error("setup next check could not finish:", error?.stack || error);
  failed = true;
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const child of children) stop(child);
  await sleep(400);
  if (!keep) await rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
