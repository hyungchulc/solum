import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { questionDates } from "@solum/core";
import { createSolumContext, type SolumContext } from "./app.js";
import { HomeSources } from "./homeSources.js";

/**
 * Made-up questions over a made-up workspace, to measure what is found, apart from how well a model answers. Each one is asked twice:
 * with nothing but its own words, as when no model has planned, and with the searches of a stand-in for a model, written by hand.
 */
interface Asked { kind: "paraphrase" | "across" | "corrected" | "dates" | "none"; question: string; searches: string[]; wants: string[] }
const NOW = new Date(2026, 11, 30, 9);
const QUESTIONS: Asked[] = [
  { kind: "paraphrase", question: "장 보러 갈 때 챙길 거 뭐라고 적어 뒀지?", searches: ["우유", "장보기 사기", "구매 목록"], wants: ["우유 사기"] },
  { kind: "paraphrase", question: "집주인한테 말해야 하는 고장 뭐였지?", searches: ["보일러 수리", "집주인", "고장"], wants: ["보일러"] },
  { kind: "paraphrase", question: "Which doctor looks after my teeth?", searches: ["dentist", "teeth", "치과"], wants: ["Dentist"] },
  { kind: "paraphrase", question: "車を点検に出すのはどこ？", searches: ["車検", "整備工場", "点検"], wants: ["車検の予約"] },
  { kind: "paraphrase", question: "How do I get on the internet at the office?", searches: ["wifi", "office network", "guest network"], wants: ["Office notes"] },
  { kind: "across", question: "출시일이 회의에서 정한 거랑 슬랙에 올라온 거랑 같아?", searches: ["출시일", "launch date"], wants: ["제품 회의", "#launch"] },
  { kind: "across", question: "What do we know about the poster colour, from the call and from the screen?", searches: ["poster colour", "poster color navy", "포스터 색"], wants: ["Design call", "Poster v3"] },
  { kind: "across", question: "부산 여행 준비 어디까지 했지?", searches: ["부산", "기차표", "숙소"], wants: ["부산 여행", "코레일 예매", "trips/busan.md"] },
  { kind: "corrected", question: "출시일이 언제로 바뀌었어?", searches: ["출시일 변경", "출시일"], wants: ["출시일 정정"] },
  { kind: "corrected", question: "What is Mina's room number now?", searches: ["Mina room", "room number"], wants: ["people/mina.md"] },
  { kind: "dates", question: "지난주 화요일에 회의에서 무슨 얘기 했지?", searches: [], wants: ["제품 회의"] },
  { kind: "dates", question: "What was on my screen on December 23?", searches: [], wants: ["Poster v3"] },
  { kind: "dates", question: "昨日の会議で何を話した？", searches: [], wants: ["定例会議"] },
  { kind: "dates", question: "그저께 일기에 뭐라고 썼지?", searches: [], wants: ["2026-12-28.md"] },
  { kind: "none", question: "여권 번호 어디에 적어 놨지?", searches: ["여권"], wants: [] },
  { kind: "none", question: "What did the vet say about the parrot?", searches: ["parrot", "vet"], wants: [] },
  { kind: "none", question: "水族館のチケットはいくらだった？", searches: ["水族館"], wants: [] },
];
const FILLER = ["빨래와 청소", "Quarterly numbers", "ランチの店", "Gym plan", "세금 계산", "Reading list", "家賃の支払い", "운동 기록"];

