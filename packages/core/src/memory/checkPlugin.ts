#!/usr/bin/env node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkStore, openStore, readManifest } from "./plugin.js";

// Usage: solum-memory-check <plugin folder>. It uses an empty temporary folder, never the plugin's real data.
const dataDir = await mkdtemp(join(tmpdir(), "solum-memory-check-"));
try {
  if (!process.argv[2]) throw new TypeError("Usage: solum-memory-check <plugin folder>");
  const { name, mainPath } = await readManifest(resolve(process.argv[2]));
  const problems = await checkStore(() => openStore(mainPath, dataDir));
  console.log(problems.length ? `${name} has ${problems.length} problem(s):` : `${name} works as a Solum memory.`);
  for (const problem of problems) console.log(`- ${problem}`);
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  // A plugin has no way to close what it keeps open, and on Windows such a file cannot go before this program has ended.
  await rm(dataDir, { recursive: true, force: true }).catch(() => console.error(`This temporary folder is still there: ${dataDir}`));
}
