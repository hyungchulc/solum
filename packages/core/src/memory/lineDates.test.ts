import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentForestAdapter } from "./agentForest.js";
import { datesOf, excerptOf } from "./lineDates.js";
import { MemoryHub } from "./memoryHub.js";
import { rankPages } from "./ranking.js";

const cited = (query: string, content: string) => {
  const [hit] = rankPages(query, [{ path: "02-ltm/home.md", title: "Home", content }]), lines = content.split("\n");
  return { line: lines[hit!.line], also: hit!.also.map(({ line }) => lines[line]) };
};

describe("from when a line is", () => {
  it("reads the date in the line, in the heading above and in the name of the page, in three languages", () => {
    expect(datesOf(["# Home", "2026-03-02: a", "b", "## November 2026", "c", "### Later", "d", "## Address", "e"])).toEqual([undefined, "2026-03-02", undefined, "2026-11", "2026-11", "2026-11", "2026-11", undefined, undefined]);
    expect(datesOf(["2026년 3월 2일 (월)", "a", "2026年11月", "b", "3 March 2026", "March 3, 2026 was a day on which it rained"])).toEqual(["2026-03-02", "2026-03-02", "2026-11", "2026-11", "2026-03-03", "2026-03-03"]);
    expect(datesOf(["a", "2026-01-01 b"], "05-daily/2026-12-22.md")).toEqual(["2026-12-22", "2026-01-01"]);
    // No dates: a price, a version, a phone number, a month that does not exist.
    expect(datesOf(["1950.50", "v12.2026.1", "020-2026-1234", "2026-13", "May I come?"])).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("two values on one page", () => {
  // A question such as "What was my rent in March?" resolves March against today: in January and February it is one
  // of the next two months and no year is named, so the tests pin a fixed day for the clock they read.
  beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2026, 6, 15, 12), toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });
  it.each([
    ["EN", "How much is my rent?", "Rent is 900 a month", "Rent is 950 a month", "What was my rent in March?"],
    ["KO", "내 월세는 얼마야?", "월세는 90만원", "월세가 95만원으로 올랐다", "3월에 월세는 얼마였어?"],
    ["JA", "家賃はいくら？", "家賃は9万円", "家賃が9.5万円になった", "3月の家賃はいくらだった？"],
  ])("takes the newest of lines that match equally, or the one of the time that is asked for (%s)", (_, question, old, now, then) => {
    const page = `# Home\n\n## 2026-03-02\n\n${old}\n\n## 2026-11-03\n\n${now}\n`;
    expect(cited(question, page)).toEqual({ line: now, also: [old] });
    expect(cited(then, page)).toEqual({ line: old, also: [now] });
    // The date decides, not the place.
    expect(cited(question, `## 2026-11-03\n${now}\n## 2026-03-02\n${old}`).line).toBe(now);
    // Without one, new text stands below.
    expect(cited(question, `# Home\n${old}\n${now}`).line).toBe(now);
  });

  it("takes what held at the time that is asked for when nothing was written then", () => {
    expect(cited("What was my rent in March?", "- 2026-01-05 rent is 850\n- 2026-11-03 rent is 950").line).toContain("850");
  });

  it("still prefers the line that says more, and gives three lines at most, each text once", () => {
    expect(cited("heron launch date", "The heron launch date is Monday\nThe heron is a bird").line).toBe("The heron launch date is Monday");
    const page = cited("rent", ["Rent 1", "Rent 2", "Rent 2", "Rent 3", "Rent 4", "# Rent"].join("\n"));
    expect(page).toEqual({ line: "Rent 4", also: ["Rent 3", "Rent 2"] });
  });
});

describe("in a memory", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-dates-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const page = (root: string, path: string, text: string) => { const at = join(root, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); return at; };

  it("gives both values of a long page with their lines and days, and the day of the page where no line has one", async () => {
    const hub = new MemoryHub(dir);
    await hub.init();
    page(hub.rootDir, "02-ltm/home.md", `# Home\n\n2026-03-02 Rent is 900 a month\n${"Other things.\n".repeat(40)}2026-11-03 Rent is 950 a month\n`);
    const old = page(hub.rootDir, "02-ltm/boiler.md", "# Boiler\n\nServiced by Kim.\n");
    utimesSync(old, new Date(2026, 4, 6, 12), new Date(2026, 4, 6, 12));
    const [rent] = await hub.search("How much is my rent?"), [boiler] = await hub.search("boiler Kim");
    expect(rent).toMatchObject({ line: 44, date: "2026-11-03", dateOf: "line", excerpt: "2026-11-03 Rent is 950 a month", also: [{ line: 3, date: "2026-03-02" }] });
    expect(excerptOf(rent!)).toBe("line 3, 2026-03-02: 2026-03-02 Rent is 900 a month\nline 44, 2026-11-03: 2026-11-03 Rent is 950 a month");
    expect(boiler).toMatchObject({ line: 3, date: "2026-05-06", dateOf: "page" });
    expect(boiler).not.toHaveProperty("also");
    expect(excerptOf(boiler!)).toBe("Serviced by Kim.");
  });

  it("does the same for a connected forest, with the days that it knows and none else", async () => {
    const answer = (...sections: object[]) => new AgentForestAdapter(dir, { run: async (args) => args[0] === "search" ? { results: [{ path: "02 ltm/home.md", sections }] } : { agents: [] } }).search("rent");
    const [hit] = await answer({ lines: [3, 5], text: "## 2026-03-02\n\nRent is 900" }, { lines: [40, 42], text: "## 2026-11-03\n\nRent is 950" }, { lines: [50, 50], text: "Rent is 1", status: "superseded" });
    expect(hit).toMatchObject({ line: 42, excerpt: "Rent is 950", date: "2026-11-03", dateOf: "line", also: [{ line: 5, excerpt: "Rent is 900", date: "2026-03-02" }] });
    const [plain] = await answer({ lines: [1, 2], text: "Rent is 900\nRent is 950" });
    expect(plain).toMatchObject({ line: 2, excerpt: "Rent is 950", also: [{ line: 1, excerpt: "Rent is 900" }] });
    expect(plain).not.toHaveProperty("date");
  });
});
