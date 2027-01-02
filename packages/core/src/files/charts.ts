import type { Archive } from "./archive.js";
import { tableLines } from "./blocks.js";
import { readXml } from "./xml.js";

/** What a chart of Office shows, as a table with a column for each of its series. Its numbers are kept beside the picture of it. */
export async function chartLines(archive: Archive, path: string): Promise<string[]> {
  const columns: { name: string; points: Map<number, string> }[] = [], labels = new Map<number, string>();
  let title = "", place: "name" | "labels" | "values" | undefined, index = 0, value = "", inTitle = false, inSeries = false, said = false;
  readXml(await archive.xml(path), {
    open(name, attribute) {
      if (name === "ser") { columns.push({ name: "", points: new Map() }); inSeries = true; }
      else if (name === "title" && !inSeries) inTitle = true;
      else if (name === "tx" && inSeries) place = "name";
      else if (name === "cat" || name === "xVal") place = "labels";
      else if (name === "val" || name === "yVal") place = "values";
      else if (name === "pt") index = Number(attribute("idx")) || 0;
      said = name === "v" || name === "t";
      if (said) value = "";
      if (name === "extLst") return "over";
    },
    text(text) { if (said) value += text; },
    close(name) {
      if (name === "v" || name === "t") {
        if (inTitle) title += value;
        else if (place === "name") columns.at(-1)!.name += value;
        else if (place === "labels") labels.set(index, value);
        else if (place === "values") columns.at(-1)!.points.set(index, value);
      }
      if (name === "title") inTitle = false;
      if (name === "ser") inSeries = false;
      if (["tx", "cat", "xVal", "val", "yVal"].includes(name)) place = undefined;
      said = false;
    },
  });
  if (!columns.length) return [];
  const rows = [...new Set([...labels.keys(), ...columns.flatMap(({ points }) => [...points.keys()])])].sort((a, b) => a - b).slice(0, 2000);
  return [`[Chart${title.trim() && `: ${title.trim()}`}]`, ...tableLines([["", ...columns.map(({ name }) => name)], ...rows.map((row) => [labels.get(row) ?? String(row + 1), ...columns.map(({ points }) => points.get(row) ?? "")])])];
}
