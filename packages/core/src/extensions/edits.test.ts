import { describe, expect, it } from "vitest";
import { addToJson, readJson, takeFromJson } from "./json.js";
import { addToToml, readToml, takeFromToml } from "./toml.js";
import { canonical, type Plain } from "./values.js";

const entry = { command: "npx", args: ["-y", "a b"], env: { KEY: "${KEY}" } };
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as Plain;

describe("JSON", () => {
  const files: Record<string, string> = {
    "two spaces": '{\n  "theme": "dark",\n  "mcpServers": {\n    "mine": { "command": "x" }\n  },\n  "last": 1.50\n}\n',
    "four spaces and CRLF": '{\r\n    "mcpServers": {\r\n        "mine": {\r\n            "command": "x"\r\n        }\r\n    }\r\n}',
    "tabs, comments and trailing commas": '// 설정\n{\n\t/* a\n\t b */ "x": [1, 2,],\n\t"mcpServers": { // mine\n\t\t// about it\n\t\t"mine": {"command": "x",}, // here\n\t},\n}\n',
    "one line": '{"mcpServers":{"mine":{"command":"x"}},"n":1e3}',
    "one line with spaces": '{ "mcpServers": { "mine": {} } }',
    "an empty object": '{\n  "a": 1,\n  "mcpServers": {}\n}\n',
    "an empty object with a comment": '{\n  "mcpServers": {\n    // none yet\n  }\n}\n',
    "no such object": '{\n  "a": 1\n}\n',
    "an empty root": "{}",
    "a name with letters of all kinds": '{\n  "mcpServers": {\n    "도구\\u0041": { "command": "\\"}{" },\n    "constructor": {}\n  }\n}\n',
  };
  for (const [name, text] of Object.entries(files)) it(`adds and takes out one entry: ${name}`, () => {
    const { text: with_, piece } = addToJson(text, ["mcpServers"], "new", plain(entry));
    const before = readJson(text) as Record<string, Record<string, unknown>>, after = readJson(with_) as typeof before;
    expect(plain(after)).toEqual(plain({ ...before, mcpServers: { ...before.mcpServers, new: entry } }));
    // Nothing but the piece came in.
    expect(with_.replace(piece, "").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    if (text.includes("\r\n")) expect(with_.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    const back = takeFromJson(with_, ["mcpServers"], "new").text;
    if (before.mcpServers) expect(back).toBe(text); else expect(readJson(back)).toMatchObject({ ...before });
  });

  it("takes out the last one with the comma before it, and keeps comments", () => {
    expect(takeFromJson('{\n  "a": 1, // one\n  "b": 2\n}', [], "b").text).toBe('{\n  "a": 1 // one\n}');
    expect(takeFromJson('{"a":1,"b":2}', [], "b").text).toBe('{"a":1}');
    expect(takeFromJson('{"a":1,"b":2}', [], "a").text).toBe('{"b":2}');
    expect(takeFromJson('{\n  "a": 1,\n  "b": 2,\n}', [], "b").text).toBe('{\n  "a": 1,\n}');
  });

  it("is done with a long run of spaces at once", () => {
    const text = `{\n${" ".repeat(200_000)}\n"mcpServers": { "docs": 1, "b": 2 } }`, before = performance.now();
    expect(takeFromJson(text, ["mcpServers"], "docs").text).toContain('"b": 2');
    expect(performance.now() - before).toBeLessThan(2000);
  });

  it("starts an empty file, and makes what is missing on the way", () => {
    expect(addToJson("", ["mcp", "servers"], "a", plain({ type: "local" })).text).toBe('{\n  "mcp": {\n    "servers": {\n      "a": {\n        "type": "local"\n      }\n    }\n  }\n}\n');
  });

  it("refuses what it cannot read for certain", () => {
    for (const bad of ["{", "[]", '{"a":1 "b":2}', '{"a":1,"a":2}', "{'a':1}", '{"a":01}', '{"a":1}}', '{"a":"\n"}', '{"a":NaN}', "{/* }", '{"a":' + "[".repeat(5000), "{a:1}", '{,}']) expect(() => readJson(bad), bad.slice(0, 20)).toThrow();
    expect(() => addToJson('{"mcpServers":[]}', ["mcpServers"], "a", {})).toThrow();
  });
});

describe("TOML", () => {
  const files: Record<string, string> = {
    "an ordinary one": '# my settings\nmodel = "gpt" # why\n\n[mcp_servers.mine]\ncommand = "x"\nargs = [\n  "a", # first\n  "b",\n]\n\n[mcp_servers.mine.env]\nA = "1"\n\n[projects."/Users/me/한글"]\ntrust_level = "trusted"\n',
    "CRLF without a last line end": 'a = 1\r\n[mcp_servers]\r\n[mcp_servers."x.y"]\r\nurl = \'https://a.example\'',
    "all kinds of values": 'i = 0xFF\nf = 6.02e23\nn = -inf\nd = 1979-05-27T07:32:00Z\ne = 1979-05-27 07:32:00\nt = 07:32:00\ns = """\none \\\n  two "quoted" \\u0041"""\nl = \'\'\'\n[mcp_servers.new]\n\'\'\'\no = { a.b = 1, c = [ { d = true } ] }\nx.y.z = 1\n[[list]]\na = 1\n[[list]]\n[list.sub]\nb = 2\n',
    "empty": "",
  };
  for (const [name, text] of Object.entries(files)) it(`adds and takes out one table: ${name}`, () => {
    const before = readToml(text) as Record<string, object>, { text: with_, piece } = addToToml(text, ["mcp_servers"], "new", plain(entry) as Record<string, Plain>);
    expect(with_.startsWith(text)).toBe(true);
    expect(plain(readToml(with_))).toEqual(plain({ ...before, mcp_servers: { ...before.mcp_servers, new: entry } }));
    expect(piece.split(/\r?\n/)[0]).toBe("[mcp_servers.new]");
    const back = takeFromToml(with_ + (text.includes("\r\n") ? "\r\n# end\r\n" : "\n# end\n"), ["mcp_servers"], "new").text;
    expect(back.replace(/\s*# end\s*$/, "")).toBe(text.trimEnd());
    expect(takeFromToml(with_, ["mcp_servers"], "new").text.trimEnd()).toBe(text.trimEnd());
    if (!text.includes("\r\n")) expect(takeFromToml(with_, ["mcp_servers"], "new").text).toBe(text);
  });

  it("takes out the tables below it wherever they stand", () => {
    const text = '[mcp_servers.a]\nurl = "u"\n\n[other]\nb = 1\n\n[mcp_servers.a.env]\nC = "2"\n\n# about d\n[mcp_servers.d]\nurl = "v"\n';
    expect(takeFromToml(text, ["mcp_servers"], "a").text).toBe('\n[other]\nb = 1\n\n# about d\n[mcp_servers.d]\nurl = "v"\n');
  });

  it("reads escapes like JSON where both have them", () => {
    const { text } = addToToml("", ["mcp_servers"], "a", { command: 'C:\\x "y"\t\u0001\x7f도구' });
    expect((readToml(text) as any).mcp_servers.a.command).toBe('C:\\x "y"\t\u0001\x7f도구');
  });

  it("refuses what it cannot read for certain, and a table that is closed", () => {
    for (const bad of ["a", "a =", "a = 1 b = 2", "a = 1\na = 2", "[a]\n[a]", "a = {b = 1}\n[a.c]\n", "[a]\nb.c = 1\n[a.b]\n", "a = \"x\ny\"", "a = 01", 'a = "\\x"', 'a = "\\ud800"', "a.b = 1\na = 2", "[[a]]\n[a]", "a = [1]\n[[a]]", "[a", "a = {\n}", "[a.b]\n[a]\nb.c = 1", "= 1", "a = tru", "a = " + "[".repeat(5000)]) expect(() => readToml(bad), bad.slice(0, 20)).toThrow();
    for (const closed of ['mcp_servers = { a = { url = "u" } }', 'mcp_servers.a.url = "u"', "mcp_servers = 1", "[[mcp_servers]]"]) expect(() => addToToml(closed, ["mcp_servers"], "b", {}), closed).toThrow();
  });
});

it("compares content and not the way it is written", () => {
  expect(canonical(readToml('[a]\nb = 1\n[a.c]\nd = "e"\n'))).toBe(canonical(readToml('a = { c = { "d" = \'e\' }, b = 1 }')));
  expect(canonical(readToml("a = 1"))).not.toBe(canonical(readToml('a = "1"')));
});
