#!/usr/bin/env node
// Has CI already tested exactly these files? Then this names the run, and ci.yml leaves its long jobs out.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The runners and the browsers on them change, so a run does not count for long. */
const DAYS = 3;

/**
 * The run that has tested this tree of git, with everything passed. Only one that somebody started by hand counts: it leaves nothing out,
 * whatever has changed, and it tests the commit that it names. One for a pull request tests the merge into the base, which it does not name.
 */
export function testedBy(tree, runs, { repository, now = Date.now() }) {
  return runs.find((run) => run.event === "workflow_dispatch" && run.status === "completed" && run.conclusion === "success"
    && run.head_repository?.full_name === repository && run.head_commit?.tree_id === tree && now - Date.parse(run.created_at) < DAYS * 86_400_000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repository = process.env.GITHUB_REPOSITORY, read = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 2 ** 20, timeout: 60_000 });
  let run;
  try {
    const { workflow_runs } = JSON.parse(read("gh", ["api", `repos/${repository}/actions/workflows/ci.yml/runs?event=workflow_dispatch&status=success&per_page=100`]));
    run = testedBy(read("git", ["rev-parse", "HEAD^{tree}"]).trim(), workflow_runs, { repository });
  } catch (error) {
    console.log(`The earlier runs cannot be read, so everything is tested. ${error.message}`);
  }
  console.log(run ? `A run has tested these files already, and everything passed: ${run.html_url}` : "No run has tested these files yet.");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tested=${run?.html_url ?? ""}\n`);
}
