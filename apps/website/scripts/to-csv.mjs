// Turns `wrangler d1 execute --json` output into CSV on stdout.
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const rows = JSON.parse(s)[0]?.results ?? [];
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  // A cell starting with a formula character can run in a spreadsheet. Keep the
  // text, but prefix a single quote so it is shown, not evaluated.
  const q = (v) => {
    let text = String(v ?? "");
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return `"${text.replace(/"/g, '""')}"`;
  };
  console.log([cols.join(","), ...rows.map((r) => cols.map((c) => q(r[c])).join(","))].join("\n"));
});
