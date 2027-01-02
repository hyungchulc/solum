#!/usr/bin/env node
/**
 * A real-browser check for spacing and alignment faults, and the repairs of #948 (#948).
 *
 *   pnpm build                                          # builds @solum/core and @solum/daemon
 *   node scripts/check-layout.mjs                       # en, ko, de at the smallest and a wide window
 *   node scripts/check-layout.mjs --langs en --sizes 1280x860
 *   node scripts/check-layout.mjs --screenshots /tmp/solum-shots --themes light,dark
 *
 * It starts the built solumd on a temporary workspace and Vite's dev server, opens the real app in headless
 * Chromium (the runner's google-chrome, or CHROME_PATH) and goes through every page, every Settings tab,
 * Setup and the dialogs. On each screen it opens every disclosure and measures the rules in
 * scripts/testing/layout-scan.mjs. What is meant to look that way is listed with its reason in
 * scripts/testing/layout-allowlist.mjs.
 */
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile, access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CDP, findChrome, freePort, launchChrome, sleep, waitFor } from "./testing/chrome-cdp.mjs";
import { scanLayout } from "./testing/layout-scan.mjs";
import { applyAllowlist } from "./testing/layout-allowlist.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const DAEMON_PORT = 47821, APP_PORT = 1420;

function option(name, fallback) {
  const index = process.argv.indexOf("--" + name);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith("--") ? next : true;
}
const verbose = !!option("verbose", false), keep = !!option("keep", false);
const langs = String(option("langs", "en,ko,de")).split(",").map(x => x.trim()).filter(Boolean);
const themes = String(option("themes", "light")).split(",").map(x => x.trim()).filter(Boolean);
const sizes = String(option("sizes", "980x640,1440x900")).split(",").map(text => {
  const [width, height] = text.trim().split("x").map(Number);
  return { width, height, label: text.trim() };
});
const screenshotsDir = option("screenshots", undefined);
const chromePath = option("chrome", process.env.CHROME_PATH || process.env.CHROME) || findChrome();
if (!chromePath) {
  console.error("No Chromium found. Set CHROME_PATH, or install google-chrome / chromium.");
  process.exit(2);
}

async function exists(file, mode = fsConstants.R_OK) { try { await access(file, mode); return true; } catch { return false; } }
async function alive(url) { try { const response = await fetch(url); return response.ok; } catch { return false; } }

const temp = await mkdtemp(path.join(os.tmpdir(), "solum-layout-"));
const home = path.join(temp, "home"), workspaceDir = path.join(temp, "workspace"), profile = path.join(temp, "chrome-profile");
const log = (...parts) => { if (verbose) console.log(...parts); };
const children = [];
function stop(command, signal = "SIGTERM") {
  try { command.kill(signal); } catch { /* already gone */ }
}
function spawnLogged(command, args, options, name) {
  const child = spawn(command, args, options);
  let tail = "";
  child.stderr?.on("data", chunk => { tail = (tail + chunk).slice(-4000); if (verbose) process.stderr.write(`[${name}] ${chunk}`); });
  child.stdout?.on("data", chunk => { if (verbose) process.stdout.write(`[${name}] ${chunk}`); });
  child.on("exit", code => { if (code && code !== 0 && code !== null) log(`[${name}] exited ${code}\n${tail}`); });
  children.push(child);
  return child;
}

