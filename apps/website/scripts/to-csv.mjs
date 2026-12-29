// Turns `wrangler d1 execute --json` output into CSV on stdout.
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const rows = JSON.parse(s)[0]?.results ?? [];
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  console.log([cols.join(","), ...rows.map((r) => cols.map((c) => q(r[c])).join(","))].join("\n"));
});
