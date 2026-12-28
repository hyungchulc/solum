import { execFile } from "node:child_process";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  askModel, canAsk, getSettings, localSummary, MeetingError, Meetings, parseModelSummary, runningMeetingApps, summaryMarkdown, summaryPrompt,
  LOCAL_MODEL, type Meeting,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optBoolean, optString, reqString, type Input } from "./validate.js";

export { MeetingError };

const stores = new WeakMap<object, Meetings>();
export function meetingsOf(ctx: SolumContext): Meetings {
  let store = stores.get(ctx.db);
  if (!store) { store = new Meetings(ctx.db); stores.set(ctx.db, store); }
  return store;
}

const AUDIO_TYPES: [string, (bytes: Buffer) => boolean][] = [
  ["audio/webm", (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))],
  ["audio/ogg", (b) => b.subarray(0, 4).toString("latin1") === "OggS"],
  ["audio/wav", (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WAVE"],
  ["audio/mp4", (b) => b.subarray(4, 8).toString("latin1") === "ftyp"],
  ["audio/mpeg", (b) => b.subarray(0, 3).toString("latin1") === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)],
  ["audio/flac", (b) => b.subarray(0, 4).toString("latin1") === "fLaC"],
];
const EXTENSIONS: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/flac": "flac" };
export const MAX_AUDIO_BYTES = 70 * 1024 * 1024;

function meeting(ctx: SolumContext, id: string): Meeting {
  const found = meetingsOf(ctx).get(id);
  if (!found) throw new MeetingError("Meeting not found.");
  return found;
}

export function listMeetings({ ctx }: { ctx: SolumContext }) {
  const store = meetingsOf(ctx);
  return { meetings: store.list(), active: store.active(), prefs: store.prefs() };
}

export function startMeeting({ ctx, body }: { ctx: SolumContext; body: Input }) {
  return { meeting: meetingsOf(ctx).start(optString(body, "title")) };
}

export function stopMeeting({ ctx, params }: { ctx: SolumContext; params: string[] }) {
  meeting(ctx, params[0]!);
  return { meeting: meetingsOf(ctx).stop(params[0]!) };
}

export function updateMeeting({ ctx, params, body }: { ctx: SolumContext; params: string[]; body: Input }) {
  const store = meetingsOf(ctx);
  meeting(ctx, params[0]!);
  const title = optString(body, "title");
  let result = title === undefined ? meeting(ctx, params[0]!) : store.update(params[0]!, { title });
  const transcript = optString(body, "transcript");
  if (transcript !== undefined) result = store.setTranscript(params[0]!, transcript);
  return { meeting: result };
}

export function renameSpeaker({ ctx, params, body }: { ctx: SolumContext; params: string[]; body: Input }) {
  meeting(ctx, params[0]!);
  return { meeting: meetingsOf(ctx).renameSpeaker(params[0]!, reqString(body, "speaker"), optString(body, "name") ?? "") };
}

export function deleteMeeting({ ctx, params }: { ctx: SolumContext; params: string[] }) {
  if (!meetingsOf(ctx).remove(params[0]!)) throw new MeetingError("Meeting not found.");
  return { deleted: true };
}

export function saveAudio({ ctx, params, body }: { ctx: SolumContext; params: string[]; body: Input }) {
  const current = meeting(ctx, params[0]!);
  const content = reqString(body, "contentBase64").replace(/^data:[^,]{0,300};base64,/, "").replace(/\s+/g, "");
  if (/[^A-Za-z0-9+/=]/.test(content) || content.length % 4 === 1) throw new InputError("contentBase64 is not valid base64.");
  const bytes = Buffer.from(content, "base64");
  if (!bytes.length) throw new InputError("The recording is empty.");
  if (bytes.length > MAX_AUDIO_BYTES) throw new MeetingError("The recording is too large to keep.");
  const type = AUDIO_TYPES.find(([, matches]) => matches(bytes))?.[0];
  if (!type) throw new MeetingError("This file is not a recording that Solum can play.");
  const attachment = ctx.db.addAttachment({
    name: `${current.title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "meeting"}.${EXTENSIONS[type]}`,
    mimeType: type, kind: "file", bytes, recordId: current.recordId,
  });
  return { meeting: meetingsOf(ctx).setAudio(current.id, attachment.id, type) };
}

