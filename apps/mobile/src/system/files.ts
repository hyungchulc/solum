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
  delete(place) { const file = at(place); if (file.exists) file.delete(); },
};

/** Takes a file to where it can wait. */
export async function moveIn(from: File, ending: string, name: string): Promise<Picked> {
  const place = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${ending}`, copy = at(place);
  await from.copy(copy);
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
