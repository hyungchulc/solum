import { expect, it } from "vitest";
import { compoundFile, declaredFile, hangulEntry, oldHangulFile } from "./made.testFixture.js";
import { kindOf, readPacked } from "./read.js";

const text = async (file: Buffer) => { const read = await readPacked(file); return read === "document" ? read : read.text; };

const paragraph = (words: string, more = "") => `<hp:p><hp:run charPrIDRef="0"><hp:t>${words}</hp:t>${more}</hp:run></hp:p>`;
const cell = (words: string, column: number, row: number, across = 1, down = 1) => `<hp:tc><hp:subList>${paragraph(words)}</hp:subList><hp:cellAddr colAddr="${column}" rowAddr="${row}"/><hp:cellSpan colSpan="${across}" rowSpan="${down}"/></hp:tc>`;
const section = (body: string) => `<?xml version="1.0"?><hs:sec xmlns:hs="s" xmlns:hp="p">${body}</hs:sec>`;

it("reads a file of Hangul with its tables, notes and formulas", async () => {
  const file = declaredFile("application/hwp+zip", {
    "Contents/section1.xml": section(paragraph("둘째 장")),
    "Contents/section0.xml": section([
      paragraph("물품 구입 계획서", '<hp:secPr><hp:t>쪽 모양</hp:t></hp:secPr><hp:ctrl><hp:header><hp:subList><hp:p><hp:run><hp:t>한빛 공방</hp:t></hp:run></hp:p></hp:subList></hp:header></hp:ctrl>'),
      paragraph("아래를 산다.<hp:footNote><hp:subList><hp:p><hp:run><hp:t>올해 안에</hp:t></hp:run></hp:p></hp:subList></hp:footNote>"),
      paragraph("", `<hp:tbl><hp:tr>${cell("품목", 0, 0)}${cell("규격", 1, 0)}${cell("수량", 2, 0)}</hp:tr><hp:tr>${cell("연필", 0, 1, 1, 2)}${cell("HB", 1, 1)}${cell("12", 2, 1)}</hp:tr><hp:tr>${cell("2B", 1, 2)}${cell("5", 2, 2)}</hp:tr></hp:tbl>`),
      paragraph("담당 &amp; 확인<hp:lineBreak/>김하늘", "<hp:equation><hp:shapeComment>수식입니다.</hp:shapeComment><hp:script>a over b</hp:script></hp:equation>"),
    ].join("")),
  });
  expect(kindOf(file)).toBe("archive");
  expect(await text(file)).toBe(`[Header] 한빛 공방
물품 구입 계획서
아래를 산다.[^1]

| 품목 | 규격 | 수량 |
| --- | --- | --- |
| 연필 | HB | 12 |
| 연필 | 2B | 5 |

담당 & 확인
김하늘a over b
둘째 장
[^1]: 올해 안에`);
});

const letters = (words: string) => Buffer.from(`${words}\r`, "utf16le");
/** A place in a text where something else stands, such as a table: a sign and seven more. */
const mark = (sign: number) => { const bytes = Buffer.alloc(16); bytes.writeUInt16LE(sign, 0); bytes.write("TTTTTT", 2, "utf16le"); bytes.writeUInt16LE(sign, 14); return bytes; };
const box = (column: number, row: number, across = 1, down = 1) => { const bytes = Buffer.alloc(34); [1, 0, 0, 0, column, row, across, down].forEach((value, at) => bytes.writeUInt16LE(value, at * 2)); return bytes; };
const SECTION = [
  hangulEntry(66, 0, Buffer.alloc(24)), hangulEntry(67, 1, Buffer.concat([mark(2), letters("물품 구입 계획서")])),
  hangulEntry(66, 0, Buffer.alloc(24)), hangulEntry(67, 1, Buffer.concat([mark(11), letters("")])), hangulEntry(71, 1, Buffer.from(" lbt")), hangulEntry(77, 2, Buffer.alloc(28)),
  ...([["품목", 0, 0], ["수량", 1, 0], ["연필", 0, 1, 1, 2], ["12", 1, 1], ["5", 1, 2]] as [string, number, number, number?, number?][]).flatMap(([words, column, row, across, down]) => [
    hangulEntry(72, 2, box(column, row, across, down)), hangulEntry(66, 2, Buffer.alloc(24)), hangulEntry(67, 3, letters(words)),
  ]),
  hangulEntry(66, 0, Buffer.alloc(24)), hangulEntry(67, 1, Buffer.concat([Buffer.from("담당", "utf16le"), mark(9), letters("김하늘")])),
];
const SAID = `물품 구입 계획서

| 품목 | 수량 |
| --- | --- |
| 연필 | 12 |
| 연필 | 5 |

담당\t김하늘`;

it.each([["packed", 1], ["as it is", 0]])("reads a file as Hangul wrote it before, %s", async (_, flags) => {
  const file = oldHangulFile(SECTION, flags);
  expect(kindOf(file)).toBe("office");
  expect(await text(file)).toBe(SAID);
});

it("says of one with a password that it is locked, and of one that is broken that it is damaged", async () => {
  await expect(text(oldHangulFile(SECTION, 3))).rejects.toMatchObject({ why: "locked" });
  await expect(text(oldHangulFile(SECTION, 5))).rejects.toMatchObject({ why: "locked" });
  const file = oldHangulFile(SECTION);
  await expect(text(file.subarray(0, 700))).rejects.toMatchObject({ why: "damaged" });
  // A chain that leads back to its own start is not followed for ever.
  const around = compoundFile({ FileHeader: Buffer.alloc(5000, 1) }), table = around.readUInt32LE(76);
  around.writeUInt32LE(0, (table + 1) * 512);
  await expect(text(around)).rejects.toMatchObject({ why: "damaged" });
});
