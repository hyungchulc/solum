// A sample exporter for Solum. The guide is docs/plugins.md, and the types are in packages/core/src/appPlugins/sdk.ts.

/** A text that begins like this is a formula for a spreadsheet, and a record can have come from somebody else. */
const FORMULA = /^[=+\-@\t\r]/;
const cell = (value) => `"${(FORMULA.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

/** @type {import("../../packages/core/src/appPlugins/sdk.ts").SolumPlugin} */
export default {
  exporters: {
    // Solum has asked the user which records, and left out what the user excludes. It puts the ending behind the name.
    table: (solum, records) => ({
      name: `Records ${new Date().toISOString().slice(0, 10)}`,
      // Excel takes a file without this mark for one in an old encoding.
      text: "\ufeff" + [
        ["title", "notes", "type", "status", "due", "tags", "id"],
        ...records.map(({ title, body, type, status, dueAt = "", tags, id }) => [title, body, type, status, dueAt, tags.join("; "), id]),
      ].map((row) => row.map(cell).join(",") + "\r\n").join(""),
    }),
  },
};
