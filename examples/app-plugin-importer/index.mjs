// A sample importer for Solum. The guide is docs/plugins.md, and the types are in packages/core/src/appPlugins/sdk.ts.

/** The rows of a CSV file. A cell in quotes can have commas, line breaks and doubled quotes. */
function rowsOf(text) {
  const rows = [[]];
  let cell = "", quoted = false;
  const end = () => { rows.at(-1).push(cell.trim()); cell = ""; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") end();
    else if (char === "\n") { end(); rows.push([]); }
    else cell += char;
  }
  end();
  return rows.filter((row) => row.some(Boolean));
}

const isDay = (text) => /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text));

/** @type {import("../../packages/core/src/appPlugins/sdk.ts").SolumPlugin} */
export default {
  importers: {
    // It only gives records back. Solum shows them, and makes them after the user's yes.
    tasks(solum, file) {
      const [head = [], ...rows] = rowsOf(file.text()), columns = head.map((name) => name.toLowerCase());
      if (!columns.includes("title")) throw new Error("The first row has no column with the name title.");
      const records = [], leftOut = [], seen = new Set();
      rows.forEach((row, index) => {
        const of = (name) => row[columns.indexOf(name)] ?? "", title = of("title").slice(0, 300), due = of("due");
        const out = (reason) => leftOut.push({ title: title || `Row ${index + 2}`, reason });
        if (!title) return out("It has no title.");
        // By this the next import knows it again, so it must not be the number of the row, which changes.
        const id = (of("id") || title).slice(0, 200);
        if (seen.has(id)) return out("Another row has the same id or title.");
        if (due && !isDay(due)) return out("Its due date is not written like 2026-12-31.");
        seen.add(id);
        records.push({
          id, type: "task", title, body: of("notes"), done: /^(yes|true|x|1|done)$/i.test(of("done")), ...(due && { dueAt: due }),
          tags: of("tags").split(";").map((tag) => tag.trim().slice(0, 60)).filter(Boolean).slice(0, 20),
        });
      });
      // Solum takes at most this many at once, and says nothing of the rest. So the plugin does.
      for (const { title } of records.splice(1000)) leftOut.push({ title, reason: "Only 1000 fit into one import." });
      return { records, leftOut: leftOut.slice(0, 5000) };
    },
  },
};
