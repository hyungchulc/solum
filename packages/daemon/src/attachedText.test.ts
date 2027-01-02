import http from "node:http";
import type { AddressInfo } from "node:net";
import { tokensOf, updateSettings } from "@solum/core";
import { expect, it, vi } from "vitest";
import { attachedSnippet, NOT_READ, roomForEach } from "./attachedText.js";
import { HomeDesk } from "./homeTurns.testProgram.js";

const text = (name: string, bytes: Buffer, mimeType = "text/plain", most = 20_000) => attachedSnippet({ name, mimeType, kind: "file" }, bytes, most);
/** "계약서, 보증금은 돌려준다" and "契約書、カタカナとひらがな" as Windows writes them in Korea and in Japan. */
const KOREAN = Buffer.from("b0e8bee0bcad2c20bab8c1f5b1ddc0ba20b5b9b7c1c1d8b4d9", "hex"), JAPANESE = Buffer.from("8c5f96f18f918141834a835e834a836982c682d082e782aa82c8", "hex");

it("reads a long file to its end, and says so when it does not fit", () => {
  const long = "가나다 ".repeat(2000) + "끝에 있는 위약금 조항";
  expect(text("계약서.txt", Buffer.from(long))).toBe(`Attached file: 계약서.txt\n${long}`);
  const cut = text("계약서.txt", Buffer.from(long), "text/plain", 700);
  expect(cut).not.toContain("위약금"); expect(cut).not.toContain("\ufffd");
  expect(cut).toMatch(/\[Only the start of this file is here, about \d+% of it\. .*Say so/s);
});

it("reads the letters that Windows writes in Korea and Japan, and those of Excel", () => {
  expect(text("a.csv", KOREAN, "text/csv")).toContain("계약서, 보증금은 돌려준다");
  expect(text("b.txt", JAPANESE)).toContain("契約書、カタカナとひらがな");
  expect(text("c.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("이름\t금액", "utf16le")]))).toContain("이름\t금액");
  expect(text("d.txt", Buffer.from("\ufeff이름"))).toBe("Attached file: d.txt\n이름");
  expect(text("f.txt", Buffer.concat([Buffer.from("가나다 ".repeat(50)), Buffer.from([0xff]), Buffer.from("끝")]))).toMatch(/가나다 \ufffd끝$/);
  // Cut in the middle of a letter, it is still the same writing.
  expect(text("e.txt", Buffer.concat(Array(3000).fill(KOREAN) as Buffer[]), "text/plain", 701)).toContain("보증금은 돌려준다계약서");
});

it("goes by what is in a file whose type nobody knows, such as Markdown on a Mac", () => {
  expect(text("노트.md", Buffer.from("# 회의\n결정: 금요일 출시"), "application/octet-stream")).toContain("결정: 금요일 출시");
  for (const [name, bytes, type] of [["a.pdf", Buffer.from("%PDF-1.7 plain"), "application/pdf"], ["b.hwp", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), "application/octet-stream"], ["c.pdf", Buffer.from("%PDF-1.7 plain"), "application/octet-stream"], ["d.png", Buffer.from("x"), "image/png"]] as const) {
    expect(text(name, bytes, type)).toBe(`Attached file: ${name}\n${NOT_READ}`);
  }
  expect(attachedSnippet({ name: "e.txt", mimeType: "text/plain", kind: "file" }, Buffer.alloc(0), 100)).toBe("Attached file: e.txt\n[The file is empty.]");
});

it("gives the model on Home all of a contract, and tells it which file it cannot read", async () => {
  const desk = new HomeDesk();
  vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  try {
    await desk.open();
    const upload = async (name: string, mimeType: string, bytes: Buffer) => (await desk.send("POST", "/api/upload", { name, mimeType, contentBase64: bytes.toString("base64") })).data.attachment.id as string;
    const attachmentIds = [await upload("계약서.txt", "text/plain", Buffer.from(`${"제1조 (목적) 이 계약은 가상의 집에 대한 것이다.\n".repeat(80)}제81조 위약금은 십만 원이다.`)), await upload("도면.pdf", "application/pdf", Buffer.from("%PDF-1.7"))];
    expect((await (await desk.ask("이 계약서에 위약금이 얼마야?", { attachmentIds })).reply).status).toBe(200);
    const got = desk.runs().at(-1)!.input;
    for (const words of ["제81조 위약금은 십만 원이다.", "도면.pdf", "Solum cannot read what is in this file"]) expect(got).toContain(words);
    // The next question is about the same file, which went along only once. The model knows that there was one.
    await (await desk.ask("그건 몇 조에 있어?")).reply;
    expect(desk.runs().at(-1)!.input).toMatch(/Attached to this message then: .*계약서\.txt.*도면\.pdf.*ask the user to attach it again/);
  } finally { await desk.close(); vi.unstubAllEnvs(); }
});

/** Letters of the header of a bank, as Windows writes them in Korea and Japan, and the word 中国,数据 as it does in China. */
const BANK = Buffer.from("b0c5b7a1c0cf2cc3e2b1ddbed72cc0d4b1ddbed72cc0dcbed70d0a", "hex"), NAMES = Buffer.from("96bc914f2c8f5a8f8a0d0a", "hex"), CHINA = Buffer.from("d6d0b9fa2ccafdbedd0d0a", "hex");
const withRows = (header: Buffer, count: number) => Buffer.concat([header, Buffer.from("2026-12-31,150000,0,2350000\r\n".repeat(count))]);

it.each([1, 5, 20, 400])("reads the header of a CSV that has %i rows of numbers below it", (rows) => {
  for (const type of ["text/csv", "application/octet-stream", "application/vnd.ms-excel"]) {
    expect(text("a.csv", withRows(BANK, rows), type)).toMatch(/^Attached file: a\.csv\n거래일,출금액,입금액,잔액\r\n2026-12-31,150000/);
    // No kana in it.
    expect(text("b.csv", withRows(NAMES, rows), type)).toMatch(/^Attached file: b\.csv\n名前,住所\r\n2026-12-31,150000/);
  }
});

it("takes only what reads like Korean or Japanese for that, and not other text with letters that nobody can read", () => {
  // "it’s", "déjà", "Straße" as Windows writes them in the West, and Chinese. Some of their bytes stand for a letter of Korea or Japan too.
  for (const [bytes, wrong] of [[Buffer.from("it\x92s a caf\xe9table, d\xe9j\xe0, Stra\xdfe. ".repeat(3), "latin1"), /[가-힣一-龥ァ-ンｦ-ﾟ]/], [Buffer.from("it\x92s here", "latin1"), /[가-힣一-龥]/], [withRows(CHINA, 5), /[가-힣ｦ-ﾟ]/]] as const) {
    expect(text("a.txt", bytes)).toContain("\ufffd"); expect(text("a.txt", bytes)).not.toMatch(wrong);
  }
  // Weekdays alone in their cells, a name of a bank in narrow letters, and UTF-8 of Japan with one broken letter.
  expect(text("a.csv", Buffer.from("bff92cc8ad2cbcf62cb8f1", "hex"))).toContain("월,화,수,목");
  expect(text("b.csv", Buffer.from("8c8e2c89ce2c9085", "hex"))).toContain("月,火,水");
  expect(text("c.csv", Buffer.from("93fa95742ccccc2dbad02cccd8bad020c0db", "hex"))).toMatch(/日付,ﾌﾌ-ｺﾐ,ﾌﾘｺﾐ ﾀﾛ/);
  expect(text("d.txt", Buffer.concat([Buffer.from("あいうえお、これは日本語です。"), Buffer.from([0x82]), Buffer.from("終わり")]))).toMatch(/日本語です。\ufffd終わり$/);
});

it("reads the syllables too that only Windows has, also in a small part of a file", () => {
  // "어제 먹은 펩시, 똠얌꿍, 햏" and its last syllable cut in two.
  const dishes = Buffer.from("beeec1a620b8d4c0ba20c6e9bdc32c208c63bee4b2e12c20c164", "hex");
  expect(text("a.txt", dishes)).toContain("어제 먹은 펩시, 똠얌꿍, 햏");
  expect(text("a.txt", dishes.subarray(0, -1))).toMatch(/펩시, 똠얌꿍, $|펩시, 똠얌꿍,$/);
});

it("reads UTF-16 that does not say so, whichever end comes first", () => {
  const little = Buffer.from("이름,금액\r\n김 철수,3", "utf16le"), big = Buffer.from(little).swap16();
  for (const bytes of [little, big, Buffer.from("name,sum", "utf16le")]) for (const type of ["text/csv", "application/octet-stream"]) expect(text("a.csv", bytes, type)).toMatch(/^Attached file: a\.csv\n(?:이름,금액\r\n김 철수,3|name,sum)$/);
});

it("says of a file of Word, Excel or PowerPoint that it cannot be read, in place of its bytes", () => {
  // A zip as Office writes it: a header, the name of a part, and packed bytes.
  const packed = Buffer.concat([Buffer.from("504b0304140006000800000021", "hex"), Buffer.from("[Content_Types].xml word/document.xml ".repeat(200))]), old = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(40), Buffer.from("Workbook".repeat(100))]);
  const office = "application/vnd.openxmlformats-officedocument.";
  for (const [name, type, bytes] of [["a.docx", `${office}wordprocessingml.document`, packed], ["b.xlsx", `${office}spreadsheetml.sheet`, packed], ["c.pptx", `${office}presentationml.presentation`, packed], ["d.docx", "application/octet-stream", packed], ["e.csv", "text/csv", packed],
    ["f.odt", "application/vnd.oasis.opendocument.text", packed], ["g.doc", "application/msword", old], ["h.xls", "application/vnd.ms-excel", old], ["i.log", "text/plain", Buffer.from("a\0\0\0\0b")]] as const) {
    expect(text(name, bytes, type)).toBe(`Attached file: ${name}\n${NOT_READ}`);
  }
  // What really is text of that kind stays readable.
  for (const type of ["application/xml", "image/svg+xml", "application/ld+json", "application/json; charset=utf-8", "application/x-yaml", "application/javascript"]) expect(text("a", Buffer.from("<a>금액</a>"), type)).toContain("<a>금액</a>");
});

