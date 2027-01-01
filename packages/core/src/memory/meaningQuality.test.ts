import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { MemoryHub } from "./memoryHub.js";
import { MeaningIndex, meaningConsent, type MeaningEmbed } from "./meaningSearch.js";
import type { RetrievalOptions } from "./retrieval.js";

/**
 * A stand-in for the service with a small hand-made vocabulary: two disjoint groups of words per idea, one that the pages
 * use and one that the questions use. A page and a question about the same idea point the same way, whatever language they
 * are in, and share no word. It stands in for what a real embedding model learned, and is no measure of that model.
 */
const IDEAS: Record<string, { pages: string[]; questions: string[] }[]> = {
  en: [
    { pages: ["flight", "airport", "boarding pass", "luggage"], questions: ["plane", "trip", "ticket", "suitcase"] },
    { pages: ["dentist", "clinic", "treatment", "tooth"], questions: ["doctor", "appointment", "hospital", "checkup"] },
    { pages: ["rent", "landlord", "transfer", "invoice"], questions: ["payment", "apartment", "lease", "bill"] },
    { pages: ["recipe", "kitchen", "ingredient", "oven"], questions: ["dinner", "cook", "meal", "dish"] },
    { pages: ["garden", "seed", "flower", "soil"], questions: ["plant", "water", "yard", "bloom"] },
    { pages: ["tire", "mechanic", "garage", "brake"], questions: ["car", "repair", "inspection", "vehicle"] },
    { pages: ["exam", "lecture", "syllabus", "professor"], questions: ["study", "class", "test", "course"] },
    { pages: ["moving", "deposit", "mover", "address"], questions: ["house", "relocate", "boxes", "home"] },
  ],
  ko: [
    { pages: ["비행기", "공항", "탑승권", "수하물"], questions: ["여행", "항공", "예매", "캐리어"] },
    { pages: ["치과", "진료", "충치", "의원"], questions: ["병원", "예약", "검진", "치료"] },
    { pages: ["월세", "집주인", "송금", "청구서"], questions: ["납부", "아파트", "계약", "고지서"] },
    { pages: ["레시피", "주방", "재료", "오븐"], questions: ["저녁", "요리", "식사", "반찬"] },
    { pages: ["정원", "씨앗", "꽃", "흙"], questions: ["식물", "물주기", "마당", "화분"] },
    { pages: ["타이어", "정비", "차고", "브레이크"], questions: ["자동차", "수리", "점검", "주행"] },
    { pages: ["시험", "강의", "교재", "교수"], questions: ["공부", "수업", "과제", "성적"] },
    { pages: ["이사", "보증금", "짐꾼", "주소"], questions: ["집", "계약금", "박스", "입주"] },
  ],
  ja: [
    { pages: ["飛行機", "空港", "搭乗券", "荷物"], questions: ["旅行", "航空", "予約便", "スーツケース"] },
    { pages: ["歯医者", "診察", "虫歯", "医院"], questions: ["病院", "予約", "健診", "治療"] },
    { pages: ["家賃", "大家", "振込", "請求書"], questions: ["支払い", "マンション", "契約", "明細"] },
    { pages: ["レシピ", "台所", "材料", "オーブン"], questions: ["夕食", "料理", "食事", "おかず"] },
    { pages: ["庭", "種", "花", "土"], questions: ["植物", "水やり", "鉢植え", "草花"] },
    { pages: ["タイヤ", "整備", "修理工場", "ブレーキ"], questions: ["車", "修理", "点検", "自動車"] },
    { pages: ["試験", "講義", "教科書", "教授"], questions: ["勉強", "授業", "課題", "成績"] },
    { pages: ["引っ越し", "敷金", "運搬", "住所"], questions: ["家", "転居", "段ボール", "新居"] },
  ],
};

