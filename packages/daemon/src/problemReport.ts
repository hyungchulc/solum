import os from "node:os";
import {
  DEFAULT_SOLUM_SETTINGS, getSettings, isChoice, isSafeMode, LOCAL_MODEL, readCrashLog, readErrorLog, REPORT_PARTS, type ErrorPlace, type OneDb, type ReportPart, type SchedulerJobType, type SolumSettings,
} from "@solum/core";
import { formatDoctorReport, type DoctorReport } from "./doctor.js";
import { RECORD_TYPES } from "./validate.js";

/** Every kind, so that the type checker asks for a new one here. Only these words get into a report, whatever the table holds. */
const JOB_TYPES = Object.keys({
  brief: 0, nightly_maintenance: 0, retrieval_eval: 0, answer_eval: 0, benchmark_eval: 0, backup: 0, reprise_sync: 0, own: 0, app_plugin: 0, custom: 0,
} satisfies Record<SchedulerJobType, 0>);
const LAST_RUNS = 30;
/** Settings that hold a name, with the names that every Solum has. Any other one was given by the user or a plugin. */
const KNOWN_NAMES: Record<string, readonly string[]> = {
  "memory.activeSystem": ["memory-forest", "llm-wiki"],
  "models.defaultProvider": [LOCAL_MODEL, ...DEFAULT_SOLUM_SETTINGS.models.providerPriority],
};
/** What is counted, with the table that holds it. Some tables are made when they are first used. */
const COUNTED = {
  "Attached files": "attachments", "Records in the trash": "trash", "Bookmarks": "bookmarks", "Saved views": "saved_views", "Dashboards": "dashboards",
  "Chats": "conversations", "Messages in chats": "conversation_turns", "Jobs": "scheduler_jobs", "MCP servers": "mcp_servers", "Connected chats of messengers": "channel_connections",
  "Saved versions of rules": "harness_versions",
} as const;

type Lines = string[];

function system(version: string): Lines {
  return [
    `Solum: ${version}`, `Node.js: ${process.versions.node}`, `SQLite: ${process.versions.sqlite}`,
    // The rest of a release can be a name, such as that of a computer on which somebody built their own kernel.
    `System: ${os.platform()} ${/^\d+(\.\d+)*/.exec(os.release())?.[0] ?? "(unknown version)"}, ${os.arch()}`,
  ];
}

function counts({ sqlite }: OneDb): Lines {
  const count = (table: string) => sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    ? sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n : 0;
  const ofType = sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = ?");
  const pages = sqlite.prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size").get()!;
  return [
    ...RECORD_TYPES.map((type) => `Records, ${type}: ${ofType.get(type)!.n}`),
    ...Object.entries(COUNTED).map(([label, table]) => `${label}: ${count(table)}`),
    `Size of the database: ${Math.ceil(Number(pages.bytes) / 1_048_576)} MB`,
  ];
}

/** A switch, a choice from a fixed list or a name that every Solum has is shown. Of all else, only whether it is the default. */
function settingLines(settings: SolumSettings): Lines {
  return Object.entries(DEFAULT_SOLUM_SETTINGS).flatMap(([section, defaults]) => Object.entries(defaults).map(([field, standard]) => {
    const path = `${section}.${field}`, value: unknown = (settings as unknown as Record<string, Record<string, unknown>>)[section]![field];
    const shown = typeof value === "boolean" || isChoice(path, value) || KNOWN_NAMES[path]?.includes(value as string);
    return `${path}: ${shown ? value === "" ? "(not set)" : value : JSON.stringify(value) === JSON.stringify(standard) ? "(default)" : "(changed)"}`;
  }));
}

function failedJobs({ sqlite }: OneDb): Lines {
  const runs = sqlite.prepare("SELECT status FROM scheduler_runs WHERE job_type = ? ORDER BY rowid DESC LIMIT ?");
  const lines = JOB_TYPES.flatMap((type) => {
    const last = runs.all(type, LAST_RUNS).map(({ status }) => status === "error"), failed = last.filter(Boolean).length;
    return failed ? [`${type}: ${failed} of the last ${last.length} runs failed, and the last one ${last[0] ? "failed too" : "worked"}`] : [];
  });
  return lines.length ? lines : [`No job failed in its last ${LAST_RUNS} runs.`];
}

const where = ({ kind, code, place, version }: ErrorPlace) => `${[kind, code].filter(Boolean).join(" ")} at ${place}, version ${version}`;
const minute = (at: string) => `${at.slice(0, 16)}Z`;

/** Both logs hold only times, kinds and places in the code, and whoever reads a file of them takes nothing else from it. */
function stops({ workspaceDir }: OneDb): Lines {
  const crashes = readCrashLog(workspaceDir).reverse(), errors = readErrorLog(workspaceDir).reverse();
  return [
    `Safe mode: ${isSafeMode(workspaceDir) ? "on" : "off"}`,
    ...crashes.map(({ at, stoppedAt, reason }) => `Stopped without a clean end: ${minute(stoppedAt ?? at)}, ${reason ? where(reason) : "for a reason that Solum could not note"}`),
    ...errors.map((error) => `${error.fatal ? "Error that ended it" : error.from ? "Error in the window" : "Error"}: ${where(error)}, ${error.count} times, last ${minute(error.at)}`),
    ...(crashes.length || errors.length ? [] : ["No stop without a clean end and no error is in the logs."]),
  ];
}

/**
 * A report for whoever helps the user. It is made from lines that this file writes and values of a known form, never from a list of
 * what to take out, so no path, name, title, address, key or message of an error can get in. Only the description holds what the
 * user wrote, as they wrote it. The caller shows exactly this text, and Solum neither keeps nor sends it.
 */
export async function problemReport({ db, version, description, parts, doctor, now = new Date() }: {
  db: OneDb; version: string; description: string; parts: readonly ReportPart[]; doctor: () => Promise<DoctorReport>; now?: Date;
}): Promise<string> {
  const write: Record<ReportPart, [title: string, lines: () => Lines | Promise<Lines>]> = {
    system: ["Versions and system", () => system(version)],
    setup: ["Setup health, as solum doctor gives it", async () => { const { checks, programs } = await doctor(); return [formatDoctorReport({ version: 1, checks, programs })]; }],
    counts: ["Counts", () => counts(db)],
    settings: ["Settings", () => settingLines(getSettings(db))],
    jobs: ["Failed jobs, by kind", () => failedJobs(db)],
    stops: ["Stops and errors of Solum itself", () => stops(db)],
  };
  const sections = [["What happened", description.trim() ? description : "(nothing written)"].join("\n")];
  for (const part of REPORT_PARTS) if (parts.includes(part)) {
    const [title, read] = write[part];
    // A part that is broken may be the very problem, so the others are still there. Why it is broken can hold a path.
    const lines = await Promise.resolve().then(read).catch(() => ["(Solum could not read this)"]);
    sections.push([title, ...lines].join("\n"));
  }
  const left = REPORT_PARTS.filter((part) => !parts.includes(part)).map((part) => write[part][0]);
  if (left.length) sections.push(`Left out by the user\n${left.join("\n")}`);
  // Half of a character that takes two would become something else in a file, and then the file is not what was shown.
  return Buffer.from([`Solum problem report, made on ${now.toISOString().slice(0, 16)}Z`, ...sections].join("\n\n") + "\n").toString();
}
