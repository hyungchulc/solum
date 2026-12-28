import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { meetingAppsFrom } from "./meetingApps.js";
import { formatTimestamp, localSummary, Meetings, parseModelSummary, parseTimestamp, parseTranscript, summaryMarkdown, transcriptLines, validShortcut } from "./meetings.js";

const dirs: string[] = [];
const open = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "solum-meetings-"));
  dirs.push(dir);
  const db = new OneDb({ workspaceDir: dir });
  return { db, meetings: new Meetings(db) };
};
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("transcript parsing", () => {
  it("reads timestamps", () => {
    expect(parseTimestamp("01:02")).toBe(62_000);
    expect(parseTimestamp("[01:02:03.5]")).toBe(3_723_500);
    expect(parseTimestamp("abc")).toBeNull();
    expect(formatTimestamp(62_000)).toBe("01:02");
    expect(formatTimestamp(3_723_000)).toBe("1:02:03");
  });

  it("reads speaker lines with leading times, and joins continuation lines", () => {
    const segments = parseTranscript("[00:00:01] Mina: Hello everyone.\nWe start now.\n[00:00:05] 준: 안녕하세요.\nNo speaker here");
    expect(segments.map(({ startMs, speaker, text }) => [startMs, speaker, text])).toEqual([
      [1000, "Mina", "Hello everyone. We start now."],
      [5000, "준", "안녕하세요. No speaker here"],
    ]);
  });

  it("reads WebVTT and SRT cues with voice tags", () => {
    const vtt = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Mina>Welcome.\n\n2\n00:00:04.000 --> 00:00:06.500\n<v Joon>Thanks,\nlet us begin.\n";
    expect(parseTranscript(vtt).map(({ startMs, speaker, text }) => [startMs, speaker, text])).toEqual([
      [1000, "Mina", "Welcome."],
      [4000, "Joon", "Thanks, let us begin."],
    ]);
    const srt = "1\r\n00:00:02,000 --> 00:00:03,000\r\nAlex: Hi\r\n";
    expect(parseTranscript(srt).map(({ startMs, speaker, text }) => [startMs, speaker, text])).toEqual([[2000, "Alex", "Hi"]]);
  });

  it("keeps plain paragraphs apart", () => {
    expect(parseTranscript("First point.\n\nSecond point.").map((segment) => segment.text)).toEqual(["First point.", "Second point."]);
  });
});

describe("summaries", () => {
  const transcript = "Mina: We decided to launch in March.\nJoon: I will send the budget by Friday.\nMina: The main risk is the supplier delay.\nJoon: Lunch was good.";

  it("sorts decisions, action items and key points without inventing text", () => {
    const segments = parseTranscript(transcript);
    const summary = localSummary({ segments, speakers: { Joon: "Jun" } });
    expect(summary.decisions).toEqual(["Mina: We decided to launch in March."]);
    expect(summary.actionItems).toEqual(["Jun: I will send the budget by Friday."]);
    expect(summary.keyPoints[0]).toBe("Mina: The main risk is the supplier delay.");
    expect(summary.method).toBe("local");
  });

  it("reads a model answer that is JSON, with or without a fence", () => {
    expect(parseModelSummary("```json\n{\"decisions\":[\"A\"],\"actionItems\":[],\"keyPoints\":[\"B\", 3]}\n```")).toEqual({ decisions: ["A"], actionItems: [], keyPoints: ["B"] });
    expect(parseModelSummary("no json")).toBeNull();
    expect(parseModelSummary("{\"decisions\": \"A\"}")).toBeNull();
  });
});

describe("meeting store", () => {
  it("starts one meeting at a time, stops it, and keeps it after reopening", () => {
    const { db, meetings } = open();
    const first = meetings.start("Weekly sync");
    expect(first.status).toBe("recording");
    expect(() => meetings.start("Other")).toThrow(/already running/);
    const stopped = meetings.stop(first.id);
    expect(stopped.status).toBe("ended");
    expect(stopped.endedAt).toBeTruthy();
    const again = new Meetings(db);
    expect(again.list().map((meeting) => meeting.title)).toEqual(["Weekly sync"]);
    expect(again.active()).toBeNull();
  });

  it("stores a transcript, renames speakers, and drops a stale summary when the transcript changes", () => {
    const { meetings } = open();
    const meeting = meetings.start();
    expect(meeting.title).toMatch(/^Meeting /);
    meetings.setTranscript(meeting.id, "Speaker 1: We agreed on the plan.\nSpeaker 2: I will write it up.");
    meetings.renameSpeaker(meeting.id, "Speaker 1", "Mina");
    let current = meetings.setSummary(meeting.id, localSummary(meetings.get(meeting.id)!));
    expect(transcriptLines(current)[0]).toBe("Mina: We agreed on the plan.");
    expect(current.summary?.decisions).toEqual(["Mina: We agreed on the plan."]);
    current = meetings.renameSpeaker(meeting.id, "Speaker 1", "");
    expect(current.speakers).toEqual({});
    current = meetings.setTranscript(meeting.id, "New text.");
    expect(current.summary).toBeUndefined();
    expect(() => meetings.setTranscript(meeting.id, "   ")).toThrow(/no text/);
    expect(() => meetings.update(meeting.id, { title: "  " })).toThrow(/title/);
  });

  it("writes the summary as Markdown with the transcript", () => {
    const { meetings } = open();
    const meeting = meetings.start("Planning");
    meetings.setTranscript(meeting.id, "[00:00:03] Mina: We decided to wait.");
    const current = meetings.setSummary(meeting.id, localSummary(meetings.get(meeting.id)!));
    const markdown = summaryMarkdown(current, { decisions: "Decisions", actionItems: "Action items", keyPoints: "Key points", transcript: "Transcript", none: "None" });
    expect(markdown).toContain("# Planning");
    expect(markdown).toContain("## Decisions\n- Mina: We decided to wait.");
    expect(markdown).toContain("## Action items\n- None");
    expect(markdown).toContain("- [00:03] Mina: We decided to wait.");
  });

  it("keeps shortcut and detection preferences, and refuses a shortcut without a modifier", () => {
    const { meetings } = open();
    expect(meetings.prefs()).toEqual({ shortcut: "Mod+Shift+M", detectApps: true });
    expect(meetings.setPrefs({ shortcut: "Ctrl+Alt+R", detectApps: false })).toEqual({ shortcut: "Ctrl+Alt+R", detectApps: false });
    expect(() => meetings.setPrefs({ shortcut: "M" })).toThrow(/modifier/);
    expect(() => meetings.setPrefs({ shortcut: "Shift+M" })).toThrow(/modifier/);
    expect(validShortcut("")).toBe(true);
    expect(validShortcut("Mod+F2")).toBe(true);
    expect(meetings.setPrefs({ shortcut: "" }).shortcut).toBe("");
  });

  it("removes a meeting from the list", () => {
    const { meetings } = open();
    const meeting = meetings.start("Gone");
    expect(meetings.remove(meeting.id)).toBe(true);
    expect(meetings.remove(meeting.id)).toBe(false);
    expect(meetings.list()).toEqual([]);
  });
});

describe("meeting apps", () => {
  it("names meeting apps by process, on every platform's names", () => {
    expect(meetingAppsFrom(["zoom.us", "/Applications/zoom.us.app", "firefox", "ms-teams.exe", "C:\\Program Files\\Webex\\CiscoCollabHost.exe"])).toEqual(["Zoom", "Microsoft Teams", "Webex"]);
    expect(meetingAppsFrom(["slack", "discord"])).toEqual([]);
  });
});