export async function meetingAudio({ ctx, params }: { ctx: SolumContext; params: string[] }) {
  const current = meeting(ctx, params[0]!);
  const file = current.audioAttachmentId ? ctx.db.listAttachments().find(({ id }) => id === current.audioAttachmentId) : undefined;
  if (!file) throw new MeetingError("This meeting has no recording.");
  const bytes = await readFile(path.join(ctx.workspaceDir, file.relativePath));
  if (bytes.length > MAX_AUDIO_BYTES) throw new MeetingError("The recording is too large to play here.");
  return { mimeType: current.audioMime ?? file.mimeType, contentBase64: bytes.toString("base64") };
}

async function onPath(name: string): Promise<string | undefined> {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const dir of dirs) for (const extension of extensions) {
    const candidate = path.join(dir, name + extension);
    if (await access(candidate).then(() => true, () => false)) return candidate;
  }
  return undefined;
}

/** Local Whisper programs that write a transcript file. Nothing is sent anywhere. */
async function whisperProgram(): Promise<{ kind: "openai" | "cpp"; command: string } | undefined> {
  for (const name of ["whisper"]) { const command = await onPath(name); if (command) return { kind: "openai", command }; }
  for (const name of ["whisper-cli", "whisper-cpp", "main"]) {
    // "main" is too common a name to trust; only the two named programs count.
    if (name === "main") continue;
    const command = await onPath(name);
    if (command) return { kind: "cpp", command };
  }
  return undefined;
}

function run(command: string, args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 30 * 60_000, signal, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new MeetingError("Whisper could not transcribe the recording. " + String(stderr).trim().split("\n").pop()));
      else resolve();
    });
  });
}

export async function transcriptionStatus() {
  const program = await whisperProgram();
  return { whisper: program ? path.basename(program.command) : null };
}

