import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { answerChatFromWeb } from "../models/chatSources.js";
import { answerFromRecords } from "../models/recordAnswers.js";
import { answerChat, type ChatRequest } from "../models/routing.js";
import { SentLog } from "../models/sentLog.js";
import { updateSettings } from "../settings/settings.js";
import { Conversations } from "../db/conversations.js";
import { outgoingCover, PrivateCover, tryPrivateMode } from "./privateMode.js";
import { inPrivatePlace } from "./privatePlace.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

const MAIL = "minsu.kim@example.com", PHONE = "010-1234-5678", CARD = "4111 1111 1111 1111", NAME = "김민수";

describe("what stands for a value", () => {
  it("is the same in the instructions, the prompt and what tools bring later, and comes back as the value", () => {
    const cover = new PrivateCover([NAME, "Alex Reed"]);
    const { system, prompt } = cover.hideRequest(`Write to ${MAIL}.`, `${NAME}에게 ${PHONE} 로 전화해. ${MAIL} is Alex Reed's.`);
    expect(prompt).toBe("[PERSON_1]에게 [PHONE_1] 로 전화해. [EMAIL_1] is [PERSON_2]'s."); expect(system).toMatch(/^Write to \[EMAIL_1\]\.\n\nPersonal data was taken out/);
    expect(cover.hide(`card ${CARD}, ${MAIL}, other@example.com`)).toBe("card [CARD_1], [EMAIL_1], [EMAIL_2]");
    expect(cover.show("[EMAIL_2] and [EMAIL_1], [PERSON_1]님, [PERSON_9]")).toBe(`other@example.com and ${MAIL}, ${NAME}님, [PERSON_9]`);
    expect(cover.counts).toEqual({ email: 2, phone: 1, card: 1, person: 2 });
    expect(cover.showIn({ path: "people/[PERSON_1].md", edits: [{ to: "[PHONE_1]" }], from: 3 })).toEqual({ path: `people/${NAME}.md`, edits: [{ to: PHONE }], from: 3 });
  });

  it("says nothing about it when there is nothing to take out", () => {
    expect(new PrivateCover([]).hideRequest("Rules", "Hello")).toEqual({ system: "Rules", prompt: "Hello" });
    expect(new PrivateCover([]).hideRequest("Rules", "Hello", true).system).toMatch(/^Rules\n\nPersonal data/);
  });

  it("leaves text of the user that looks the same as it was", () => {
    const cover = new PrivateCover([]);
    expect(cover.hideRequest("", `What is [EMAIL_1]? Ask ${MAIL}`).prompt).toBe("What is [EMAIL_1]? Ask [EMAIL_2]");
    const later = cover.hide("The page says [EMAIL_2]"); expect(later).not.toContain("[EMAIL_2]"); expect(cover.show(later)).toBe("The page says [EMAIL_2]");
    expect(cover.show("[EMAIL_1], [EMAIL_2]")).toBe(`[EMAIL_1], ${MAIL}`);
  });

  it("does not break an answer that a program reads", () => {
    const cover = new PrivateCover(['Kim "Min" Su']); cover.hide('Kim "Min" Su');
    expect(JSON.parse(cover.show('```json\n{"who":"[PERSON_1]"}\n```'.replace(/```(json)?/g, "")))).toEqual({ who: 'Kim "Min" Su' });
    expect(cover.show("It is [PERSON_1].")).toBe('It is Kim "Min" Su.');
  });
});

describe("a request in private mode", () => {
  let dir: string, db: OneDb, log: SentLog, ollama: Server | undefined, heard: string;
  const stats = { total: 0, tasks: 0, projects: 0, events: 0 };
  /** Writes down all that it gets, and answers with this. */
  function install(name: string, answer: string) {
    writeFileSync(join(dir, name), `#!${process.execPath}
      const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"); fs.appendFileSync(${JSON.stringify(join(dir, "got"))}, JSON.stringify([process.argv.slice(2), input]) + "\\n");
      console.log(JSON.stringify({ type: "result", is_error: false, result: process.argv.includes("WebSearch") ? '{"answer":"Ask [EMAIL_1]","pages":[]}' : ${JSON.stringify(answer)}, usage: { input_tokens: 7, output_tokens: 3 } }));`);
    runnable(join(dir, name));
  }
  const got = () => { try { return readFileSync(join(dir, "got"), "utf8"); } catch { return ""; } };
  const ask = (extra: Partial<ChatRequest> = {}) => answerChat(db, { message: `Write to ${NAME} at ${MAIL}`, modelId: "claude", contextSnippets: [`${NAME}: ${PHONE}`], recordStats: stats, history: [{ from: "user", text: `My card is ${CARD}` }], ...extra });
  const on = (more: object = {}) => updateSettings(db, { models: { providerPriority: ["claude", "ollama"] }, privacy: { privateMode: true, privateNames: [NAME], ...more } });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "solum-private-")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); log = new SentLog(db); heard = "";
    vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9"); install("claude", "Dear [PERSON_1], mail [EMAIL_1] or call [PHONE_1].");
  });
  afterEach(async () => { vi.unstubAllEnvs(); if (ollama) { ollama.closeAllConnections(); await new Promise((done) => ollama!.close(done)); ollama = undefined; } db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

  it("changes nothing while it is off", async () => {
    expect((await ask()).reply).toContain("[PERSON_1]"); for (const value of [MAIL, PHONE, CARD, NAME]) expect(got()).toContain(value);
    expect(log.list().entries[0]!.parts.some(({ kind }) => kind === "hidden")).toBe(false);
  });

  it("has no personal data for a model elsewhere, and gives the user an answer with all of it", async () => {
    on(); updateSettings(db, { privacy: { keepSentText: true } });
    const { reply } = await ask();
    for (const value of [MAIL, PHONE, "4111", NAME]) expect(got()).not.toContain(value);
    expect(reply).toMatch(new RegExp(`^Dear ${NAME}, mail ${MAIL} or call ${PHONE}`));
    const [entry] = log.list().entries;
    expect(entry!.parts.at(-1)).toEqual({ kind: "hidden", count: 4, kinds: { card: 1, person: 1, email: 1, phone: 1 } });
    // What is kept is what was sent. What stands for what is written down nowhere.
    expect(JSON.stringify(log.text(entry!.id))).toContain("[EMAIL_1]"); for (const value of [MAIL, PHONE, NAME]) expect(JSON.stringify([log.text(entry!.id), log.export("csv"), log.export("json")])).not.toContain(value);
    expect(log.export("csv")).toContain("hidden (4): card 1; ");
  });

  it("finds a value that begins a line of a note or an earlier message, although those go out as JSON", async () => {
    on(); install("claude", "Mail [EMAIL_1], call [PHONE_1].");
    const key = `sk-ant-api03-${"aB3dE6fG9hJ2".repeat(3)}`, line = `People\n${NAME}\nMin Su\n${MAIL}\n\t+82 10-9876-5432\r\n${key}`;
    updateSettings(db, { privacy: { privateNames: [NAME, "Min Su"] } });
    const { reply } = await ask({ message: "Who?", contextSnippets: [line], history: [{ from: "user", text: line }] });
    for (const value of [NAME, "Min Su", "minsu", "9876", key.slice(0, 20)]) expect(got()).not.toContain(value);
    // The line break before a value is none of it.
    expect(reply).toBe(`Mail ${MAIL}, call +82 10-9876-5432.`);
  });

  it("finds it in JSON within JSON too, as tools answer, and a name in a path of Windows", () => {
    const cover = new PrivateCover([NAME, "Nick"]), inner = JSON.stringify({ note: `Call\n${NAME}\n${MAIL}\n+82 10-9876-5432`, home: "C:\\Users\\nick\\notes" });
    const sent = cover.hide(JSON.stringify([{ text: JSON.stringify([inner]) }, { text: inner }]));
    for (const value of [NAME, "minsu", "9876", "nick"]) expect(sent).not.toContain(value);
    expect(JSON.parse(JSON.parse(sent)[1].text)).toEqual({ note: "Call\n[PERSON_1]\n[EMAIL_1]\n[PHONE_1]", home: "C:\\Users\\[PERSON_2]\\notes" });
    expect(cover.show("[EMAIL_1]")).toBe(MAIL);
  });

  it("finds a name as it stands in the name of a file", async () => {
    on(); updateSettings(db, { privacy: { privateNames: [NAME, "Alex Reed", "José Núñez"] } });
    // The Mac gives the names of files with each letter taken apart.
    const files = [`${NAME}_이력서.pdf`.normalize("NFD"), "2026-Alex_Reed.pdf", "alex-reed.txt", "José Núñez.docx".normalize("NFD")];
    await ask({ message: "Read these", contextSnippets: files.map((name) => `Attached document: ${name}`), history: [] });
    const sent = got().normalize("NFC");
    for (const value of [NAME, "Reed", "reed", "Núñez"]) expect(sent).not.toContain(value);
    expect(sent).toContain("_이력서.pdf");
  });

  it("finds a name in the answer of a tool server that writes Hangul in the escapes of JSON, and shows it as a name", async () => {
    on(); install("claude", "It is for [PERSON_1] and [PERSON_2].");
    const escapes = [...NAME].map((letter) => `\\u${letter.charCodeAt(0).toString(16)}`).join("");
    const { reply } = await ask({ message: "For whom?", contextSnippets: [], history: [], findings: `[{"text":${JSON.stringify(`{"to": "${escapes}\ub2d8"}`)}}, {"text": "${escapes}"}]` });
    expect(got()).not.toContain(escapes.slice(1)); expect(reply).toBe(`It is for ${NAME} and ${NAME}.`);
  });

  it("holds for a search of the web and of the records, too", async () => {
    on();
    const web = await answerChatFromWeb(db, { message: `Who is behind ${MAIL}?`, modelId: "claude" } as Parameters<typeof answerChatFromWeb>[1]).catch((error: Error) => error);
    expect(got()).toContain("WebSearch"); expect(got()).not.toContain(MAIL); expect(JSON.stringify(web)).not.toContain("[EMAIL_1]");
    await answerFromRecords(db, { question: `When did I write to ${MAIL}?`, modelId: "claude" }).catch(() => {});
    expect(got()).not.toContain(MAIL);
  });

  it("sends nothing when it is switched on while the request gets ready", async () => {
    let first = true;
    await expect(answerChat(db, { message: MAIL, modelId: "claude", contextSnippets: [], recordStats: stats }, { check: () => { if (first) on(); first = false; } })).rejects.toThrow("Private mode was switched on or made stricter just now");
    expect(got()).toBe(""); expect(log.list().entries).toEqual([]);
  });

  /** A made-up Ollama that has one model here. */
  async function here() {
    install("ollama", "");
    ollama = createServer((req, res) => {
      let body = ""; req.setEncoding("utf8").on("data", (part) => { body += part; }).on("end", () => {
        if (req.url === "/api/chat") heard += body;
        res.end(JSON.stringify(req.url === "/api/tags" ? { models: [{ name: "small", details: {} }] } : { message: { role: "assistant", content: "Here" }, done: true, prompt_eval_count: 1, eval_count: 1 }));
      });
    });
    await new Promise<void>((done) => ollama!.listen(0, "127.0.0.1", done)); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`);
  }

  it("leaves the words as they are for a model on this computer", async () => {
    await here(); on(); await ask({ modelId: "ollama/small" }); expect(heard).toContain(MAIL); expect(heard).toContain(NAME); expect(log.list().entries[0]).toMatchObject({ place: { at: "here" } });
  });

  it("can keep every request on this computer", async () => {
    await here(); on({ privateLocalOnly: true });
    await expect(ask()).rejects.toThrow("Private mode lets only models on this computer answer."); expect(got()).toBe("");
    expect((await ask({ modelId: "auto" })).modelUsed).toBe("ollama/small"); expect(got()).toBe("");
    // Only together with private mode.
    updateSettings(db, { privacy: { privateMode: false } }); await ask(); expect(got()).toContain(MAIL);
  });

  it("shows what would go out without sending or keeping anything", () => {
    updateSettings(db, { privacy: { privateNames: [NAME] } });
    expect(tryPrivateMode(db, `${NAME} ${MAIL} 서울시 중구`)).toEqual({ text: "[PERSON_1] [EMAIL_1] 서울시 중구", counts: { person: 1, email: 1 } });
    expect(got()).toBe(""); expect(log.list().entries).toEqual([]);
  });

  describe("in one place", () => {
    it("covers all that is asked there, also while the settings have it off, and nothing outside", async () => {
      updateSettings(db, { models: { providerPriority: ["claude"] } });
      await inPrivatePlace(() => true, async () => { await new Promise((done) => setTimeout(done, 5)); await ask({ message: `Mail ${MAIL}`, contextSnippets: [], history: [] }); });
      expect(got()).toContain("[EMAIL_1]"); expect(got()).not.toContain(MAIL);
      await ask({ message: `Mail ${MAIL}`, contextSnippets: [], history: [] }); expect(got()).toContain(MAIL);
    });

    it("cannot take away what the settings or a place around it say", async () => {
      on(); await inPrivatePlace(() => false, () => ask()); expect(got()).not.toContain(MAIL);
      updateSettings(db, { privacy: { privateMode: false } });
      await inPrivatePlace(() => true, () => inPrivatePlace(() => false, () => ask())); expect(got()).not.toContain(MAIL);
    });

    it("sends nothing when it is switched on there while the request gets ready", async () => {
      updateSettings(db, { models: { providerPriority: ["claude"] } });
      let now = false;
      await expect(inPrivatePlace(() => now, () => answerChat(db, { message: MAIL, modelId: "claude", contextSnippets: [], recordStats: stats }, { check: () => { now = true; } }))).rejects.toThrow("Private mode was switched on or made stricter just now");
      expect(got()).toBe("");
    });

    it("keeps out of later requests what a private message had, until that is deleted", async () => {
      updateSettings(db, { models: { providerPriority: ["claude"] } });
      const chats = new Conversations(db), turn = { message: `My name is Sarah Connor, ${PHONE}`, reply: `Noted: ${PHONE}`, modelUsed: "claude", onDevice: false, context: [], files: [] };
      const { id } = inPrivatePlace(() => true, () => chats.add(undefined, turn))!;
      expect(chats.turns(id)[0]!.privateMode).toBe(true);
      const history = chats.history(id, false);
      install("claude", "Call [PHONE_1].");
      // Private mode is off, so what is new goes out as it is.
      const { reply } = await ask({ message: `And ${MAIL}? Is Sarah Connor there?`, contextSnippets: [], history });
      expect(got()).not.toContain("1234"); expect(got()).not.toContain("Connor"); expect(got()).toContain(MAIL);
      expect(reply).toBe(`Call ${PHONE}.`); expect(log.list().entries[0]!.parts.at(-1)).toMatchObject({ kind: "hidden", count: 2 });
      chats.remove(id);
      expect(outgoingCover(db)).toBeUndefined(); await ask({ message: PHONE, contextSnippets: [], history: [] }); expect(got()).toContain(PHONE);
    });

    it("says nothing of private mode in a request that has nothing of a private message", async () => {
      updateSettings(db, { models: { providerPriority: ["claude"] } });
      inPrivatePlace(() => true, () => new Conversations(db).add(undefined, { message: PHONE, reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: [] }));
      await ask({ message: "Hello", contextSnippets: [], history: [] });
      expect(got()).not.toContain("Personal data was taken out"); expect(log.list().entries[0]!.parts.some(({ kind }) => kind === "hidden")).toBe(false);
    });
  });

  it("knows the people in the user's own events and notes by name, and forgets them with the record", () => {
    const { id } = db.createRecord({ type: "event", title: "Lunch with Ana Silva", provenance: "user_direct" });
    expect(tryPrivateMode(db, "What does Ana Silva like to eat?").text).toBe("What does [PERSON_1] like to eat?");
    db.deleteRecord(id); expect(tryPrivateMode(db, "What does Ana Silva like to eat?").text).toContain("Ana Silva");
  });
});
