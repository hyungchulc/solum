import { AudioModule, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, type AudioRecorder } from "expo-audio";
import { File } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { Platform } from "react-native";
import { moveIn, type Picked } from "./files";

/** The computer writes down no more than this of one note. */
export const LONGEST_MS = 30 * 60_000;
export interface Sound { on: boolean; /** So much is recorded. */ ms: number; /** Another app has the screen or the microphone, or it is the longest that is possible. */ rests: boolean }

const { extension, sampleRate, ios, android } = RecordingPresets.HIGH_QUALITY!;
/** One voice, so one channel. A minute is about half a megabyte. */
const OPTIONS = { extension, sampleRate, numberOfChannels: 1, bitRate: 64_000, isMeteringEnabled: false, ...(Platform.OS === "ios" ? ios : android) };
const AWAKE = "recording", OFF: Sound = { on: false, ms: 0, rests: false };

/** The one recording of the app. It goes on while another page of the app is shown, and it stops for a while when the app is not on the screen. */
class Recording {
  state = OFF;
  private recorder?: AudioRecorder;
  private clock?: ReturnType<typeof setInterval>;
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private show(state: Sound) { this.state = state; for (const listener of this.listeners) listener(); }

  async start(): Promise<"refused" | undefined> {
    if (this.recorder) return undefined;
    if (!(await requestRecordingPermissionsAsync()).granted) return "refused";
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: "doNotMix" });
    const recorder = this.recorder = new AudioModule.AudioRecorder(OPTIONS);
    try {
      await recorder.prepareToRecordAsync();
      recorder.record();
    } catch (error) { await this.end(); throw error; }
    // Otherwise the screen goes dark in the middle of a sentence, and the recording rests.
    void activateKeepAwakeAsync(AWAKE).catch(() => {});
    this.show({ on: true, ms: 0, rests: false });
    this.clock = setInterval(() => {
      const { durationMillis: ms, isRecording } = recorder.getStatus();
      if (ms >= LONGEST_MS && isRecording) recorder.pause();
      this.show({ on: true, ms, rests: !isRecording || ms >= LONGEST_MS });
    }, 500);
    return undefined;
  }

  /** As a file that can wait. Null when nothing was recorded. */
  async stop(name: string): Promise<Picked | null> {
    const { recorder } = this;
    if (!recorder) return null;
    clearInterval(this.clock); this.show(OFF);
    try {
      await recorder.stop();
      const { uri } = recorder;
      return uri && new File(uri).size ? { ...await moveIn(new File(uri), extension, name + extension), spoken: true } : null;
    } finally { await this.end(); }
  }

  async discard(): Promise<void> {
    clearInterval(this.clock); this.show(OFF);
    try { await this.recorder?.stop(); } catch { /* It goes anyway. */ }
    await this.end();
  }

  private async end() {
    clearInterval(this.clock);
    const left = this.recorder?.uri;
    this.recorder?.release(); this.recorder = undefined;
    // What was saved is not here any more.
    try { if (left && new File(left).exists) new File(left).delete(); } catch { /* The next start takes it away. */ }
    void deactivateKeepAwake(AWAKE).catch(() => {});
    this.show(OFF);
    // Music and others may play again.
    try { await setAudioModeAsync({ allowsRecording: false }); } catch { /* It is the same the next time. */ }
  }
}
export const sound = new Recording();
