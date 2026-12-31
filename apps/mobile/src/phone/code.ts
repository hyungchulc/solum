/** What the code of the computer says: where it is reached, and the secret that is good once. */
export interface PairingCode { address: string; secret: string }

const KNOWN = new Set(["v", "address", "secret"]);

/**
 * `solum://pair?v=1&address=<https address>&secret=<once>`, from the camera, from another app or pasted. Null for everything else.
 * Only a bare https address counts, so that no code can lead the token of this phone over an open line or into a page of a site.
 */
export function readCode(text: string): PairingCode | null {
  const query = /^solum:\/\/pair\/?\?(\S+)$/i.exec(text.trim())?.[1];
  if (!query) return null;
  const said = new Map<string, string>();
  for (const part of query.split("&")) {
    const [name, ...value] = part.split("=");
    // Such as `home`, which can be there more than once: a way in that this app does not know yet.
    if (!KNOWN.has(name!)) continue;
    // Said twice, it is not clear which one is meant.
    if (said.has(name!)) return null;
    try { said.set(name!, decodeURIComponent(value.join("=").replaceAll("+", " "))); } catch { return null; }
  }
  const address = /^https:\/\/(?=.{1,253}(?::|\/?$))[a-z\d](?:[a-z\d.-]*[a-z\d])?(?::\d{1,5})?(?=\/?$)/i.exec(said.get("address") ?? "")?.[0], secret = said.get("secret") ?? "";
  return said.get("v") === "1" && address && /^[\w-]{20,200}$/.test(secret) ? { address, secret } : null;
}

/** The name of the computer, as the person knows it from the address. */
export const hostOf = (address: string) => address.replace(/^https:\/\//i, "").replace(/:\d+$/, "");
