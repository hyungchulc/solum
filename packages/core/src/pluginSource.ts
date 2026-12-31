/**
 * How Solum names a plugin that comes with it (#71, #194). Such a plugin is never copied: it runs from where the app is, so it is updated
 * with the app, and nothing that the user has changed is written over. The app can be somewhere else at each start, so its place is no part
 * of the name. The app and solumd both read this, so nothing here needs Node.
 */
export const WITH_SOLUM = "solum:";

/** `solum:<folder of the plugin>`, and for a memory plugin the folder with the pages behind a `#`. Undefined for the path of a folder. */
export function includedIn(source: string): { name: string; folder?: string } | undefined {
  if (!source.startsWith(WITH_SOLUM)) return undefined;
  const at = source.indexOf("#");
  return at < 0 ? { name: source.slice(WITH_SOLUM.length) } : { name: source.slice(WITH_SOLUM.length, at), folder: source.slice(at + 1) };
}

/** What the user knows it by: the folder that they chose, or the path as it is. */
export const placeOfSource = (source: string) => includedIn(source)?.folder ?? source;
