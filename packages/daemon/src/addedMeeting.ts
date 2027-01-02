import { randomUUID } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { addRecording, assertNotIncognito, AUDIO, RECORDING_LIMITS, requireRoom, told, UnreadFile, wavHeader, type OneDb, type OneDbRecord } from "@solum/core";
import type { FileHelper } from "./fileHelper.js";
import { soundOfWav } from "./waveFile.js";

export interface AddedMeeting { title: string; /** When the file was changed last, in milliseconds. */ changedAt?: number; language?: string }

const noSound = () => told(TypeError, "There is no sound in this file.");
/** Files hold zeros of several calendars when they do not know it. */
const EARLIEST = Date.UTC(1990);

/** Makes a meeting of a sound or a film that was recorded elsewhere, as if Solum had recorded it. `source` stays where it is. */
export async function addMeeting(db: OneDb, helper: Pick<FileHelper, "sound"> | undefined, source: string, { title, changedAt, language }: AddedMeeting, signal?: AbortSignal): Promise<OneDbRecord> {
  const { seconds: most } = RECORDING_LIMITS, sound = join(dirname(source), `${randomUUID()}.wav`);
  let bytes = 0, made: number | undefined;
  try {
    const out = await open(sound, "wx", 0o600);
    try {
      await out.writeFile(wavHeader(0));
      for await (const part of helper ? helper.sound(source, most, signal) : soundOfWav(source, most)) {
        signal?.throwIfAborted();
        assertNotIncognito(db);
        if ("bytes" in part) {
          await out.writeFile(part.bytes);
          bytes += part.bytes.length;
          continue;
        }
        const { seconds = 0, made: at } = part.facts;
        if (seconds > most) throw told(TypeError, "A recording can be {hours} hours long.", { hours: most / 3600 });
        await requireRoom([{ dir: db.workspaceDir, bytes: Math.ceil(seconds) * AUDIO.bytesPerSecond }]);
        if (at) made = Date.parse(at);
      }
      if (!bytes) throw noSound();
      await out.write(wavHeader(bytes), 0, undefined, 0);
      await out.sync();
    } finally {
      await out.close();
    }
    const now = Date.now(), ms = bytes / AUDIO.bytesPerSecond * 1000;
    const startAt = [made, changedAt && changedAt - ms].find((at): at is number => !!at && at > EARLIEST && at <= now) ?? now - ms;
    return addRecording(db, sound, { title, startAt: new Date(startAt), bytes, language });
  } catch (error) {
    await rm(sound, { force: true });
    if (!(error instanceof UnreadFile)) throw error;
    throw error.why === "empty" ? noSound() : told(TypeError, !helper && error.why === "unknown" ? "Only the Solum app on a Mac can read this kind of file." : "This file is not a recording that Solum can play.");
  }
}
