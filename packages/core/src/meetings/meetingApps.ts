import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

/**
 * Meeting apps that run on this computer, by the names of their processes. This only offers to start a meeting;
 * nothing is recorded until the user starts it. Process names are read, never window titles or audio.
 */

const APPS: { app: string; names: RegExp }[] = [
  { app: "Zoom", names: /^(zoom|zoom\.us|zoom\.exe|cpthost)$/i },
  { app: "Microsoft Teams", names: /^(teams|ms-teams|msteams|teams\.exe|ms-teams\.exe)$/i },
  { app: "Webex", names: /^(webex|webexmta|ciscocollabhost|webex\.exe|ciscocollabhost\.exe|atmgr\.exe)$/i },
  { app: "Google Meet", names: /^(google meet)$/i },
  { app: "FaceTime", names: /^facetime$/i },
];

export function meetingAppsFrom(processNames: string[]): string[] {
  const found = new Set<string>();
  for (const raw of processNames) {
    const name = raw.trim().split(/[\\/]/).pop() ?? "";
    const app = APPS.find(({ names }) => names.test(name));
    if (app) found.add(app.app);
  }
  return [...found];
}

async function linuxProcesses(): Promise<string[]> {
  const names: string[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const comm = await readFile(`/proc/${entry}/comm`, "utf8").catch(() => "");
    if (comm) names.push(comm.trim());
  }
  return names;
}

function listed(command: string, args: string[]): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      resolve(error ? [] : stdout.split(/\r?\n/).map((line) => line.replace(/^"([^"]+)".*$/, "$1")));
    });
  });
}

export async function runningMeetingApps(platform: NodeJS.Platform = process.platform): Promise<string[]> {
  try {
    if (platform === "linux") return meetingAppsFrom(await linuxProcesses());
    if (platform === "win32") return meetingAppsFrom(await listed("tasklist", ["/FO", "CSV", "/NH"]));
    return meetingAppsFrom(await listed("ps", ["-axo", "comm="]));
  } catch {
    return [];
  }
}
