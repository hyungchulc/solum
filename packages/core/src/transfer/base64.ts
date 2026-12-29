import { told } from "../texts.js";
import { TransferError } from "./zip.js";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * The Base64 of a file chosen in the app for an import bundle. A browser can send an optional `data:…;base64,` prefix,
 * whitespace and terminal padding or none, so those are accepted as they are for uploads and recordings. What `Buffer.from`
 * would otherwise drop or round in silence is refused: characters outside the alphabet, padding that is misplaced or of the
 * wrong length, a length of 1 mod 4, and unused bits of the last character that are not zero.
 */
export function decodeBundleBase64(value: string, path: string): Buffer {
  const data = value.replace(/^data:[^,]{0,300};base64,/, "").replace(/\s+/g, "");
  const bare = data.replace(/={1,2}$/, "");
  const padding = data.length - bare.length, tail = bare.length % 4;
  const last = ALPHABET.indexOf(bare.slice(-1));
  if (/[^A-Za-z0-9+/]/.test(bare) || tail === 1 ||
      (padding !== 0 && padding !== 4 - tail) ||
      // The final sextet has four unused bits for one byte, or two for two bytes. Checked without re-encoding a large file.
      (tail === 2 && (last & 15) !== 0) || (tail === 3 && (last & 3) !== 0)) {
    throw told(TransferError, "This file is not valid base64: {path}", { path });
  }
  return Buffer.from(data, "base64");
}
