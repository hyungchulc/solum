import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { tokensOf, updateSettings } from "@solum/core";
import { expect, it, vi } from "vitest";
import { attachedFiles, roomFor, shares, snippetOf, type SeenFile } from "./attachedText.js";
import { madePdf, madePicture, readingProgram, smallPng } from "./fileHelper.testProgram.js";
import { HomeDesk } from "./homeTurns.testProgram.js";

const seen = (name: string, text: string, more: Partial<SeenFile> = {}): SeenFile => ({ meta: { name, kind: "file" }, kind: "text", text, pictures: [], looks: async () => [], ...more });
/** As it stands in a request, where the files are JSON. */
const asJson = (text: string) => JSON.stringify(text).slice(1, -1);
const LOOK = { mimeType: "image/jpeg", dataBase64: "/9j/" } as const;
const picture = (name: string, words = "", more: Partial<SeenFile> = {}) => seen(name, "", { meta: { name, kind: "image" }, kind: "picture", pictures: [1], looks: async (numbers) => numbers.map(() => LOOK), words: async () => ({ text: words }), ...more });

const upload = async (desk: HomeDesk, name: string, bytes: Buffer, mimeType = "application/octet-stream") => (await desk.send("POST", "/api/upload", { name, mimeType, contentBase64: bytes.toString("base64") })).data.attachment.id as string;

