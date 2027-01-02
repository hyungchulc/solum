import { expect, it } from "vitest";
import { readLongXml, readXml } from "./xml.js";

function said(xml: string, over: string[] = []) {
  const all: string[] = [];
  readXml(xml, { open: (name, attribute) => { if (over.includes(name)) return "over"; all.push(`<${name}${attribute("id") === undefined ? "" : ` ${attribute("id")}`}>`); return undefined; }, text: (text) => { all.push(text); }, close: (name) => { all.push(`</${name}>`); } });
  return all.join("");
}

it("takes XML apart whatever its programs call their parts, and leaves out what nobody reads", () => {
  expect(said('<?xml version="1.0"?><!-- a < b --><w:p r:id="1"><w:t>A &amp; B</w:t><w:br/></w:p>')).toBe("<p 1><t>A & B</t><br></br></p>");
  expect(said("<a id='x > y'><![CDATA[1 < 2]]></a>")).toBe("<a x > y>1 < 2</a>");
  expect(said("<a><skip><skip>no</skip><b>no</b><c/></skip>yes</a>", ["skip"])).toBe("<a>yes</a>");
});

it("reads the five signs and numbers, and nothing that a file defines for itself", () => {
  expect(said("<a>&#44148;&#xB098; &lt;&quot;&apos;&gt; &#0; &#xD800;</a>")).toBe(`<a>건나 <"'> &#0; &#xD800;</a>`);
  // One that grows with every step, and one that asks for a file of this computer.
  expect(said('<!DOCTYPE a [<!ENTITY b "&c;&c;"><!ENTITY f SYSTEM "file:///etc/hosts">]><a>&b;&f;</a>')).toBe("<a>&b;&f;</a>");
});

it("gives what there is of a file that breaks off, and ends where its reader has enough", () => {
  expect(said("<a>one<b>two")).toBe("<a>one<b>"); expect(said("<a>one<b id='")).toBe("<a>one"); expect(said("")).toBe("");
  const seen: string[] = [];
  readXml("<a><b/><c/><d/></a>", { open: (name) => { seen.push(name); return name === "c" ? "enough" : undefined; } });
  expect(seen).toEqual(["a", "b", "c"]);
});

it("lets everything else go on while a long one is read", async () => {
  let turns = 0, over = false;
  const count = () => { turns++; if (!over) setImmediate(count); };
  setImmediate(count);
  let rows = 0;
  await readLongXml(`<a>${"<row><c>1</c></row>".repeat(200_000)}</a>`, { open: (name) => { if (name === "row") rows++; } });
  over = true;
  expect(rows).toBe(200_000); expect(turns).toBeGreaterThan(1);
});
