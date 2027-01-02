import { htmlToText } from "../connectors/mailText.js";
import type { Archive } from "./archive.js";
import { MOST_LETTERS } from "./blocks.js";
import { readXml } from "./xml.js";

/** A book of EPUB: pages of the web in an archive, in the order of its list. */
export async function readBook(archive: Archive): Promise<string> {
  let list = "";
  readXml(await archive.xml("META-INF/container.xml"), { open(name, attribute) { if (name === "rootfile") list ||= attribute("full-path") ?? ""; } });
  const pages = new Map<string, string>(), order: string[] = [], said: string[] = [], folder = list.slice(0, list.lastIndexOf("/") + 1);
  let title = "", inTitle = false, letters = 0;
  readXml(await archive.xml(list), {
    open(name, attribute) {
      if (name === "item") pages.set(attribute("id") ?? "", attribute("href") ?? "");
      else if (name === "itemref") order.push(attribute("idref") ?? "");
      inTitle = name === "title" && !title;
    },
    text(text) { if (inTitle) title += text; },
    close() { inTitle = false; },
  });
  for (const id of order) {
    const page = pages.get(id);
    if (!page || letters > MOST_LETTERS) continue;
    const text = htmlToText(await archive.xml(folder + decoded(page)));
    letters += text.length;
    if (text) said.push(text);
  }
  return [title.trim() && `# ${title.trim()}`, ...said].filter(Boolean).join("\n\n");
}
const decoded = (path: string) => { try { return decodeURIComponent(path.split("#")[0]!); } catch { return path; } };
