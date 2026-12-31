#!/usr/bin/env node
import { resolve } from "node:path";
import { tryPlugin, type PluginTry } from "./tryPlugin.js";

const USAGE = `Usage: solum-plugin-check <plugin folder>
       solum-plugin-check <plugin folder> import <importer> <file>
       solum-plugin-check <plugin folder> export <exporter>
       solum-plugin-check <plugin folder> search <connector> <words>
It runs the code of the plugin on this computer, so use it only for one that you trust.`;

const [folder, how, id, ...rest] = process.argv.slice(2);
try {
  const what: PluginTry | undefined = how === "import" && id && rest[0] ? { import: id, file: resolve(rest[0]) } : how === "export" && id ? { export: id } : how === "search" && id ? { search: id, query: rest.join(" ") } : undefined;
  if (!folder || (how && !what)) throw new TypeError(USAGE);
  const { problems, said } = await tryPlugin(resolve(folder), what);
  for (const line of said) console.log(line);
  for (const problem of problems) console.log(`- ${problem}`);
  console.log(problems.length ? `Problems: ${problems.length}.` : "Solum can use this plugin.");
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
