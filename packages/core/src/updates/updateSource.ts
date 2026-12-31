import { createPublicKey } from "node:crypto";
import type { UpdateChannel } from "./updateCheck.js";

/**
 * Where updates of this build come from (#134). Both are the owner's to give, and both are empty: then the app has no updates, says
 * so, and asks nobody. They are part of the build. No setting, no variable of the environment, no agent and no feed can name another
 * place or another key.
 *
 * `address` is a folder at an https address, with the slash at its end. `stable.json` and `beta.json` are in it, and every file of a
 * release is at the same host. `publicKey` is the Ed25519 public key in PEM form.
 */
export const UPDATE_SOURCE: UpdateSource = { address: "", publicKey: "" };

export interface UpdateSource { address: string; publicKey: string }

/** The folder, when both are there and right. Anything else is a build without updates. */
export function placeOfUpdates({ address, publicKey }: UpdateSource): URL | undefined {
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !url.pathname.endsWith("/") || url.href !== address) return undefined;
    return createPublicKey(publicKey).asymmetricKeyType === "ed25519" ? url : undefined;
  } catch {
    return undefined;
  }
}

export const feedAddress = (place: URL, channel: UpdateChannel) => new URL(`${channel}.json`, place);
