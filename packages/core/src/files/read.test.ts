import { expect, it } from "vitest";
import { writeZip } from "../transfer/zip.js";
import { compoundFile, declaredFile, wordFile } from "./made.testFixture.js";
import { kindOf, listed, readPacked, type ReadElse } from "./read.js";

const text = async (file: Buffer, readElse?: ReadElse) => { const read = await readPacked(file, readElse); return read === "document" ? read : read.text; };
const zip = (files: Record<string, string | Buffer>) => writeZip(Object.entries(files).map(([path, bytes]) => ({ path, bytes: Buffer.from(bytes as string) })));
const box = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(40)]);

it("goes by what a file is, whatever it is called", () => {
  for (const [kind, ...files] of [
    ["picture", Buffer.from("89504e470d0a1a0a0000000d", "hex"), Buffer.from("ffd8ffe000104a464946", "hex"), Buffer.from("GIF89a......"), Buffer.from("RIFF\x10\0\0\0WEBPVP8 ", "latin1"), Buffer.from("BM\x10\0\0\0\0\0\0\0\x36\0", "latin1"), Buffer.from("II*\0\x08\0\0\0", "latin1"), Buffer.from("MM\0*\0\0\0\x08", "latin1"), box("heic"), box("mif1"), box("avif")],
    ["pdf", Buffer.from("%PDF-1.7\n"), Buffer.from("\n\n%PDF-1.4\n")],
    ["archive", zip({ a: "b" })], ["office", compoundFile({ WordDocument: Buffer.from("x") })], ["document", Buffer.from("{\\rtf1\\ansi 안녕}")],
    ["sound", Buffer.from("RIFF\x10\0\0\0WAVEfmt ", "latin1"), Buffer.from("ID3\x04\0\0\0\0\0\0", "latin1"), Buffer.from("fffb9064", "hex"), Buffer.from("OggS\0\x02"), Buffer.from("fLaC\0"), Buffer.from("FORM\0\0\x10\0AIFFCOMM", "latin1"), Buffer.from("caff\0\x01\0\0"), box("M4A ")],
    ["film", box("isom"), box("qt  "), Buffer.from("1a45dfa3934282", "hex")],
    ["text", Buffer.from("이름,금액\n김 철수,3"), Buffer.from('{"a":1}'), Buffer.from("II. Chapter two"), Buffer.from("BMW and more text about it")],
    ["other", Buffer.from([1, 2, 0, 0, 3, 0, 0, 9])],
  ] as const) for (const file of files) expect(kindOf(file), file.subarray(0, 12).toString("latin1")).toBe(kind);
  // What is only a sound comes in the same shell as a film.
  expect(kindOf(box("isom"), "audio/mp4")).toBe("sound");
});

it("names what is in an archive and reads the files in it", async () => {
  const asked: string[] = [], file = zip({
    "모임/회의.txt": "결정: 금요일 출시", "모임/계획.docx": wordFile("<w:p><w:r><w:t>강릉에서 이틀</w:t></w:r></w:p>"), "모임/영수증.pdf": "%PDF-1.7", "모임/안.zip": zip({ "b.txt": "깊은 글" }),
    "모임/사진.jpg": Buffer.from("ffd8ffe0", "hex"), "모임/프로그램.bin": Buffer.from([0, 1, 2, 0, 0, 0]), "__MACOSX/모임/._회의.txt": "x", "모임/.DS_Store": "x",
  });
  const said = await text(file, async (name, _, kind) => { asked.push(`${kind} ${name}`); return kind === "pdf" ? "빵 3,000원" : undefined; });
  const [list, ...parts] = said.split("\n\f\n");
  expect(list).toBe(`[6 files are in it.]
- 모임/회의.txt (24 bytes)
- 모임/계획.docx (1 KB)
- 모임/영수증.pdf (8 bytes)
- 모임/안.zip (${zip({ "b.txt": "깊은 글" }).length} bytes)
- 모임/사진.jpg (4 bytes)
- 모임/프로그램.bin (6 bytes)`);
  expect(parts).toEqual(['[File "모임/회의.txt"]\n결정: 금요일 출시', '[File "모임/계획.docx"]\n강릉에서 이틀', '[File "모임/영수증.pdf"]\n빵 3,000원']);
  expect(asked).toEqual(["pdf 모임/영수증.pdf", "picture 모임/사진.jpg"]);
});

it("does not unpack more of an archive than it may keep", async () => {
  const bomb = zip({ "a.txt": Buffer.alloc(100 * 1024 * 1024, "a") }), read = await readPacked(bomb) as { text: string; cut: boolean };
  expect(bomb.length).toBeLessThan(1024 * 1024); expect(read.cut).toBe(true); expect(read.text.length).toBeLessThanOrEqual(2_000_000);
}, 60_000);