let dir: string, ctx: SolumContext;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-questions-"));
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  const record = (type: "note" | "task", title: string, body: string) => ctx.db.createRecord({ type, title, body, provenance: "user_direct" });
  const meeting = (title: string, startAt: string, lines: string[]) => ctx.db.createRecord({ type: "event", title, startAt, provenance: "user_direct", properties: { kind: "meeting" }, body: `## Transcript\n\n${lines.map((line, index) => `- [${String(index).padStart(2, "0")}:30] ${line}`).join("\n")}\n` });
  const screen = (title: string, startAt: string, appName: string, body: string) => ctx.db.createRecord({ type: "capture", title, startAt, body, provenance: "ocr", properties: { appName } });
  const page = (path: string, text: string) => { const at = join(ctx.memoryHub.rootDir, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };
  record("task", "우유 사기", "계란이랑 같이");
  record("note", "보일러", "보일러가 또 멈춤. 집주인에게 수리 요청하기");
  record("note", "Dentist", "Dr. Fixture, second floor, bring the insurance card");
  record("task", "車検の予約", "整備工場に電話する");
  record("note", "Office notes", "The guest wifi is on the wall behind the plant");
  record("note", "출시일 정정", "출시일을 1월 27일로 변경. 전에 정한 20일은 취소");
  record("note", "부산 여행", "숙소는 해운대 쪽으로");
  meeting("제품 회의", "2026-12-22T10:00:00", ["민수: 시작하죠", "지영: 출시일은 1월 20일로 하죠", "민수: 네"]);
  meeting("Design call", "2026-12-17T10:00:00", ["Ana: hello", "Ben: the poster should be navy", "Ana: agreed on that colour"]);
  meeting("定例会議", "2026-12-29T10:00:00", ["佐藤: 予算の話です", "鈴木: 来週までに見直します"]);
  screen("#launch", "2026-12-22T15:00:00", "Slack", "지영: 출시일 1월 20일 공지");
  screen("Poster v3", "2026-12-23T11:00:00", "Figma", "Poster v3 background navy colour");
  screen("코레일 예매", "2026-12-24T09:00:00", "Safari", "서울에서 부산 기차표 예매 완료".normalize("NFD"));
  page("02-ltm/trips/busan.md", "# 부산\n\n2월에 가족과 부산에 간다.\n");
  page("02-ltm/people/mina.md", "# Mina\n\nMina moved: her room number is 412 now, not 208.\n");
  page("05-daily/2026-12-28.md", "# 월요일\n\n산책을 오래 했다.\n");
  for (let index = 0; index < 4000; index++) {
    const topic = FILLER[index % FILLER.length]!;
    if (index % 4) screen(`${topic} ${index}`, `2026-11-${String(index % 28 + 1).padStart(2, "0")}T${String(index % 24).padStart(2, "0")}:00:00`, "Safari", `${topic} ${index} ${"화면에 있던 다른 글 other text その他 ".repeat(6)}`);
    else record("note", `${topic} ${index}`, `${topic}, number ${index}`);
  }
}, 60_000);
afterAll(() => { ctx.db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

async function found({ question }: Asked, queries: string[]) {
  const sources = new HomeSources(ctx.db, ctx.memoryHub, () => undefined, () => new Error("changed")), [day] = questionDates(question, NOW), before = performance.now();
  await sources.run({ tool: "search_everything", queries, ...(day && { since: day.since, until: day.until }) });
  return { names: [...sources.records.map(({ source }) => source.title), ...sources.memories.flatMap(({ citations }) => citations.map(({ path }) => path))], ms: performance.now() - before, text: sources.snippets.join("\n").length };
}
const share = (wants: string[], names: string[]) => wants.filter((want) => names.some((name) => name.endsWith(want))).length / wants.length;

it("finds what a question needs among 4,000 others, in time and in bounds", async () => {
  await found(QUESTIONS[0]!, ["우유"]); // The first search builds the index.
  const rows = [];
  for (const asked of QUESTIONS) {
    const own = await found(asked, asked.searches.length ? [asked.question] : []), planned = await found(asked, asked.searches);
    rows.push({ kind: asked.kind, question: asked.question, own: asked.wants.length ? share(asked.wants, own.names) : null, planned: asked.wants.length ? share(asked.wants, planned.names) : null, extra: planned.names.length, ms: Math.round(planned.ms), text: Math.max(own.text, planned.text) });
  }
  const mean = (values: (number | null)[]) => { const all = values.filter((value) => value !== null); return all.reduce((sum, value) => sum + value, 0) / all.length; };
  const result = { questions: rows.length, foundWithItsOwnWords: mean(rows.map(({ own }) => own)), foundWithPlannedSearches: mean(rows.map(({ planned }) => planned)), slowestSearchMs: Math.max(...rows.map(({ ms }) => ms)) };
  if (process.env.SOLUM_SHOW_QUESTIONS) console.table(rows);
  // Everything with a plan, and without one what the words alone can: most of it, which is why a model plans.
  expect(rows.filter(({ planned }) => planned !== null && planned < 1)).toEqual([]);
  expect(result.foundWithItsOwnWords).toBeGreaterThanOrEqual(0.6);
  // Where there is no answer, nothing is offered as one.
  expect(rows.filter(({ kind, extra }) => kind === "none" && extra)).toEqual([]);
  expect(Math.max(...rows.map(({ text }) => text))).toBeLessThanOrEqual(24_000);
  expect(result.slowestSearchMs).toBeLessThan(5000);
}, 60_000);

it("puts the correction beside the older statement, so that a model can tell which one is newer", async () => {
  const { names } = await found(QUESTIONS.find(({ kind }) => kind === "corrected")!, ["출시일"]);
  expect(names).toEqual(expect.arrayContaining(["출시일 정정", "제품 회의", "#launch"]));
});
