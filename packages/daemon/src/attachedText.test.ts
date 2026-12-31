import { expect, it, vi } from "vitest";
import { attachedSnippet, NOT_READ } from "./attachedText.js";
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
