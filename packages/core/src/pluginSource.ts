/**
 * How Solum names a plugin that comes with it (#71, #194). Such a plugin is never copied: it runs from where the app is, so it is updated
 * with the app, and nothing that the user has changed is written over. The app can be somewhere else at each start, so its place is no part
 * of the name. The app and solumd both read this, so nothing here needs Node.
 */
export const WITH_SOLUM = "solum:";
export const MARKDOWN_PLUGIN = "solum:memory-plugin-markdown";
export const ONE_FILE_PLUGIN = "solum:memory-plugin";
export const MEM0_PLUGIN = "solum:memory-plugin-mem0";

/** Only this exact bundled source can receive a credential from its workspace. */
export const mem0Connection = (source: string): string | undefined =>
  /^solum:memory-plugin-mem0#([a-f0-9]{32})$/.exec(source)?.[1];

/** `solum:<folder of the plugin>`, and for a memory plugin the folder with the pages behind a `#`. Undefined for the path of a folder. */
export function includedIn(source: string): { name: string; folder?: string } | undefined {
  if (!source.startsWith(WITH_SOLUM)) return undefined;
  const at = source.indexOf("#");
  return at < 0 ? { name: source.slice(WITH_SOLUM.length) } : { name: source.slice(WITH_SOLUM.length, at), folder: source.slice(at + 1) };
}

/** What the user knows it by: the folder that they chose, or the path as it is. */
export const placeOfSource = (source: string) => mem0Connection(source) ? "Mem0" : source === ONE_FILE_PLUGIN ? "SQLite" : includedIn(source)?.folder ?? source;
