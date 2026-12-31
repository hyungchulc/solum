import { isHome, type Reach } from "./home";

/** What the code of the computer says: where it is reached, and the secret that is good once. */
export interface PairingCode extends Reach { secret: string }

/**
 * `solum://pair?v=1&address=<https address>&secret=<once>`, from the camera, from another app or pasted. Null for everything else.
 * With `home` and `key` it is also reached in the network at home, and with `v=2` only there. Only a bare https address counts, so that no code can lead the token of this phone over an open line or into a page of a site.
 */
export function readCode(text: string): PairingCode | null {
  const query = /^solum:\/\/pair\/?\?(\S+)$/i.exec(text.trim())?.[1];
  if (!query) return null;
  const said = new Map<string, string>(), home: string[] = [];
  for (const part of query.split("&")) {
    const [name, ...value] = part.split("=");
    // Said twice, it is not clear which one is meant.
    if (said.has(name!)) return null;
    let text: string;
    try { text = decodeURIComponent(value.join("=").replaceAll("+", " ")); } catch { return null; }
    if (name === "home") home.push(text); else said.set(name!, text);
  }
  const address = addressOf(said.get("address") ?? ""), secret = said.get("secret") ?? "";
  const key = said.get("key"), version = said.get("v"), near = home.length > 0 && home.length < 9 && home.every(isHome) && !!key && /^[\w-]{43}$/.test(key) && { home, key };
  if (!/^[\w-]{20,200}$/.test(secret)) return null;
  return version === "1" && address ? { address, ...near, secret } : version === "2" && near ? { ...(address && { address }), ...near, secret } : null;
}

/** A bare https address without anything behind it. */
export const addressOf = (text: string) => /^https:\/\/(?=.{1,253}(?::|\/?$))[a-z\d](?:[a-z\d.-]*[a-z\d])?(?::\d{1,5})?(?=\/?$)/i.exec(text)?.[0];

/** The name of the computer, as the person knows it from the address. */
export const hostOf = ({ address, home }: Reach) => (address ?? home?.[0] ?? "").replace(/^https:\/\//i, "").replace(/:\d+$/, "");
