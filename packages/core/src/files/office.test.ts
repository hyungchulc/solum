import { expect, it } from "vitest";
import { officeFile, wordFile } from "./made.testFixture.js";
import { kindOf, readPacked } from "./read.js";

const text = async (file: Buffer) => { const read = await readPacked(file); return read === "document" ? read : read.text; };
const p = (words: string, style = "") => `<w:p>${style && `<w:pPr>${style}</w:pPr>`}<w:r><w:t xml:space="preserve">${words}</w:t></w:r></w:p>`;

it("reads Word with its headings, lists, tables and notes, and without what was taken out", async () => {
  const list = (id: number, level = 0) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`, cell = (words: string, more = "") => `<w:tc><w:tcPr>${more}</w:tcPr>${p(words)}</w:tc>`;
  const file = wordFile([
    p("여행 계획", '<w:pStyle w:val="1"/>'), p("첫날은 바다이다.<w:footnoteReference/>").replace("<w:footnoteReference/></w:t></w:r>", '</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r>'),
    p("표를 산다", list(1)), p("짐을 싼다", list(1)), p("옷", list(2)), p("양말", list(2, 1)),
    `<w:tbl><w:tr>${cell("날짜")}${cell("장소")}${cell("비용")}</w:tr><w:tr>${cell("5월 2일", '<w:vMerge w:val="restart"/>')}${cell("안목해변")}${cell("32,000원")}</w:tr><w:tr>${cell("", "<w:vMerge/>")}${cell("중앙시장")}${cell("27,500원")}</w:tr></w:tbl>`,
    '<w:p><w:r><w:t>남는 글</w:t></w:r><w:del><w:r><w:delText> 지운 글</w:delText></w:r></w:del><w:ins><w:r><w:t> 넣은 글</w:t></w:r></w:ins></w:p>',
    '<w:p><w:hyperlink r:id="rId9"><w:r><w:t>숙소</w:t></w:r></w:hyperlink><w:r><w:tab/><w:t>A</w:t><w:br/><w:t>B</w:t></w:r></w:p>',
    '<w:sectPr><w:headerReference r:id="rId7"/></w:sectPr>',
  ].join(""), {
    "word/styles.xml": '<w:styles><w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>',
    "word/numbering.xml": '<w:numbering><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
    "word/footnotes.xml": `<w:footnotes><w:footnote w:type="separator" w:id="-1">${p("")}</w:footnote><w:footnote w:id="2">${p("날씨가 좋으면")}</w:footnote></w:footnotes>`,
    "word/header1.xml": `<w:hdr>${p("솔바람 모임")}</w:hdr>`,
  }, [["rId1", "styles", "styles.xml"], ["rId2", "numbering", "numbering.xml"], ["rId3", "footnotes", "footnotes.xml"], ["rId7", "header", "header1.xml"], ["rId9", "hyperlink", "https://example.com/stay", true]]);
  expect(kindOf(file)).toBe("archive");
  const said = await text(file);
  expect(said).toContain("# 여행 계획\n첫날은 바다이다.[^1]");
  expect(said).toContain("1. 표를 산다\n2. 짐을 싼다\n- 옷\n  - 양말");
  expect(said).toContain("| 날짜 | 장소 | 비용 |\n| --- | --- | --- |\n| 5월 2일 | 안목해변 | 32,000원 |\n| 5월 2일 | 중앙시장 | 27,500원 |");
  expect(said).toContain("남는 글 넣은 글"); expect(said).not.toContain("지운 글");
  expect(said).toContain("숙소"); expect(said).toContain("https://example.com/stay"); expect(said).toContain("\tA\nB");
  expect(said).toContain("솔바람 모임"); expect(said).toContain("[^1]: 날씨가 좋으면");
});

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const workbook = (sheets: [name: string, rows: string, state?: string][], more: Record<string, string> = {}, date1904 = false) => officeFile("xl/workbook.xml", {
  "xl/workbook.xml": `<workbook ${S}>${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets>${sheets.map(([name, , state], at) => `<sheet name="${name}" sheetId="${at + 1}"${state ? ` state="${state}"` : ""} r:id="rId${at + 1}"/>`).join("")}</sheets></workbook>`,
  ...Object.fromEntries(sheets.map(([, rows], at) => [`xl/worksheets/sheet${at + 1}.xml`, `<worksheet ${S}>${rows}</worksheet>`])), ...more,
}, { "xl/workbook.xml": [...sheets.map((_, at) => [`rId${at + 1}`, "worksheet", `worksheets/sheet${at + 1}.xml`] as [string, string, string]), ["rId90", "sharedStrings", "sharedStrings.xml"], ["rId91", "styles", "styles.xml"]] });
const STYLES = `<styleSheet ${S}><numFmts><numFmt numFmtId="164" formatCode="yyyy&quot;년&quot; m&quot;월&quot; d&quot;일&quot;"/><numFmt numFmtId="165" formatCode="#,##0&quot;days&quot;"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="22"/><xf numFmtId="20"/><xf numFmtId="9"/><xf numFmtId="165"/><xf numFmtId="46"/></cellXfs></styleSheet>`;

it("reads every sheet of Excel with values as they are stored, dates as dates and merged cells", async () => {
  const said = await text(workbook([
    ["일정", `<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>시간</t></is></c><c r="C1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" s="1"><v>46144</v></c><c r="B2" s="3"><v>0.395833333333333</v></c><c r="C2"><v>1250000</v></c><c r="D2" s="4"><v>0.125</v></c></row>
      <row r="3"><c r="B3" s="2"><v>46145.5833333333</v></c><c r="C3" s="5"><v>3</v></c><c r="D3"><f>C2*2</f><v>2500000</v></c><c r="E3" t="b"><v>1</v></c><c r="F3" t="e"><v>#DIV/0!</v></c></row>
      <row r="5"><c r="A5" t="str"><f>"합"&amp;"계"</f><v>합계</v></c><c r="C5"><v>0.30000000000000004</v></c><c r="D5" s="6"><v>1.09375</v></c></row></sheetData><mergeCells><mergeCell ref="A2:A3"/></mergeCells>`],
    ["원가", '<sheetData><row r="1"><c r="A1"><v>870000</v></c></row></sheetData>', "hidden"],
  ], { "xl/sharedStrings.xml": `<sst ${S}><si><t>날짜</t></si><si><r><t>금</t></r><r><t>액</t></r><rPh><t>きん</t></rPh></si></sst>`, "xl/styles.xml": STYLES }));
  const [first, second] = said.split("\f");
  expect(first).toContain('[Sheet "일정"]\n\tA\tB\tC');
  expect(first).toContain("1\t날짜\t시간\t금액");
  expect(first).toContain("2\t2026-05-02\t09:30\t1250000\t12.5%");
  // The cell above goes on, and "days" in quotation marks is no date.
  expect(first).toContain("3\t2026-05-02\t2026-05-03 14:00\t3\t2500000\tTRUE\t#DIV/0!");
  expect(first).toContain("5\t합계\t\t0.3\t26:15");
  expect(second).toContain('[Sheet "원가", hidden]'); expect(second).toContain("870000");
});

it("counts the days of a workbook from an old Mac from 1904", async () => {
  expect(await text(workbook([["A", '<sheetData><row r="1"><c r="A1" s="1"><v>44682</v></c></row></sheetData>']], { "xl/styles.xml": STYLES }, true))).toContain("1\t2026-05-02");
});

it("ends a sheet that is longer than anybody takes, and says so", async () => {
  const rows = Array.from({ length: 200_000 }, (_, at) => `<row r="${at + 1}"><c r="A${at + 1}"><v>${at * 1_000_003}</v></c></row>`).join("");
  const read = await readPacked(workbook([["A", `<sheetData>${rows}</sheetData>`], ["B", '<sheetData><row r="1"><c r="A1"><v>4711</v></c></row></sheetData>']]));
  const [first, second] = (read as { text: string }).text.split("\f");
  expect(first!.length).toBeLessThan(600_000); expect(first).toContain("[The sheet goes on. Only its start was read.]"); expect(second).toContain("4711");
}, 30_000);

const A = 'xmlns:a="a" xmlns:p="p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const shape = (kind: string, ...lines: string[]) => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${kind}"/></p:nvPr></p:nvSpPr><p:txBody>${lines.map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;

it("reads PowerPoint in the order of the talk, with its notes and tables", async () => {
  const cell = (words: string, more = "") => `<a:tc${more}><a:txBody><a:p><a:r><a:t>${words}</a:t></a:r></a:p></a:txBody></a:tc>`;
  const slide = (body: string, more = "") => `<p:sld ${A}${more}><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const said = await text(officeFile("ppt/presentation.xml", {
    "ppt/presentation.xml": `<p:presentation ${A}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    "ppt/slides/slide1.xml": slide(`${shape("title", "우리가 할 일")}<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr>${cell("무엇")}${cell("언제")}</a:tr><a:tr>${cell("화분", ' rowSpan="2"')}${cell("봄")}</a:tr><a:tr>${cell("", ' vMerge="1"')}${cell("가을")}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`, ' show="0"'),
    "ppt/slides/slide2.xml": slide(`${shape("title", "벌과 꽃")}${shape("body", "도시에도 산다", "작물 75%")}`),
    "ppt/notesSlides/notesSlide1.xml": `<p:notes ${A}><p:cSld><p:spTree>${shape("sldNum", "1")}${shape("body", "천천히 말하기")}</p:spTree></p:cSld></p:notes>`,
  }, { "ppt/presentation.xml": [["rId1", "slide", "slides/slide1.xml"], ["rId2", "slide", "slides/slide2.xml"]], "ppt/slides/slide2.xml": [["rId1", "notesSlide", "../notesSlides/notesSlide1.xml"]] }));
  expect(said).toBe(`## Slide 1: 벌과 꽃
- 도시에도 산다
- 작물 75%
[Notes] 천천히 말하기

## Slide 2 (hidden): 우리가 할 일
| 무엇 | 언제 |
| --- | --- |
| 화분 | 봄 |
| 화분 | 가을 |`);
});

it("takes no entity of a file's own, so that nothing is fetched and nothing grows", async () => {
  const file = officeFile("word/document.xml", { "word/document.xml": '<!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;"><!ENTITY x SYSTEM "file:///etc/hosts">]><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>A&amp;B &b; &x; &#44032;&#x3c;</w:t></w:r></w:p></w:body></w:document>' });
  expect(await text(file)).toBe("A&B &b; &x; 가<");
});