let failed = false;
let chrome;
try {
  if (!(await exists(path.join(repo, "packages/daemon/dist/server.js")))) {
    throw new Error("packages/daemon/dist/server.js is missing. Run `pnpm build` (or build @solum/core and @solum/daemon) first.");
  }
  if (!(await exists(path.join(repo, "apps/desktop/node_modules/.bin/vite"), fsConstants.X_OK))) {
    throw new Error("apps/desktop/node_modules/.bin/vite is missing. Run `pnpm install` first.");
  }
  if (await alive(`http://127.0.0.1:${DAEMON_PORT}/health`)) throw new Error(`Port ${DAEMON_PORT} is already answering; stop the other solumd first.`);
  if (await alive(`http://127.0.0.1:${APP_PORT}/`)) throw new Error(`Port ${APP_PORT} is already answering; stop the other Vite server first.`);

  const daemon = spawnLogged(process.execPath, [path.join(repo, "packages/daemon/dist/server.js")], {
    cwd: repo,
    env: { ...process.env, HOME: home, USERPROFILE: home, SOLUM_WORKSPACE_DIR: workspaceDir, SOLUM_PORT: String(DAEMON_PORT) },
    stdio: ["ignore", "ignore", "pipe"],
  }, "solumd");
  const vite = spawnLogged(path.join(repo, "apps/desktop/node_modules/.bin/vite"), ["--port", String(APP_PORT), "--host", "127.0.0.1"], {
    cwd: path.join(repo, "apps/desktop"), env: { ...process.env, TMPDIR: os.tmpdir() }, stdio: ["ignore", "ignore", "pipe"],
  }, "vite");
  await waitFor(() => alive(`http://127.0.0.1:${DAEMON_PORT}/health`), { timeout: 40_000, label: "solumd health" });
  await waitFor(() => alive(`http://127.0.0.1:${APP_PORT}/`), { timeout: 40_000, label: "Vite dev server" });

  const bootstrap = await (await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/bootstrap`)).json();
  const workspaceKey = bootstrap.workspaceKey;
  const headers = { "Content-Type": "application/json", "X-Solum-Workspace": workspaceKey, "X-Solum-Request": "1" };
  const patchSettings = async patch => {
    const response = await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/settings`, { method: "PATCH", headers, body: JSON.stringify(patch) });
    if (!response.ok) throw new Error(`settings PATCH failed: ${response.status} ${await response.text()}`);
  };

  const chromePort = await freePort();
  const launched = await launchChrome(chromePath, { port: chromePort, userDataDir: profile, log });
  chrome = launched.child;
  const cdp = new CDP(launched.page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");

  const now = new Date().toISOString();
  // Replies the dev daemon needs an authenticated managed app for, or cannot make without a model; only the App's own read paths are replaced.
  const fixtures = {
    "/api/home/conversation": {
      workspaceKey, conversation: { id: "layout-home", title: "Layout check", pinned: false, onDevice: false, createdAt: now, updatedAt: now },
      turns: [
        { id: 1, message: "First question", reply: "First answer with details.", modelUsed: "solum-local", onDevice: false, context: ["A context line"], files: [], createdAt: now },
        { id: 2, message: "Second question", reply: "Second answer with a source.", modelUsed: "solum-local", onDevice: false, web: { searched: ["layout"], pages: [{ number: 1, title: "Layout page", url: "https://example.test/layout", cited: true, snippet: "Spacing" }] }, context: [], files: [], createdAt: now },
      ],
      queue: [], draft: { value: "", onDevice: false, attachmentIds: [], attachments: [], revision: 1 },
    },
    "/api/task-runs/reconciliation": { blockers: [], otherWorkspace: 0, truncated: false },
  };
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const fixtures = ${JSON.stringify(fixtures)};
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input && (input.url || String(input));
      for (const [part, body] of Object.entries(fixtures)) {
        if (url && url.includes(part)) return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return real(input, init);
    };
  })();` });

  const findings = [];
  const addFinding = (finding, meta) => findings.push({ ...finding, lang: meta.lang, size: meta.size, theme: meta.theme, scene: meta.scene });

  const openAllDetails = async () => {
    for (let pass = 0; pass < 4; pass++) {
      const opened = await cdp.evaluate(`(() => {
        const visible = el => { const c = getComputedStyle(el), r = el.getBoundingClientRect(); return c.display !== 'none' && c.visibility !== 'hidden' && r.width > 1 && r.height > 1; };
        let opened = 0;
        for (const summary of document.querySelectorAll('details > summary')) {
          const details = summary.parentElement;
          if (!details || details.open || !visible(summary)) continue;
          summary.click(); opened++;
        }
        return opened;
      })()`);
      await sleep(80);
      if (!opened) break;
    }
  };

  const scan = async meta => {
    await openAllDetails();
    await sleep(60);
    const current = await cdp.evaluate(`(${scanLayout.toString()})()`);
    for (const finding of current) addFinding(finding, meta);
    return current;
  };

  const goto = async url => {
    await cdp.send("Page.navigate", { url });
    await waitFor(() => cdp.evaluate(`document.readyState === 'complete'`), { timeout: 15_000, label: "page load" });
  };

  const shot = async (name, meta) => {
    if (!screenshotsDir) return;
    await mkdir(screenshotsDir, { recursive: true });
    const data = await cdp.send("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(screenshotsDir, `${meta.lang}-${meta.theme}-${meta.size}-${name}.png`), Buffer.from(data.data, "base64"));
  };

  const clickSelector = async selector => {
    const clicked = await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
    return clicked;
  };

  const runAppScenarios = async meta => {
    await waitFor(() => cdp.evaluate(`!!document.querySelector('.source-row')`), { timeout: 25_000, label: "workspace sidebar" });
    await sleep(400);

    // The heading takes focus after a page change for screen readers, and draws no box; both repairs of #948.
    const sidebarCount = await cdp.evaluate(`document.querySelectorAll('.sidebar nav .source-row').length`);
    await cdp.evaluate(`document.querySelectorAll('.sidebar nav .source-row')[0]?.click()`);
    await sleep(350);
    const headingState = await cdp.evaluate(`(() => { const h = document.querySelector('.toolbar-heading h1'); return { active: document.activeElement === h, text: h?.textContent || '' }; })()`);
    if (!headingState.active) addFinding({ rule: "heading-focus", el: ".toolbar-heading h1", text: headingState.text, message: "heading did not take focus after choosing a view" }, { ...meta, scene: "page:first" });
    const documentNode = await cdp.send("DOM.getDocument", { depth: 1 });
    const headingNode = await cdp.send("DOM.querySelector", { nodeId: documentNode.root.nodeId, selector: ".toolbar-heading h1" });
    if (headingNode.nodeId) {
      await cdp.send("CSS.forcePseudoState", { nodeId: headingNode.nodeId, forcedPseudoClasses: ["focus-visible"] });
      const outline = await cdp.evaluate(`(() => { const c = getComputedStyle(document.querySelector('.toolbar-heading h1')); return { style: c.outlineStyle, width: c.outlineWidth }; })()`);
      await cdp.send("CSS.forcePseudoState", { nodeId: headingNode.nodeId, forcedPseudoClasses: [] });
      if (outline.style !== "none" && parseFloat(outline.width) > 0) {
        addFinding({ rule: "heading-focus-box", el: ".toolbar-heading h1", text: headingState.text, message: `focused page heading draws an outline (${outline.style} ${outline.width})` }, { ...meta, scene: "page:first" });
      }
    }

    for (let index = 0; index < sidebarCount; index++) {
      const label = await cdp.evaluate(`(() => { const els = document.querySelectorAll('.sidebar nav .source-row'); const el = els[${index}]; if (!el) return ''; const name = el.textContent.trim(); el.click(); return name; })()`);
      if (!label) continue;
      await sleep(450);
      const schedule = await cdp.evaluate(`(() => {
        const wrap = document.querySelector('.scheduler-jobs-table');
        if (!wrap) return null;
        const edge = wrap.getBoundingClientRect().right;
        const clipped = Array.from(wrap.querySelectorAll('.scheduler-run-button')).some(button => button.getBoundingClientRect().right > edge + 1);
        return { clipped, overflow: wrap.scrollWidth - wrap.clientWidth, expanded: !!wrap.querySelector('.scheduler-editor') };
      })()`);
      if (schedule) {
        if (schedule.clipped || schedule.overflow > 1 || schedule.expanded) {
          addFinding({ rule: "scheduler-jobs", el: ".scheduler-jobs-table", text: label, message: `jobs must fit with the steps closed (${JSON.stringify(schedule)})` }, { ...meta, scene: "page:" + label });
        }
        if (screenshotsDir) {
          await cdp.evaluate("document.querySelector('.scheduler-jobs-table').scrollIntoView({block:'start', behavior:'instant'})");
          await shot("scheduler", meta);
        }
      }
      await scan({ ...meta, scene: "page:" + label });
      if (index === 0) await shot("dashboard", meta);
      // Dashboard's "Review unclear Tasks" opens the empty list with a bare <p> beside smaller controls.
      if (index === 0) {
        await cdp.evaluate(`document.querySelector('[data-task-blockers-review]')?.click()`);
        await sleep(450);
        await scan({ ...meta, scene: "page:" + label + ":review-tasks" });
        const taskNote = await cdp.evaluate(`(() => {
          const list = document.querySelector('.task-reconciliation-list');
          const p = list && [...list.querySelectorAll('p')].find(node => getComputedStyle(node).display !== 'none');
          const button = list?.querySelector('button');
          if (!p || !button) return null;
          const ps = parseFloat(getComputedStyle(p).fontSize), bs = parseFloat(getComputedStyle(button).fontSize);
          return { p: ps, button: bs, text: p.textContent.trim() };
        })()`);
        if (taskNote && taskNote.p - taskNote.button >= 0.75) {
          addFinding({ rule: "paragraph-size", el: ".task-reconciliation-list p", text: taskNote.text, message: `bare paragraph is ${taskNote.p} px beside ${taskNote.button} px controls` }, { ...meta, scene: "page:" + label + ":review-tasks" });
        }
        await cdp.evaluate(`document.querySelector('[data-task-blockers-review]')?.click()`);
      }
      if (/^Home$/.test(label) || index === 1) {
        await openAllDetails();
        await sleep(150);
        await scan({ ...meta, scene: "page:" + label + ":answer-details-open" });
        await shot("home-answer", meta);
        const edge = await cdp.evaluate(`(() => {
          const actions = document.querySelector('.chat-answer-actions'), answer = actions?.closest('.chat-answer');
          const details = actions?.querySelector('.chat-answer-details'), body = details?.querySelector('.chat-answer-detail-body');
          if (!answer || !details?.open || !body) return { present: false };
          const all = answer.getBoundingClientRect(), part = body.getBoundingClientRect();
          return { present: true, left: all.left, right: all.right, summaryLeft: details.querySelector('summary').getBoundingClientRect().left, bodyLeft: part.left, bodyRight: part.right };
        })()`);
        // The words of an answer begin at one edge, and so does what opens below it.
        if (edge.present && (Math.abs(edge.summaryLeft - edge.left) > 1 || Math.abs(edge.bodyLeft - edge.left) > 1 || Math.abs(edge.bodyRight - edge.right) > 1.5)) {
          addFinding({ rule: "answer-details-edge", el: ".chat-answer-details", text: "Answer details", message: `the answer goes from ${Math.round(edge.left)} to ${Math.round(edge.right)}, and what is open below it from ${Math.round(edge.bodyLeft)} to ${Math.round(edge.bodyRight)}` }, { ...meta, scene: "page:" + label + ":answer-details-open" });
        }
      }
    }
    // The Usage view is a footer row, not in the nav list.
    await cdp.evaluate(`document.querySelector('.sidebar-footer .source-row:not(.settings-entry)')?.click()`);
    await sleep(500);
    await scan({ ...meta, scene: "page:Usage" });

    // Settings, every tab.
    await cdp.evaluate(`document.querySelector('.settings-entry')?.click()`);
    await waitFor(() => cdp.evaluate(`!!document.querySelector('.settings-window[open]')`), { timeout: 5000, label: "Settings window" });
    await sleep(300);
    const tabCount = await cdp.evaluate(`document.querySelectorAll('.settings-sidebar [role="tab"]').length`);
    for (let index = 0; index < tabCount; index++) {
      const tab = await cdp.evaluate(`(() => { const el = document.querySelectorAll('.settings-sidebar [role="tab"]')[${index}]; if (!el) return ''; const name = el.textContent.trim(); el.click(); return name; })()`);
      if (!tab) continue;
      await sleep(500);
      await scan({ ...meta, scene: "settings:" + tab });
      if (tab === "Models") {
        const roles = await cdp.evaluate(`[...document.querySelectorAll('.settings-role')].map(role => ({ label: role.querySelector('label')?.textContent || '', summary: role.querySelector('.disclosure > summary')?.textContent || '' }))`);
        for (const role of roles) {
          if (role.label && role.summary && !role.summary.includes(role.label)) {
            addFinding({ rule: "role-name", el: ".settings-role > .disclosure > summary", text: role.summary, message: `role is called "${role.label}" in its row and "${role.summary}" below` }, { ...meta, scene: "settings:" + tab });
          }
        }
        // Screenshot the API key rows and the roles, scrolled into view.
        if (screenshotsDir) {
          const keys = await cdp.evaluate(`(() => { const list = [...document.querySelectorAll('.settings-pane article.settings-list')].find(a => a.querySelector('h4')); if (!list) return false; list.scrollIntoView({ block: 'start' }); return true; })()`);
          if (keys) { await sleep(200); await shot("settings-models-keys", meta); }
          await cdp.evaluate(`document.querySelector('.settings-role')?.scrollIntoView({ block: 'start' })`);
          await sleep(200); await shot("settings-models-roles", meta);
        }
      }
      if (tab === "Advanced") {
        if (screenshotsDir) {
          const found = await cdp.evaluate(`(() => { const row = [...document.querySelectorAll('.settings-row')].find(r => r.querySelectorAll('button').length >= 2 && r.querySelector('label')); if (!row) return false; row.scrollIntoView({ block: 'center' }); return true; })()`);
          if (found) { await sleep(200); await shot("settings-advanced-row", meta); }
        }
      }
      if (tab === "Memory") {
        if (screenshotsDir) { await cdp.evaluate(`document.querySelector('.settings-pane select')?.scrollIntoView({ block: 'center' })`); await sleep(200); await shot("settings-memory", meta); }
      }
    }

    // Dialogs and second windows opened from the toolbar.
    await goto(`http://127.0.0.1:${APP_PORT}/`);
    await waitFor(() => cdp.evaluate(`!!document.querySelector('.source-row')`), { timeout: 25_000, label: "workspace sidebar again" });
    await sleep(400);
    const dialogs = [
      ["command-palette", ".command-palette-trigger", "dialog.command-palette[open]"],
      ["quick-capture", ".lucide-square-pen", "dialog.quick-capture[open]", "svg"],
      ["help", ".lucide-circle-help", ".help-window, dialog[open]", "svg"],
      ["timeline", ".lucide-history", "dialog.timeline[open]", "svg"],
    ];
    for (const [name, target, ready, kind] of dialogs) {
      const clicked = await cdp.evaluate(`(() => { const raw = document.querySelector(${JSON.stringify(target)}); const el = ${kind === "svg" ? "raw?.closest('button')" : "raw"}; if (!el) return false; el.click(); return true; })()`);
      if (!clicked) continue;
      const opened = await waitFor(() => cdp.evaluate(`!!document.querySelector(${JSON.stringify(ready)})`), { timeout: 3500, label: name }).catch(() => false);
      if (!opened) continue;
      await sleep(350);
      await scan({ ...meta, scene: "dialog:" + name });
      if (name === "help" || name === "quick-capture") await shot(name, meta);
      await goto(`http://127.0.0.1:${APP_PORT}/`);
      await waitFor(() => cdp.evaluate(`!!document.querySelector('.source-row')`), { timeout: 25_000, label: "workspace sidebar before next dialog" });
      await sleep(300);
    }
  };

  const runSetupScenario = async meta => {
    await patchSettings({ general: { onboardingCompleted: false } });
    await goto(`http://127.0.0.1:${APP_PORT}/`);
    await waitFor(() => cdp.evaluate(`!!document.querySelector('.setup-frame')`), { timeout: 25_000, label: "Setup wizard" });
    await sleep(500);
    const go = async step => {
      const moved = await cdp.evaluate(`(() => {
        const button = document.querySelector('.setup-footer button.primary');
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`);
      if (!moved) throw new Error(`Could not advance to ${step}`);
      await waitFor(() => cdp.evaluate(`!!document.querySelector('.setup-scroll[data-step="${step}"]')`), {timeout: 5_000, label: step});
      await sleep(400);
      await scan({ ...meta, scene: "setup:" + step });
      await shot("setup-" + step, meta);
    };
    await scan({ ...meta, scene: "setup:welcome" });
    await shot("setup-welcome", meta);
    await go("models");
    await openAllDetails();
    await sleep(300);
    // Open "Use an API key of your own" if it is still closed, then choose a company so a key block is rendered.
    await cdp.evaluate(`(() => { for (const s of document.querySelectorAll('.setup-scroll details > summary')) { if (!s.parentElement.open && !s.closest('[hidden]')) s.click(); } })()`);
    await sleep(400);
    await cdp.evaluate(`(() => {
      const select = [...document.querySelectorAll('.setup-scroll select')].find(s => s.options && s.options.length > 1);
      if (!select) return;
      const option = [...select.options].find(o => o.value);
      if (!option) return;
      const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      set.call(select, option.value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(700);
    await scan({ ...meta, scene: "setup:models-keys" });
    const edge = await cdp.evaluate(`(() => {
      const article = document.querySelector('.setup-scroll article.settings-list');
      if (!article) return { present: false };
      const cs = getComputedStyle(article), r = article.getBoundingClientRect();
      const sibling = article.previousElementSibling;
      return { present: true, paddingLeft: parseFloat(cs.paddingLeft) || 0, left: r.left, siblingLeft: sibling?.getBoundingClientRect().left ?? r.left };
    })()`);
    if (edge.present && (edge.paddingLeft > 1 || Math.abs(edge.left - edge.siblingLeft) > 1)) {
      addFinding({ rule: "setup-keys-indent", el: "article.settings-list", text: "Your own API keys", message: `Setup key block is indented (${edge.paddingLeft} px padding, ${Math.round(edge.left - edge.siblingLeft)} px from the line above)` }, { ...meta, scene: "setup:models-keys" });
    }
    await shot("setup-keys", meta);
    await go("agents");
    await go("permissions");
    await go("memory");
    await openAllDetails();
    await sleep(200);
    await scan({ ...meta, scene: "setup:workspace-memory" });
    await shot("setup-workspace", meta);
    await patchSettings({ general: { onboardingCompleted: true } });
  };

  for (const theme of themes) {
    for (const lang of langs) {
      for (const size of sizes) {
        const meta = { lang, theme, size: size.label };
        await patchSettings({ general: { onboardingCompleted: true, language: lang }, appearance: { theme } });
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
        await goto(`http://127.0.0.1:${APP_PORT}/`);
        await sleep(500);
        const started = Date.now();
        await runAppScenarios(meta);
        await runSetupScenario(meta);
        log(`${lang} ${theme} ${size.label}: ${Math.round((Date.now() - started) / 1000)}s`);
      }
    }
  }
  cdp.close();
  stop(chrome, "SIGKILL");
  stop(vite, "SIGTERM");
  stop(daemon, "SIGTERM");
  await sleep(400);

  // Deduplicate the same finding across screens of one locale/size/theme run; keep the first screen it was seen on.
  const unique = [];
  const seen = new Set();
  for (const finding of findings) {
    const key = [finding.lang, finding.theme, finding.size, finding.rule, finding.el, finding.text, finding.message].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(finding);
  }
  const { kept, allowed } = applyAllowlist(unique);
  console.log(`layout check: ${langs.length} locales x ${themes.length} themes x ${sizes.length} sizes — ${kept.length} finding(s), ${allowed.length} allowed`);
  for (const finding of kept) {
    console.log(`  [${finding.rule}] ${finding.lang}/${finding.theme}/${finding.size} ${finding.scene}`);
    console.log(`    ${finding.el}  "${finding.text}"`);
    console.log(`    ${finding.message}`);
  }
  if (verbose) for (const finding of allowed) console.log(`  allowed [${finding.rule}] ${finding.el} — ${finding.reason}`);
  if (kept.length) failed = true;
} catch (error) {
  console.error("layout check could not finish:", error?.stack || error);
  failed = true;
} finally {
  if (chrome) stop(chrome, "SIGKILL");
  for (const child of children) stop(child, "SIGTERM");
  await sleep(400);
  if (!keep) await rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