export async function transcribeMeeting({ ctx, params, signal }: { ctx: SolumContext; params: string[]; signal: AbortSignal }) {
  const current = meeting(ctx, params[0]!);
  const file = current.audioAttachmentId ? ctx.db.listAttachments().find(({ id }) => id === current.audioAttachmentId) : undefined;
  if (!file) throw new MeetingError("This meeting has no recording to transcribe.");
  const program = await whisperProgram();
  if (!program) throw new MeetingError("No local Whisper is installed. Add the transcript as text instead.");
  const dir = await mkdtemp(path.join(os.tmpdir(), "solum-meeting-"));
  try {
    const source = path.join(ctx.workspaceDir, file.relativePath);
    if (program.kind === "openai") {
      await run(program.command, [source, "--output_format", "vtt", "--output_dir", dir], signal);
    } else {
      // whisper.cpp reads 16-bit WAV. Other formats are converted only when ffmpeg is there.
      let input = source;
      if (!/\.wav$/i.test(source)) {
        const ffmpeg = await onPath("ffmpeg");
        if (!ffmpeg) throw new MeetingError("whisper.cpp needs a WAV recording, or ffmpeg to convert this one. Add the transcript as text instead.");
        input = path.join(dir, "audio.wav");
        await run(ffmpeg, ["-nostdin", "-y", "-i", source, "-ar", "16000", "-ac", "1", input], signal);
      }
      await run(program.command, ["-f", input, "-ovtt", "-of", path.join(dir, "audio")], signal);
    }
    const output = (await readdir(dir)).find((name) => name.endsWith(".vtt"));
    if (!output) throw new MeetingError("Whisper wrote no transcript.");
    const text = await readFile(path.join(dir, output), "utf8");
    return { meeting: meetingsOf(ctx).setTranscript(current.id, text) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const LABELS = {
  en: { decisions: "Decisions", actionItems: "Action items", keyPoints: "Key points", transcript: "Transcript", none: "None" },
  ko: { decisions: "결정 사항", actionItems: "할 일", keyPoints: "핵심 내용", transcript: "대화 기록", none: "없음" },
};

/** Writes the summary into One DB as a note, or updates the note it wrote before. */
function saveNote(ctx: SolumContext, current: Meeting, locale: "en" | "ko"): Meeting {
  const store = meetingsOf(ctx);
  const body = summaryMarkdown(current, LABELS[locale]);
  const existing = current.recordId ? ctx.db.getRecord(current.recordId) : null;
  if (existing) {
    ctx.db.updateRecord(existing.id, { title: current.title, body }, "desktop_ui");
    return current;
  }
  const record = ctx.db.createRecord({
    type: "note", title: current.title, body, tags: ["meeting"], provenance: "user_direct",
    startAt: current.startedAt, ...(current.endedAt ? { endAt: current.endedAt } : {}),
    properties: { meetingId: current.id },
  });
  if (current.audioAttachmentId) {
    try { ctx.db.sqlite.prepare("UPDATE attachments SET record_id = ? WHERE id = ? AND record_id IS NULL").run(record.id, current.audioAttachmentId); } catch { /* The recording stays where it is. */ }
  }
  return store.setRecord(current.id, record.id);
}

export async function summarizeMeeting({ ctx, params, body, signal }: { ctx: SolumContext; params: string[]; body: Input; signal: AbortSignal }) {
  const store = meetingsOf(ctx);
  let current = meeting(ctx, params[0]!);
  if (!current.segments.length) throw new MeetingError("Add a transcript before summarizing.");
  const locale = optString(body, "locale") === "ko" ? "ko" : "en";
  const useModel = optBoolean(body, "useModel") ?? true;
  const { routingMode, defaultProvider } = getSettings(ctx.db).models;
  const modelId = routingMode === "auto" ? undefined : defaultProvider;
  let summary = localSummary(current);
  let note: string | undefined;
  if (useModel && modelId && modelId !== LOCAL_MODEL && canAsk(modelId)) {
    try {
      const { text } = await askModel(modelId, { system: "You summarize meeting transcripts. You answer with JSON only.", prompt: summaryPrompt(current) }, { signal });
      const parsed = parseModelSummary(text);
      if (parsed) summary = { ...parsed, method: "model", modelUsed: modelId };
      else note = "The model did not answer with a summary, so Solum made one from the transcript.";
    } catch (error) {
      if (signal.aborted) throw error;
      note = "The model could not summarize, so Solum made one from the transcript. " + (error as Error).message;
    }
  }
  current = store.setSummary(current.id, summary);
  current = saveNote(ctx, current, locale);
  return { meeting: current, ...(note ? { note } : {}) };
}

/** Proposes the meeting note as a memory page. Daily pages that the user writes are saved directly; other layers wait for approval. */
export async function proposeMeetingMemory({ ctx, params, body }: { ctx: SolumContext; params: string[]; body: Input }) {
  const store = meetingsOf(ctx);
  const current = meeting(ctx, params[0]!);
  if (!current.summary) throw new MeetingError("Summarize the meeting first.");
  const locale = optString(body, "locale") === "ko" ? "ko" : "en";
  const slug = current.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "meeting";
  const page = `${current.startedAt.slice(0, 10)}-${slug}.md`;
  const baseRevision = (await ctx.memoryHub.status()).currentRevision;
  const write = (folder: string) => ctx.memoryHub.proposeWrite({
    path: `${folder}/${page}`,
    layer: "daily",
    content: summaryMarkdown(current, LABELS[locale]),
    mode: "replace",
    baseRevision,
    authorModel: current.summary?.modelUsed ?? "user",
    provenance: "user_direct",
    evidenceRefs: [],
  });
  let proposal;
  try {
    proposal = await write("05-daily/meetings");
  } catch (error) {
    // LLM Wiki keeps daily notes under topics/.
    if (!(error instanceof Error) || error.message !== "Invalid memory page path") throw error;
    proposal = await write("topics/05-daily/meetings");
  }
  return { meeting: store.setProposal(current.id, proposal.id), proposal };
}

export async function meetingDetection({ ctx }: { ctx: SolumContext }) {
  const prefs = meetingsOf(ctx).prefs();
  return { apps: prefs.detectApps ? await runningMeetingApps() : [], prefs };
}

export function updateMeetingPrefs({ ctx, body }: { ctx: SolumContext; body: Input }) {
  return { prefs: meetingsOf(ctx).setPrefs({ shortcut: optString(body, "shortcut"), detectApps: optBoolean(body, "detectApps") }) };
}

