import { CryptoDigestAlgorithm, digest } from "expo-crypto";
import { Directory, File, FileMode, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import type { WaitingFile } from "../phone/keep";
import type { Files } from "../phone/phone";

export type Picked = Pick<WaitingFile, "name" | "place" | "size" | "spoken">;
/** What waits lies here and not where the system cleans up. `place` is only the name, because the folder of an app moves with an update. */
const folder = () => { const waiting = new Directory(Paths.document, "waiting"); if (!waiting.exists) waiting.create({ intermediates: true }); return waiting; };
const at = (place: string) => new File(folder(), place);

export const files: Files = {
  async read(place, from, length) {
    const handle = at(place).open(FileMode.ReadOnly);
    try { handle.offset = from; return await handle.readBytes(length); } finally { handle.close(); }
  },
  sha256: async (place) => [...new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, await at(place).bytes()))].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
  // What cannot be deleted now is deleted at the next start.
  delete(place) { try { const file = at(place); if (file.exists) file.delete(); } catch { /* See `tidy`. */ } },
};

/** Where the picker, the camera and the recorder put theirs, in the cache. The system takes that away only when it needs room. */
const MADE = ["ImagePicker", "ExpoAudio", "Audio"];
/** At a start: takes away what is left of a time before, of what was sent, deleted, not saved, or cut off. */
export function tidy(needed: ReadonlySet<string>): void {
  for (const name of MADE) try { const made = new Directory(Paths.cache, name); if (made.exists) for (const one of made.list()) one.delete(); } catch { /* The next start tries again. */ }
  try { for (const one of folder().list()) if (!needed.has(one.name)) one.delete(); } catch { /* As above. */ }
}

/** Moves a file to where it can wait, so that there is only one of it. */
export async function moveIn(from: File, ending: string, name: string): Promise<Picked> {
  const place = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${ending}`, copy = at(place);
  // Moving needs no room. Where the system does not move it, the first one goes after the second is there.
  try { await new File(from.uri).move(copy); } catch { await from.copy(copy); try { from.delete(); } catch { /* The next start tries again. */ } }
  return { place, name, size: copy.size ?? 0 };
}

/** The picker of the system, which gives only what the person has chosen. So the app needs no right to see the photos. */
export async function pick(from: "library" | "camera"): Promise<Picked[] | "refused"> {
  if (from === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return "refused";
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], exif: false, base64: false, quality: 1 };
  const { assets } = from === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: true, selectionLimit: 10, orderedSelection: true });
  return Promise.all((assets ?? []).map(async ({ uri, fileName, mimeType }) => {
    const taken = new File(uri), ending = /\.[A-Za-z0-9]{1,5}$/.exec(fileName ?? uri)?.[0] ?? (mimeType === "image/png" ? ".png" : ".jpg");
    return moveIn(taken, ending, fileName?.trim() || `photo${ending}`);
  }));
}