/** The language a text is written in, as a model would tell it by its letters. */
const languageOf = (text: string): string => /[가-힣]/.test(text) ? "ko" : /[ぁ-んァ-ン\u3040-\u30ff\u4e00-\u9fff]/.test(text) ? "ja" : "en";
/** Which idea a text is about, in the directions of its language: each language has its own eight. */
const conceptEmbed = (text: string, language = languageOf(text)): number[] => {
  const vector = Array.from({ length: 24 }, () => 0), offset = { en: 0, ko: 8, ja: 16 }[language] ?? 0;
  for (const [at, { pages, questions }] of IDEAS[language]!.entries()) {
    vector[offset + at] = [...pages, ...questions].reduce((count, word) => count + text.split(word).length - 1, 0);
  }
  return vector;
};

const embed: MeaningEmbed = async (_model, texts) => ({ vectors: texts.map((text) => conceptEmbed(text)) });

const filler = "This note was written on a quiet afternoon. ";
const cases: { language: string; pages: { path: string; title: string; content: string }[]; questions: { question: string; answer: string }[] }[] = [];

beforeAll(() => {
  for (const [language, ideas] of Object.entries(IDEAS)) {
    const pages = ideas.map((idea, at) => ({
      path: `02-ltm/${language}-${at + 1}.md`, title: `${idea.pages[0]} ${idea.pages[1]}`,
      content: `# ${idea.pages[0]} ${idea.pages[1]}\n\n${filler}${idea.pages[2]} and ${idea.pages[3]}.\n\n${filler}`,
    }));
    const questions = ideas.map((idea, at) => ({ question: `${idea.questions[0]} ${idea.questions[1]} ${idea.questions[2]}?`, answer: `02-ltm/${language}-${at + 1}.md` }));
    cases.push({ language, pages, questions });
  }
});

let dir: string, db: OneDb, hub: MemoryHub, engine: MeaningIndex;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-meaning-quality-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  hub = new MemoryHub(join(dir, "workspace"));
  await hub.init();
  for (const { language, pages } of cases) {
    await hub.importEntries(pages.map(({ path, title, content }) => ({ path, layer: "ltm" as const, title, content, updatedAt: "" })), "user");
  }
  updateSettings(db, { memory: { openaiEmbedding: "text-embedding-3-small", openaiEmbeddingSources: ["pages"], openaiEmbeddingAgreed: meaningConsent("text-embedding-3-small", ["pages"]) } });
  engine = new MeaningIndex(db, { pages: () => hub.active, embed, wakeMs: 0, batchSize: 32 });
  await engine.run();
  expect(engine.status()).toMatchObject({ state: "ready" });
});

afterAll(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** Paths in the order that a search found them, by words only or with meaning. */
async function ranking(_language: string, question: string, withMeaning: boolean): Promise<string[]> {
  const retrieval: RetrievalOptions & { limit: number } = withMeaning
    ? { mode: "hybrid", weights: { keyword: 60, vector: 40, hierarchy: 20 }, rerank: true, limit: 3, similar: (query, pages) => engine.similarPages(query, pages) }
    : { mode: "keyword", weights: { keyword: 60, vector: 40, hierarchy: 20 }, rerank: true, limit: 3 };
  hub.retrieval = () => retrieval;
  const hits = await hub.search(question, { limit: 3 });
  return hits.filter(({ system }) => system === hub.activeKind).map(({ path }) => path);
}

describe("search by meaning with a stand-in for the service", () => {
  it("finds the page with known answers better than words alone, in English, Korean and Japanese", async () => {
    const numbers: Record<string, { words: number; meaning: number; total: number }> = {};
    for (const { language, questions } of cases) {
      let words = 0, meaning = 0;
      for (const { question, answer } of questions) {
        if ((await ranking(language, question, false))[0] === answer) words++;
        if ((await ranking(language, question, true))[0] === answer) meaning++;
      }
      numbers[language] = { words, meaning, total: questions.length };
      expect(meaning, `${language}: meaning ${meaning} vs words ${words}`).toBeGreaterThan(words);
      expect(meaning).toBeGreaterThanOrEqual(Math.ceil(questions.length * 0.75));
    }
    // The numbers the pull request reports.
    console.log("search by meaning (stand-in), hit@1:", JSON.stringify(numbers));
  });
});
