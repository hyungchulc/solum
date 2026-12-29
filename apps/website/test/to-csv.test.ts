import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/to-csv.mjs", import.meta.url));

function run(rows: Record<string, unknown>[]) {
  return execFileSync(process.execPath, [script], {
    input: JSON.stringify([{ results: rows }]),
    encoding: "utf8",
  });
}

describe("to-csv formula injection", () => {
  it("prefixes formula-like text cells so a spreadsheet shows them instead of evaluating them", () => {
    const out = run([
      { a: '=HYPERLINK("http://evil")', b: "@SUM(1,1)", c: "+cmd", d: "-2+3" },
      { a: "\tlead", b: "\rlead", c: "plain", d: "quoted \"text\"" },
    ]);
    expect(out).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(out).toContain(`"'@SUM(1,1)"`);
    expect(out).toContain(`"'+cmd"`);
    expect(out).toContain(`"'-2+3"`);
    expect(out).toContain(`"'\tlead"`);
    expect(out).toContain(`"'\rlead"`);
    expect(out).toContain(`"plain"`);
    expect(out).toContain(`"quoted ""text"""`);
  });

  it("leaves ordinary text and numbers alone", () => {
    const out = run([{ a: "hello", b: 42, c: -2, d: null }]);
    const lines = out.split("\n");
    expect(lines[0]).toBe("a,b,c,d");
    expect(lines[1]).toBe('"hello","42","-2",""');
  });
});