it("shares a small window among many files, and gives each of them something in a large one", () => {
  expect(roomForEach(1)).toBe(20_000); expect(roomForEach(100)).toBe(700); expect(roomForEach(1, 4096)).toBe(1365);
  expect(10 * roomForEach(10, 4096)).toBeLessThanOrEqual(1365);
});

/** A made-up Ollama with a model that has the usual window. */
async function withOllama(work: (desk: HomeDesk, got: () => { system: string; prompt: string }[]) => Promise<void>) {
  const got: { system: string; prompt: string }[] = [], desk = new HomeDesk();
  const ollama = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/api/tags") { res.end(JSON.stringify({ models: [{ name: "small:latest" }] })); return; }
    if (req.url !== "/api/chat") { res.writeHead(404).end("{}"); return; }
    const { messages } = JSON.parse(body) as { messages: { role: string; content: string }[] }, of = (role: string) => messages.filter((one) => one.role === role).map(({ content }) => content).join("\n");
    got.push({ system: of("system"), prompt: of("user") });
    res.end(JSON.stringify({ message: { content: "From here." } }));
  });
  await new Promise<void>((resolve) => { ollama.listen(0, "127.0.0.1", resolve); });
  vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`);
  try { desk.program("ollama"); await desk.open(); await work(desk, () => got); } finally { await desk.close(); ollama.closeAllConnections(); ollama.close(); vi.unstubAllEnvs(); }
}
const LONG = `${"제1조 (목적) 이 계약은 가상의 집에 대한 것이다.\n".repeat(900)}끝`, FILE = "계약서.txt";
const uploaded = async (desk: HomeDesk) => [(await desk.send("POST", "/api/upload", { name: FILE, mimeType: "text/plain", contentBase64: Buffer.from(LONG).toString("base64") })).data.attachment.id as string];
/** The whole request fits, and it says that only the start of the file is there. */
const fits = (got: { system: string; prompt: string }[], share = 0.9) => {
  const { system, prompt } = got.findLast(({ prompt }) => prompt.includes("제1조"))!;
  expect(tokensOf(system + prompt)).toBeLessThan(4096 * share); expect(prompt).toContain("Only the start of this file is here");
};

it("gives a model of this computer only what it can take of a long file, whoever has picked it", () => withOllama(async (desk, got) => {
  const attachmentIds = await uploaded(desk);
  // By Quota, by what could be chosen once, for a message that stays here, in private mode, and by name.
  updateSettings(desk.ctx!.db, { models: { providerPriority: ["ollama"], providersOff: ["claude"] } });
  for (const [private_, more] of [[false, { modelId: "quota" }], [false, { modelId: "auto_quota" }], [false, { modelId: "quota", onDevice: true }], [true, { modelId: "quota" }], [false, { modelId: "ollama/small:latest", onDevice: true }]] as const) {
    updateSettings(desk.ctx!.db, { privacy: { privateMode: private_, privateLocalOnly: private_ } });
    got().length = 0;
    const { status, data } = await (await desk.ask("무슨 계약이야?", { ...more, attachmentIds })).reply;
    expect(status, JSON.stringify(data)).toBe(200); expect(data.modelUsed).toBe("ollama/small:latest");
    fits(got());
    // What is kept with the answer is what went along.
    expect(data.contextSnippets[0]).toContain("Only the start of this file is here"); expect(tokensOf(data.contextSnippets[0])).toBeLessThan(1600);
  }
}), 60_000);

it("gives all of it to a service that Quota picks although a model of this computer is in the list, and less to that one when the service cannot answer", () => withOllama(async (desk, got) => {
  const attachmentIds = await uploaded(desk), ask = async (body: object) => { const { status, data } = await desk.send("POST", "/api/chat", { message: "무슨 계약이야?", attachmentIds, ...body }); expect(status, JSON.stringify(data)).toBe(200); return data; };
  updateSettings(desk.ctx!.db, { models: { providerPriority: ["claude", "ollama"], whenOffline: "local" } });
  expect((await ask({ modelId: "quota" })).modelUsed).toBe("claude");
  expect(tokensOf(desk.runs().at(-1)!.input)).toBeGreaterThan(15_000); expect(got()).toEqual([]);
  // It has its limit, so the next one of the list answers.
  desk.play([{ when: "", error: "You've hit your session limit · resets 3am (UTC)" }]);
  expect((await ask({ modelId: "quota" })).modelUsed).toBe("ollama/small:latest"); fits(got());
  // It was picked by name and cannot be reached, and a model here stands in for it.
  got().length = 0; desk.play([{ when: "", refused: true }]);
  expect((await ask({ modelId: "claude" })).modelUsed).toBe("ollama/small:latest"); fits(got());
}), 60_000);

it("does the same in incognito", () => withOllama(async (desk, got) => {
  updateSettings(desk.ctx!.db, { models: { providerPriority: ["ollama"], providersOff: ["claude"] } });
  expect((await desk.send("PUT", "/api/incognito", {})).status).toBe(200);
  const attachmentIds = await uploaded(desk);
  for (const more of [{ modelId: "quota" }, { modelId: "quota", onDevice: true }]) {
    got().length = 0;
    const { status, data } = await desk.send("POST", "/api/chat", { message: "무슨 계약이야?", attachmentIds, ...more });
    expect(status, JSON.stringify(data)).toBe(200); fits(got());
  }
}), 60_000);

it("leaves room for the answer when there is a long chat before the file", () => withOllama(async (desk, got) => {
  const modelId = "ollama/small:latest";
  for (let turn = 0; turn < 6; turn++) expect((await (await desk.ask(`${turn} ${"가나다라 ".repeat(60)}`, { modelId, onDevice: true })).reply).status).toBe(200);
  got().length = 0;
  expect((await (await desk.ask("무슨 계약이야?", { modelId, onDevice: true, attachmentIds: await uploaded(desk) })).reply).status).toBe(200);
  fits(got(), 0.8);
}), 60_000);