it("gives a long file to its end, and says so when it does not fit", () => {
  const long = "가나다 ".repeat(2000) + "끝에 있는 위약금 조항";
  expect(snippetOf(seen("계약서.txt", long), 20_000)).toBe(`Attached file: 계약서.txt\n${long}`);
  const cut = snippetOf(seen("계약서.txt", long), 700);
  expect(cut).not.toContain("위약금"); expect(cut).not.toContain("\ufffd"); expect(tokensOf(cut)).toBeLessThan(800);
  expect(cut).toMatch(/\[Only the start of this file is here, about \d+% of it\. .*Say so/s);
  // What was read is only a part of it already.
  expect(snippetOf(seen("log.txt", "a b c", { share: 0.25 }), 700)).toMatch(/^Attached file: log\.txt\na b c\n\[Only the start of this file is here, about 25% of it\./);
  expect(snippetOf(seen("book.pdf", "a b c", { kind: "pdf", cut: true }), 700)).toContain("[Only the start of this file is here. The rest did not fit.");
});

it("gives each sheet of a workbook its share, so that a long one leaves room for the next", () => {
  const book = snippetOf(seen("Budget.xlsx", `[Sheet "Log"]\n${"1\t2\t3\n".repeat(4000)}\f[Sheet "Sum"]\nTotal\t4711`, { kind: "office" }), 1000);
  expect(book).toContain("Total\t4711"); expect(book).toMatch(/\[Only the start of this part is here, about \d+% of it\./); expect(tokensOf(book)).toBeLessThan(1200);
});

it("says in a plain sentence why there is nothing of a file", () => {
  expect(snippetOf(seen("a.txt", "", { why: "empty" }), 100)).toBe("Attached file: a.txt\n[The file is empty.]");
  for (const [why, says] of [["locked", "A password protects this file"], ["damaged", "This file is damaged"], ["tooLarge", "too large for Solum to read"], ["elsewhere", "cannot read files of this kind on this computer"], ["unknown", "Solum cannot read what is in this file"], ["unheard", "could not write down what is said"]] as const) {
    expect(snippetOf(seen("a.pdf", "", { kind: "pdf", why }), 100)).toMatch(new RegExp(`^Attached file: a\\.pdf\n\\[.*${says}.*only its name is here\\. Say so when`));
  }
});

it("says of a sound how long it is and that words can be wrong, and of a film what is seen in it and when", async () => {
  expect(snippetOf(seen("memo.m4a", "안녕하세요", { kind: "sound", note: "[It is 0:08 long.]" }), 700)).toBe("Attached recording: memo.m4a\n[It is 0:08 long.]\n안녕하세요");
  expect(snippetOf(seen("memo.m4a", "", { kind: "sound", why: "empty" }), 700)).toMatch(/^Attached recording: memo\.m4a\n\[Solum has heard nobody speak in this file, so only its name is here\. Say so/);
  const film = (more: Partial<SeenFile> = {}) => attachedFiles([seen("clip.mp4", "Welcome.", { kind: "film", pictures: [2.5, 62.5], looks: async (numbers) => numbers.map(() => LOOK), ...more })], { sees: async (modelId) => modelId === "claude" })!;
  expect((await film().to("claude")).texts).toEqual(["Attached film: clip.mp4\n[What is seen in it at 00:02, 01:02 is attached as pictures 1, 2. Look at them.]\nWelcome."]);
  expect((await film().to("agy")).texts).toEqual(["Attached film: clip.mp4\n[You cannot see what is shown in it. Say so when the message is about that.]\nWelcome."]);
  expect((await film({ text: "", why: "empty" }).to("agy")).texts[0]).toMatch(/^Attached film: clip\.mp4\n\[Solum has heard nobody speak in this file, so only its name is here\./);
  // Its pictures are worth something without what is said in it.
  expect((await film({ text: "", why: "unheard" }).to("claude")).texts[0]).toMatch(/Look at them\.\]\n\[Solum could not write down what is said in this file\. Say so when the message is about what is said in it\.\]$/);
});

it("lets who sees pictures look at them, and gives everybody else the words in them and the truth", async () => {
  const files = attachedFiles([picture("boat.jpg", "Hafen 7"), seen("notes.txt", "Zug um 9:40"), picture("plain.png")], { sees: async (modelId) => modelId === "claude" })!;
  expect(files.pictures).toBe(true);
  const eye = await files.to("claude");
  expect(eye.images).toEqual([{ ...LOOK, name: "boat.jpg" }, { ...LOOK, name: "plain.png" }]);
  expect(eye.texts).toEqual(["Attached image: boat.jpg\n[It is attached as picture 1. Look at it.]", "Attached file: notes.txt\nZug um 9:40", "Attached image: plain.png\n[It is attached as picture 2. Look at it.]"]);
  const blind = await files.to("agy");
  expect(blind.images).toBeUndefined();
  expect(blind.texts[0]).toBe("Attached image: boat.jpg\n[You cannot see this picture. This is only the text that Solum has read in it. Say so when the message is about anything else in it.]\nHafen 7");
  expect(blind.texts[2]).toBe("Attached image: plain.png\n[You cannot see this picture. Solum has found no text in it. Say so when the message is about what is on it.]");
  // What nobody can turn into a picture is no picture that somebody sees.
  const broken = await attachedFiles([picture("torn.jpg", "", { looks: async () => [undefined], words: async () => ({ text: "", why: "damaged" }) })], { sees: async () => true })!.to("claude");
  expect(broken).toEqual({ texts: [expect.stringContaining("This file is damaged")] });
});

it("shows pages without text as pictures, says which, and takes turns between files when there are too many", async () => {
  const scan = (name: string, pages: number[]) => seen(name, "[Page 1]\nEins", { kind: "pdf", note: "[It has 30 pages.]", pictures: pages, looks: async (numbers) => numbers.map((number) => ({ ...LOOK, dataBase64: `page${number}` })) });
  const files = attachedFiles([scan("long.pdf", Array.from({ length: 30 }, (_, index) => index + 1)), picture("boat.jpg")], { sees: async () => true })!, { texts, images } = await files.to("claude");
  expect(images!.map(({ name, dataBase64 }) => [name, dataBase64])).toEqual([...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((page) => ["long.pdf", `page${page}`]), ["boat.jpg", LOOK.dataBase64]]);
  expect(texts[0]).toBe("Attached file: long.pdf\n[It has 30 pages.]\n[Pages 1 to 9 are attached as pictures 1 to 9, because there is no text in them but only a picture. Look at them.]\n[You cannot see pages 10 to 30, which are only a picture. What is written there was read by Solum.]\n[Page 1]\nEins");
  expect(texts[1]).toContain("[It is attached as picture 10. Look at it.]");
  // Those of a mark on the screen come first and are counted.
  expect((await attachedFiles([picture("boat.jpg")], { sees: async () => true, before: 2 })!.to("claude")).texts[0]).toContain("picture 3");
  expect((await attachedFiles([picture("boat.jpg")], { sees: async () => true })!.and([picture("old.jpg", "", { earlier: true })]).to("claude")).texts).toEqual([expect.stringContaining("picture 1."), "From an earlier message. Attached image: old.jpg\n[It is attached as picture 2. Look at it.]"]);
});

it("gives a long file what the model has room for, shares a small window among many, and leaves what one does not need to the others", () => {
  expect(roomFor(1)).toBe(120_000); expect(roomFor(1, 1_000_000)).toBe(120_000); expect(roomFor(1, 200_000)).toBe(66_666); expect(roomFor(1, 4096)).toBe(1365); expect(roomFor(10, 4096)).toBe(1365);
  expect(shares([10, 1000, 1000], 1000)).toEqual([10, 495, 495]); expect(shares([10, 20], 1000)).toEqual([10, 20]);
});

it("gives the model on Home all of a contract, and tells it which file it cannot read", async () => {
  const desk = new HomeDesk();
  vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  try {
    await desk.open();
    const attachmentIds = [await upload(desk, "계약서.txt", Buffer.from(`${"제1조 (목적) 이 계약은 가상의 집에 대한 것이다.\n".repeat(80)}제81조 위약금은 십만 원이다.`), "text/plain"), await upload(desk, "도면.pdf", Buffer.from("%PDF-1.7"), "application/pdf")];
    expect((await (await desk.ask("이 계약서에 위약금이 얼마야?", { attachmentIds })).reply).status).toBe(200);
    const [plan, answer] = desk.runs().slice(-2);
    // Who only looks for what else is needed knows that they are there, and the next one has them.
    expect(JSON.parse(plan!.input)).toMatchObject({ files: ["계약서.txt", "도면.pdf"] }); expect(plan!.input).not.toContain("위약금은 십만 원이다");
    for (const words of ["제81조 위약금은 십만 원이다.", "도면.pdf", "Solum cannot read files of this kind on this computer"]) expect(answer!.input).toContain(words);
  } finally { await desk.close(); vi.unstubAllEnvs(); }
});

it("has the files of earlier messages for a question about them, when the model asks for them", async () => {
  const desk = new HomeDesk();
  vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  try {
    await desk.open();
    const contract = await upload(desk, "계약서.txt", Buffer.from("제81조 위약금은 십만 원이다."), "text/plain"), list = await upload(desk, "목록.txt", Buffer.from("의자 네 개"), "text/plain");
    for (const [message, id] of [["이 계약서 좀 봐줘", contract], ["이 목록은?", list]] as const) expect((await (await desk.ask(message, { attachmentIds: [id] })).reply).status).toBe(200);
    desk.play([{ when: "몇 조", raw: '{"tool":"open_files","names":["계약서.txt"]}', say: ["제81조입니다."] }]);
    const before = desk.runs().length, { data } = await (await desk.ask("그건 몇 조에 있어?")).reply;
    expect(data.reply).toBe("제81조입니다.");
    const [plan, answer] = desk.runs().slice(before);
    expect(JSON.parse(plan!.input).earlierFiles).toEqual(["목록.txt", "계약서.txt"]); expect(plan!.input).toMatch(/Attached to this message then: .*계약서\.txt.*Do not guess it/); expect(plan!.input).not.toContain("위약금은");
    expect(answer!.input).toContain(asJson("From an earlier message. Attached file: 계약서.txt\n제81조 위약금은 십만 원이다.")); expect(answer!.input).not.toContain("의자 네 개");
    // One that does not say which means the last ones. And one that needs none answers at once.
    desk.play([{ when: "다시", raw: '{"tool":"open_files"}', say: ["Fine."] }, { when: "고마워", say: ["천만에요."] }]);
    await (await desk.ask("다시 봐줘")).reply; expect(desk.runs().at(-1)!.input).toContain("의자 네 개");
    const count = desk.runs().length; expect((await (await desk.ask("고마워")).reply).data.reply).toBe("천만에요."); expect(desk.runs()).toHaveLength(count + 1);
  } finally { await desk.close(); vi.unstubAllEnvs(); }
});

/** A made-up Ollama with a model that has the usual window. `says` is its answer to this request. */
async function withOllama(work: (desk: HomeDesk, got: () => { system: string; prompt: string; images?: string[] }[]) => Promise<void>, { vision = false, says = () => "From here." }: { vision?: boolean; says?(prompt: string): string } = {}) {
  const got: { system: string; prompt: string; images?: string[] }[] = [], desk = new HomeDesk();
  const ollama = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/api/tags") { res.end(JSON.stringify({ models: [{ name: "small:latest" }] })); return; }
    if (req.url === "/api/show" && vision) { res.end(JSON.stringify({ capabilities: ["completion", "vision"] })); return; }
    if (req.url !== "/api/chat") { res.writeHead(404).end("{}"); return; }
    const { messages } = JSON.parse(body) as { messages: { role: string; content: string; images?: string[] }[] }, of = (role: string) => messages.filter((one) => one.role === role).map(({ content }) => content).join("\n"), images = messages.flatMap(({ images = [] }) => images);
    got.push({ system: of("system"), prompt: of("user"), ...(images.length && { images }) });
    res.end(JSON.stringify({ message: { content: says(of("user")) } }));
  });
  await new Promise<void>((resolve) => { ollama.listen(0, "127.0.0.1", resolve); });
  vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`);
  try { desk.program("ollama"); await desk.open(); await work(desk, () => got); } finally { await desk.close(); ollama.closeAllConnections(); ollama.close(); vi.unstubAllEnvs(); }
}
const LONG = `${"제1조 (목적) 이 계약은 가상의 집에 대한 것이다.\n".repeat(900)}끝`, FILE = "계약서.txt";
const uploaded = async (desk: HomeDesk) => [await upload(desk, FILE, Buffer.from(LONG), "text/plain")];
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

// Only the Mac app has the program that makes a picture of any file.
const onMac = it.skipIf(process.platform === "win32");
/** What the stand-in makes of a picture, or of a page, as it goes to a model. */
const made = (text: string) => Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.from(text)]).toString("base64");
const withReader = (desk: HomeDesk) => { const program = readingProgram(join(desk.dir, "app")); desk.ctx!.fileReading.readWith(program.helper); return program; };

onMac("shows Claude Code an attached photo and the pages of a scan with nothing asked, and says so in what left the computer", () => withOllama(async (desk) => {
  withReader(desk);
  const attachmentIds = [await upload(desk, "boat.heic", madePicture({ shows: "a boat", words: "Hafen 7" }), "image/heic"), await upload(desk, "scan.pdf", madePdf(["Erste Seite", { looked: "둘째 쪽" }]), "application/pdf")];
  const { status, data } = await (await desk.ask("뭐가 보여?", { attachmentIds })).reply;
  expect(status, JSON.stringify(data)).toBe(200); expect(data.waiting).toBeUndefined();
  const { pictures, input } = desk.runs().at(-1)!;
  expect(pictures).toEqual([made("Upright: a boat"), made("Page 2")]);
  for (const words of ["Attached image: boat.heic\n[It is attached as picture 1. Look at it.]", "[It has 2 pages.]\n[Page 2 is attached as picture 2", "[Page 1]\nErste Seite\n\n[Page 2]\n둘째 쪽"]) expect(input).toContain(asJson(words));
  // It sees it, so nobody has to read it out.
  expect(input).not.toContain("Hafen 7");
  const { entries } = (await desk.send("GET", "/api/sent?limit=1")).data;
  expect(entries[0].parts).toContainEqual(expect.objectContaining({ kind: "pictures", names: ["boat.heic", "scan.pdf"] }));
}));

onMac("gives every window a picture that it can show, and as it is only where nothing can make another one of it", () => withOllama(async (desk) => {
  const picture = (start: string, shows: string) => Buffer.concat([Buffer.from(start, "latin1"), madePicture({ shows }).subarray(8)]), shown = async (id: string) => { const { status, data } = await desk.send("GET", `/api/attachments/${id}/image`); return data.dataUrl?.split(",") ?? status; };
  const files = [picture("\0\0\0\x18ftypheic", "a boat"), picture("BM\0\0\0\0\0\0\0\0", "a tent"), smallPng()], [boat, tent, dot] = [await upload(desk, "boat.heic", files[0]!, "image/heic"), await upload(desk, "tent.bmp", files[1]!, "image/bmp"), await upload(desk, "dot.png", files[2]!, "image/png")];
  // Only macOS can show this one.
  expect(await shown(boat)).toEqual(["data:image/heic;base64", files[0]!.toString("base64")]); expect(await shown(tent)).toBe(415);
  withReader(desk);
  expect([await shown(boat), await shown(tent)]).toEqual([["data:image/jpeg;base64", made("Upright: a boat")], ["data:image/jpeg;base64", made("Upright: a tent")]]);
  expect(await shown(dot)).toEqual(["data:image/png;base64", files[2]!.toString("base64")]);
}));

onMac("keeps its promise about what stays here: no service gets the picture then, and private mode sends only its words", () => withOllama(async (desk, got) => {
  withReader(desk);
  const attachmentIds = [await upload(desk, "boat.heic", madePicture({ shows: "a boat", words: "Hafen 7" }), "image/heic")], ask = async (more: object) => { const { status, data } = await (await desk.ask("뭐가 보여?", { attachmentIds, ...more })).reply; expect(status, JSON.stringify(data)).toBe(200); return data; };
  updateSettings(desk.ctx!.db, { models: { providerPriority: ["claude", "ollama"] } });
  expect((await ask({ modelId: "quota", onDevice: true })).modelUsed).toBe("ollama/small:latest");
  expect(got().at(-1)).toMatchObject({ images: [made("Upright: a boat")] }); expect(desk.runs()).toEqual([]);
  updateSettings(desk.ctx!.db, { privacy: { privateMode: true } });
  await ask({});
  const { pictures, input } = desk.runs().at(-1)!;
  expect(pictures).toEqual([]); expect(input).toContain("You cannot see this picture. This is only the text that Solum has read in it."); expect(input).toContain("Hafen 7");
}, { vision: true }));

onMac("goes with Quota to one that sees pictures, and has the photo for the next question, too", () => withOllama(async (desk, got) => {
  withReader(desk);
  desk.program("agy");
  updateSettings(desk.ctx!.db, { models: { providerPriority: ["antigravity", "ollama"], providersOff: ["claude"] } });
  const attachmentIds = [await upload(desk, "boat.heic", madePicture({ shows: "a boat" }), "image/heic")];
  const first = (await (await desk.ask("왼쪽에 뭐가 있어?", { modelId: "quota", attachmentIds })).reply).data;
  expect(first.modelUsed).toBe("ollama/small:latest"); expect(first.routing.reason).toContain("It can look at the picture."); expect(got().at(-1)!.images).toHaveLength(1);
  const next = (await (await desk.ask("그럼 오른쪽은?", { modelId: "quota" })).reply).data;
  expect(next.modelUsed).toBe("ollama/small:latest");
  expect(got().at(-1)).toMatchObject({ images: [made("Upright: a boat")], prompt: expect.stringContaining(asJson("From an earlier message. Attached image: boat.heic\n[It is attached as picture 1. Look at it.]")) });
}, { vision: true, says: (prompt) => (prompt.includes('"earlierFiles"') ? '{"tool":"open_files","names":["boat.heic"]}' : "From here.") }));

onMac("has the photo in incognito as well, also for the next question, and writes nothing of it down", () => withOllama(async (desk, got) => {
  withReader(desk);
  expect((await desk.send("PUT", "/api/incognito", {})).status).toBe(200);
  const attachmentIds = [await upload(desk, "boat.heic", madePicture({ shows: "a boat" }), "image/heic")], modelId = "ollama/small:latest";
  const first = (await desk.send("POST", "/api/chat", { message: "왼쪽에 뭐가 있어?", attachmentIds, modelId })).data;
  expect(got().at(-1)!.images).toEqual([made("Upright: a boat")]);
  await desk.send("POST", "/api/chat", { message: "그럼 오른쪽은?", modelId, conversationId: first.conversation.id });
  expect(got().at(-1)).toMatchObject({ images: [made("Upright: a boat")], prompt: expect.stringContaining("From an earlier message. Attached image: boat.heic") });
  expect(desk.ctx!.db.sqlite.prepare("SELECT count(*) AS n FROM attachment_texts").get()!.n).toBe(0);
}, { vision: true }));