it("says why it cannot read one", async () => {
  await expect(readPacked(compoundFile({ EncryptedPackage: Buffer.from("x"), EncryptionInfo: Buffer.from("y") }))).rejects.toMatchObject({ why: "locked" });
  await expect(readPacked(declaredFile("application/vnd.oasis.opendocument.text", { "META-INF/manifest.xml": "<m:manifest><m:encryption-data/></m:manifest>", "content.xml": "?" }))).rejects.toMatchObject({ why: "locked" });
  await expect(readPacked(compoundFile({ Workbook: Buffer.from("x") }))).rejects.toMatchObject({ why: "unknown" });
  await expect(readPacked(zip({ "Index/Document.iwa": "x", "preview.jpg": Buffer.from("ffd8ff", "hex") }))).rejects.toMatchObject({ why: "unknown" });
  await expect(readPacked(wordFile("<w:p/>"))).rejects.toMatchObject({ why: "empty" });
  await expect(readPacked(wordFile("<w:p/>").subarray(0, 300))).rejects.toMatchObject({ why: "damaged" });
  expect(await readPacked(compoundFile({ WordDocument: Buffer.from("x") }))).toBe("document");
});

it("reads OpenDocument: a text, a sheet and a talk", async () => {
  const shell = (body: string) => `<?xml version="1.0"?><office:document-content xmlns:office="o" xmlns:text="t" xmlns:table="b" xmlns:draw="d" xmlns:presentation="p"><office:body>${body}</office:body></office:document-content>`;
  const cell = (words: string, more = "") => `<table:table-cell${more}><text:p>${words}</text:p></table:table-cell>`, type = "application/vnd.oasis.opendocument.";
  expect(await text(declaredFile(`${type}text`, { "content.xml": shell(`<office:text><text:h text:outline-level="2">여행</text:h><text:p>첫날<text:s text:c="2"/>바다<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>맑으면</text:p></text:note-body></text:note></text:p>
    <text:list><text:list-item><text:p>숙소</text:p><text:list><text:list-item><text:p>민박</text:p></text:list-item></text:list></text:list-item></text:list>
    <table:table><table:table-row>${cell("날짜")}${cell("장소")}</table:table-row><table:table-row>${cell("토요일", ' table:number-rows-spanned="2"')}${cell("해변")}</table:table-row><table:table-row><table:covered-table-cell/>${cell("시장")}</table:table-row></table:table></office:text>`) })))
    .toBe(`## 여행
첫날  바다[^1]
- 숙소
  - 민박

| 날짜 | 장소 |
| --- | --- |
| 토요일 | 해변 |
| 토요일 | 시장 |

[^1]: 맑으면`);
  const value = (kind: string, attribute: string, shown: string) => `<table:table-cell office:value-type="${kind}" ${attribute}><text:p>${shown}</text:p></table:table-cell>`;
  const sheet = await text(declaredFile(`${type}spreadsheet`, { "content.xml": shell(`<office:spreadsheet><table:table table:name="1월"><table:table-row>${cell("날짜")}${cell("금액")}</table:table-row><table:table-row>${value("date", 'office:date-value="2026-05-02"', "26년 5월 2일")}${value("currency", 'office:value="1250000"', "₩1,250,000")}</table:table-row><table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table></office:spreadsheet>`) }));
  expect(sheet).toContain('[Sheet "1월"]'); expect(sheet).toContain("2\t2026-05-02\t₩1,250,000"); expect(sheet.length).toBeLessThan(200);
  expect(await text(declaredFile(`${type}presentation`, { "content.xml": shell('<office:presentation><draw:page draw:name="p1"><draw:frame presentation:class="title"><draw:text-box><text:p>벌과 꽃</text:p></draw:text-box></draw:frame><draw:frame presentation:class="outline"><draw:text-box><text:list><text:list-item><text:p>도시에도 산다</text:p></text:list-item></text:list></draw:text-box></draw:frame><presentation:notes><draw:frame><draw:text-box><text:p>천천히</text:p></draw:text-box></draw:frame></presentation:notes></draw:page></office:presentation>') })))
    .toBe("## Slide 1: 벌과 꽃\n- 도시에도 산다\n[Notes] 천천히");
});

it("reads a book in the order of its list", async () => {
  expect(await text(declaredFile("application/epub+zip", {
    "META-INF/container.xml": '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    "OEBPS/content.opf": '<package xmlns:dc="d"><metadata><dc:title>작은 숲</dc:title></metadata><manifest><item id="b" href="two%20b.xhtml"/><item id="a" href="one.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
    "OEBPS/one.xhtml": "<html><head><title>x</title></head><body><h1>첫 장</h1><p>나무가 있다.</p></body></html>", "OEBPS/two b.xhtml": "<html><body><p>새가 운다.</p></body></html>",
  }))).toMatch(/^# 작은 숲\n\n.*첫 장.*나무가 있다\..*새가 운다\.$/s);
});

it("lists a folder with what others have read in its files", async () => {
  const file = (path: string, said: string | undefined) => ({ path, read: async () => said });
  expect(await listed([file("a/회의.txt", "금요일"), file("a/사진.jpg", undefined)])).toBe('[2 files are in it.]\n- a/회의.txt\n- a/사진.jpg\n\f\n[File "a/회의.txt"]\n금요일');
});
