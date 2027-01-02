import { expect, it } from "vitest";
import { textIn } from "./plainText.js";

const text = (bytes: Buffer, type = "text/plain") => textIn(bytes, type);
/** "계약서, 보증금은 돌려준다" and "契約書、カタカナとひらがな" as Windows writes them in Korea and in Japan. */
const KOREAN = Buffer.from("b0e8bee0bcad2c20bab8c1f5b1ddc0ba20b5b9b7c1c1d8b4d9", "hex"), JAPANESE = Buffer.from("8c5f96f18f918141834a835e834a836982c682d082e782aa82c8", "hex");

it("reads the letters that Windows writes in Korea and Japan, and those of Excel", () => {
  expect(text(KOREAN, "text/csv")).toBe("계약서, 보증금은 돌려준다");
  expect(text(JAPANESE)).toBe("契約書、カタカナとひらがな");
  expect(text(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("이름\t금액", "utf16le")]))).toContain("이름\t금액");
  expect(text(Buffer.from("\ufeff이름"))).toBe("이름");
  expect(text(Buffer.concat([Buffer.from("가나다 ".repeat(50)), Buffer.from([0xff]), Buffer.from("끝")]))).toMatch(/가나다 \ufffd끝$/);
  // Cut in the middle of a letter, it is still the same writing.
  expect(text(Buffer.concat(Array(3000).fill(KOREAN) as Buffer[]).subarray(0, -1))).toContain("보증금은 돌려준다계약서");
});

it("goes by what is in a file whose type nobody knows, such as Markdown on a Mac", () => {
  expect(text(Buffer.from("# 회의\n결정: 금요일 출시"), "application/octet-stream")).toContain("결정: 금요일 출시");
  for (const [bytes, type] of [[Buffer.from("%PDF-1.7 plain"), "application/pdf"], [Buffer.from("%PDF-1.7 plain"), "application/octet-stream"], [Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), "application/octet-stream"], [Buffer.from("x"), "image/png"], [Buffer.from("a\0\0\0\0b"), "text/plain"]] as const) {
    expect(text(bytes, type)).toBeUndefined();
  }
  for (const type of ["application/xml", "image/svg+xml", "application/ld+json", "application/json; charset=utf-8", "application/x-yaml", "application/javascript"]) expect(text(Buffer.from("<a>금액</a>"), type)).toBe("<a>금액</a>");
});

/** Letters of the header of a bank, as Windows writes them in Korea and Japan, and the word 中国,数据 as it does in China. */
const BANK = Buffer.from("b0c5b7a1c0cf2cc3e2b1ddbed72cc0d4b1ddbed72cc0dcbed70d0a", "hex"), NAMES = Buffer.from("96bc914f2c8f5a8f8a0d0a", "hex"), CHINA = Buffer.from("d6d0b9fa2ccafdbedd0d0a", "hex");
const withRows = (header: Buffer, count: number) => Buffer.concat([header, Buffer.from("2026-12-31,150000,0,2350000\r\n".repeat(count))]);

it.each([1, 5, 20, 400])("reads the header of a CSV that has %i rows of numbers below it", (rows) => {
  for (const type of ["text/csv", "application/octet-stream", "application/vnd.ms-excel"]) {
    expect(text(withRows(BANK, rows), type)).toMatch(/^거래일,출금액,입금액,잔액\r\n2026-12-31,150000/);
    // No kana in it.
    expect(text(withRows(NAMES, rows), type)).toMatch(/^名前,住所\r\n2026-12-31,150000/);
  }
});

it("takes only what reads like Korean or Japanese for that, and not other text with letters that nobody can read", () => {
  // "it’s", "déjà", "Straße" as Windows writes them in the West, and Chinese. Some of their bytes stand for a letter of Korea or Japan too.
  for (const [bytes, wrong] of [[Buffer.from("it\x92s a caf\xe9table, d\xe9j\xe0, Stra\xdfe. ".repeat(3), "latin1"), /[가-힣一-龥ァ-ンｦ-ﾟ]/], [Buffer.from("it\x92s here", "latin1"), /[가-힣一-龥]/], [withRows(CHINA, 5), /[가-힣ｦ-ﾟ]/]] as const) {
    expect(text(bytes)).toContain("\ufffd"); expect(text(bytes)).not.toMatch(wrong);
  }
  // Weekdays alone in their cells, a name of a bank in narrow letters, and UTF-8 of Japan with one broken letter.
  expect(text(Buffer.from("bff92cc8ad2cbcf62cb8f1", "hex"))).toContain("월,화,수,목");
  expect(text(Buffer.from("8c8e2c89ce2c9085", "hex"))).toContain("月,火,水");
  expect(text(Buffer.from("93fa95742ccccc2dbad02cccd8bad020c0db", "hex"))).toMatch(/日付,ﾌﾌ-ｺﾐ,ﾌﾘｺﾐ ﾀﾛ/);
  expect(text(Buffer.concat([Buffer.from("あいうえお、これは日本語です。"), Buffer.from([0x82]), Buffer.from("終わり")]))).toMatch(/日本語です。\ufffd終わり$/);
});

it("reads the syllables too that only Windows has, also in a small part of a file", () => {
  // "어제 먹은 펩시, 똠얌꿍, 햏" and its last syllable cut in two.
  const dishes = Buffer.from("beeec1a620b8d4c0ba20c6e9bdc32c208c63bee4b2e12c20c164", "hex");
  expect(text(dishes)).toContain("어제 먹은 펩시, 똠얌꿍, 햏");
  expect(text(dishes.subarray(0, -1))).toMatch(/펩시, 똠얌꿍, ?$/);
});

it("reads UTF-16 that does not say so, whichever end comes first", () => {
  const little = Buffer.from("이름,금액\r\n김 철수,3", "utf16le"), big = Buffer.from(little).swap16();
  for (const type of ["text/csv", "application/octet-stream"]) {
    for (const bytes of [little, big]) expect(text(bytes, type)).toBe("이름,금액\r\n김 철수,3");
    expect(text(Buffer.from("name,sum", "utf16le"), type)).toBe("name,sum");
  }
});
