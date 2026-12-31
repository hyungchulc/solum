import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { setPartOf } from "../db/recordLinks.js";
import { RecordTrash } from "../db/recordTrash.js";
import { MemoryForestAdapter } from "../memory/memoryForest.js";
import { parseHtml, textOf } from "./html.js";
import { importNotes, previewImport, StaleImportError, type ImportOptions } from "./importNotes.js";
import { dateOf } from "./notes.js";
import { readNotionPage } from "./notionHtml.js";
import { parseRefs } from "./notionTables.js";
import { TRANSFER_LIMITS, writeZip } from "./zip.js";

let dir: string, db: OneDb, memory: MemoryForestAdapter;
const limits = { ...TRANSFER_LIMITS };

beforeEach(async () => {
  dir = realpathSync(await mkdtemp(path.join(os.tmpdir(), "solum-notion-")));
  db = new OneDb({ workspaceDir: path.join(dir, "workspace") });
  memory = new MemoryForestAdapter(path.join(dir, "memory"));
  await memory.init();
});
afterEach(async () => {
  Object.assign(TRANSFER_LIMITS, limits);
  db.close();
  await rm(dir, { recursive: true, force: true });
});

type Files = Record<string, string | Uint8Array>;
const RECORDS: ImportOptions = { destination: "records", conflicts: "skip" }, COPIES: ImportOptions = { destination: "records", conflicts: "copy" };
const zipOf = (files: Files) => writeZip(Object.entries(files).map(([path, content]) => ({ path, bytes: Buffer.from(content as string) })));
const sourceOf = (files: Files) => ({ files: [{ path: "Export.zip", contentBase64: zipOf(files).toString("base64") }] });
const target = () => ({ db, memory, instance: "a" });
const look = (files: Files, options = RECORDS) => previewImport(target(), sourceOf(files), options);
async function bring(files: Files, options = RECORDS) {
  const seen = await look(files, options);
  return { seen, ...(await importNotes(target(), sourceOf(files), options, seen.receipt)) };
}
const titled = (title: string) => db.listRecords().find((record) => record.title === title)!;
const planned = (seen: Awaited<ReturnType<typeof look>>, title: string) => seen.notes.find((note) => note.title === title)!;
const told = (seen: Awaited<ReturnType<typeof look>>, title: string) => Object.fromEntries(planned(seen, title).differences.map(({ what, names }) => [what, names]));
const link = (title: string) => `[${title}](solum://record/${titled(title).id})`;

/** 32 digits, as Notion gives them. */
const id = (n: number) => n.toString(16).padStart(4, "0").repeat(8);
const [HOME, NOTES, PLAN, TASKS, PROJECTS, DESIGN, LAUNCH, SITE, OTHER] = Array.from({ length: 9 }, (_, i) => id(i + 1)) as [string, string, string, string, string, string, string, string, string];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const at = (...parts: string[]) => parts.map(encodeURIComponent).join("/");

/** A workspace that is made up: pages in pages, two databases with a relation in both directions, files and mentions. */
const markdown = (more: Files = {}): Files => ({
  [`집 ${HOME}.md`]: `# 집\n\nWelcome. #home\n\n[Plan (2026)](${at("집", `Plan (2026) ${PLAN}.md`)})\n\n[Notes](${at("집", `Notes ${NOTES}.md`)})\n\n[Tasks](${at("집", `Tasks ${TASKS}.csv`)})\n\n[Projects](${at("집", `Projects ${PROJECTS}.csv`)})\n`,
  [`집/Notes ${NOTES}.md`]: `# Notes\n\nAsk about [Design home page](https://www.notion.so/Design-home-page-${DESIGN}?pvs=21) and [Somebody's page](https://www.notion.so/Elsewhere-${OTHER}).\n\n![photo.png](${at("Notes", "photo.png")})\n\n[gone.pdf](${at("Notes", "gone.pdf")})\n`,
  "집/Notes/photo.png": PNG,
  "집/Notes/nobody.bin": "x",
  [`집/Plan (2026) ${PLAN}.md`]: "# Plan (2026)\n\nText\n",
  [`집/Tasks ${TASKS}.csv`]: "Name,Status\nDesign home page,Done\n",
  [`집/Tasks ${TASKS}_all.csv`]: [
    "﻿Name,Status,Due,Done?,Estimate,Kind,Labels,Project,Site,Brief",
    `Design home page,In progress,"May 3, 2026",No,3,Design,"web, urgent",Website (${at("집", "Projects", `Website ${SITE}.md`)}),https://example.com,${at("Tasks", "brief.txt")}`,
    `"Launch, at last",Waiting,"May 5, 2026 → May 7, 2026",Yes,1.5,Release,web,"Website (https://www.notion.so/Website-${SITE}?pvs=21), Old one (https://www.notion.so/Old-one-${OTHER}?pvs=21)",,`,
    "Buy milk,,,No,,Design,,,,",
  ].join("\n") + "\n",
  [`집/Tasks/Design home page ${DESIGN}.md`]: `# Design home page\n\nStatus: In progress\nDue: May 3, 2026\nDone?: No\nEstimate: 3\nKind: Design\nLabels: web, urgent\nProject: Website (${at("..", "Projects", `Website ${SITE}.md`)})\n\nStatus: is a word that this text starts with.\n`,
  [`집/Tasks/Launch, at last ${LAUNCH}.md`]: "# Launch, at last\n\nStatus: Waiting\n",
  "집/Tasks/brief.txt": "The brief",
  [`집/Projects ${PROJECTS}_all.csv`]: `Name,Tasks,Budget\nWebsite,"Design home page (${at("Tasks", `Design home page ${DESIGN}.md`)}), Launch, at last (${at("Tasks", `Launch, at last ${LAUNCH}.md`)})","$1,200.00"\n`,
  [`집/Projects/Website ${SITE}.md`]: "# Website\n\nBudget: $1,200.00\n\nAll about it.\n",
  ...more,
});

describe("moving from an export of Notion in Markdown and CSV", () => {
  it("keeps the tree of pages in their order, and what is a row of which table", async () => {
    const { seen, created } = await bring(markdown());
    expect(seen).toMatchObject({ format: "notion", counts: { create: 9, conflict: 0 }, leftOut: [{ path: "집/Notes/nobody.bin", reason: "unused" }] });
    expect(created).toBe(9);
    // The order of the links on the page above, and of the rows in their table. The newest is above, so One DB shows the same.
    const order = ["집", "Plan (2026)", "Notes", "Tasks", "Design home page", "Launch, at last", "Buy milk", "Projects", "Website"];
    expect(seen.notes.map(({ title }) => title)).toEqual(order);
    expect(db.listRecords().map(({ title }) => title)).toEqual(order);
    const above = Object.fromEntries(order.map((title) => [title, (titled(title).partOf ?? []).map((whole) => db.getRecord(whole)!.title)]));
    expect(above).toEqual({ 집: [], "Plan (2026)": ["집"], Notes: ["집"], Tasks: ["집"], Projects: ["집"], "Design home page": ["Tasks"], "Launch, at last": ["Tasks"], "Buy milk": ["Tasks"], Website: ["Projects"] });
    expect(titled("집").body).toBe(`Welcome. #home\n\n${link("Plan (2026)")}\n\n${link("Notes")}\n\n${link("Tasks")}\n\n${link("Projects")}`);
  });

  it("gives the columns their kinds, and makes links of relations and mentions", async () => {
    const { seen } = await bring(markdown());
    const design = titled("Design home page");
    expect(design).toMatchObject({
      status: "in_progress", dueAt: "2026-05-03", tags: ["Tasks"], attachments: [{ name: "brief.txt" }],
      properties: { "Done?": false, Estimate: 3, Kind: "Design", Labels: ["web", "urgent"], Project: ["Website"], Site: "https://example.com", Brief: ["brief.txt"] },
    });
    // The lines above the text say the same as the table. A text that only starts like one stays.
    expect(design.body).toBe(`**Project**: ${link("Website")}\n\nStatus: is a word that this text starts with.`);
    expect(titled("Launch, at last")).toMatchObject({ startAt: "2026-05-05", endAt: "2026-05-07", status: "inbox", properties: { Status: "Waiting", "Done?": true, Estimate: 1.5 }, body: `**Project**: ${link("Website")}, Old one` });
    expect(titled("Website")).toMatchObject({ properties: { Budget: "$1,200.00" }, body: `**Tasks**: ${link("Design home page")}, ${link("Launch, at last")}\n\nAll about it.` });
    expect(titled("Buy milk").body).toBe("- **Done?**: false\n- **Kind**: Design");
    expect(titled("Notes")).toMatchObject({ body: expect.stringContaining(`Ask about ${link("Design home page")} and [Somebody's page](https://www.notion.so/`), attachments: [{ name: "photo.png", kind: "image" }] });
    expect(titled("Tasks").body).toContain("- **Name** `title`\n- **Status** `text`\n- **Due** `date`\n- **Done?** `checkbox`\n- **Estimate** `number`\n- **Kind** `select` Design, Release\n- **Labels** `multi_select` web, urgent\n- **Project** `relation`");

    // One by one, what is another way and what cannot come.
    expect(told(seen, "Launch, at last")).toEqual({ status: ["Waiting"], relation: ["Old one"] });
    expect(told(seen, "Notes")).toEqual({ link: ["Somebody's page"] });
    expect(planned(seen, "Notes").missing).toEqual(["Notes/gone.pdf"]);
    expect(told(seen, "Tasks")).toEqual({ view: [], guessed: expect.arrayContaining(["Kind: select", "Due: date"]) });
    expect(told(seen, "Plan (2026)")).toEqual({});
    // Only one of the two tables of a database can be there, and the link is to the other one.
    expect(planned(seen, "집")).toMatchObject({ links: 4, missing: [], differences: [] });
  });

  it("loses no column when two of them mean the same field", async () => {
    await bring({
      [`Tasks ${TASKS}.csv`]: 'Name,Date,Due,Status,상태\nReport,"May 3, 2026","May 10, 2026",Done,확인 필요\nTrip,"May 5, 2026 → May 7, 2026","May 1, 2026",,진행 중\nCall,"May 4, 2026",,,\n',
      // The page says it again above its text, and those lines go.
      [`Tasks/Report ${DESIGN}.md`]: "# Report\n\nDate: May 3, 2026\nDue: May 10, 2026\nStatus: Done\n상태: 확인 필요\n\nText",
    });
    expect(titled("Report")).toMatchObject({ body: "Text", dueAt: "2026-05-10", status: "done", properties: { Date: "2026-05-03", 상태: "확인 필요" } });
    expect(titled("Trip")).toMatchObject({ dueAt: "2026-05-01", startAt: "2026-05-05", endAt: "2026-05-07", status: "in_progress", properties: {} });
    expect(titled("Call")).toMatchObject({ dueAt: "2026-05-04", properties: {} });
  });

  it("knows when something is due that has a time in Korean", async () => {
    await bring({ [`할 일 ${TASKS}.csv`]: "이름,마감일\n보고서,2026년 5월 3일 오후 2:00 (GMT+9)\n여행,2026년 5월 5일 오전 9:00 (GMT+9) → 2026년 5월 7일 오후 6:00 (GMT+9)\n" });
    expect(titled("보고서")).toMatchObject({ dueAt: "2026-05-03T05:00:00.000Z", properties: {} });
    expect(titled("여행")).toMatchObject({ startAt: "2026-05-05T00:00:00.000Z", endAt: "2026-05-07T09:00:00.000Z", dueAt: "2026-05-07T09:00:00.000Z" });
  });

  it("makes quotes of callouts, but not of those in code", async () => {
    const { seen } = await bring({ [`집 ${HOME}.md`]: "# 집\n\n<aside>\n💡 Mind this\n\nand that\n\n</aside>\n\n```\n<aside>\nx\n</aside>\n```\n\n<aside>\n\n</aside>\n\n<aside>\nopen" });
    expect(titled("집").body).toBe("> 💡 Mind this\n>\n> and that\n\n\n\n```\n<aside>\nx\n</aside>\n```\n\n\n\n\n\n<aside>\nopen");
    expect(told(seen, "집")).toEqual({ callout: ["💡 Mind this"] });
  });

  it("leaves code as it is, also where that looks like a link with brackets in it", async () => {
    const code = "Call `run[0](go(1))`.\r\n\r\n```js\r\nhandlers[i](event(x))\r\n```";
    await bring({ [`집 ${HOME}.md`]: `# 집\r\n\r\n${code}\r\n\r\n[Plan](${at("집", `Plan (2026) ${PLAN}.md`)}) and [Plan](${at("집", `Plan (2026) ${PLAN}.md`)})`, [`집/Plan (2026) ${PLAN}.md`]: "# Plan" });
    expect(titled("집").body).toBe(`${code}\r\n\r\n${link("Plan")} and ${link("Plan")}`);
  });

  it("writes nothing in the preview", async () => {
    await look(markdown());
    expect([db.listRecords(), await readdir(db.workspaceDir)]).toEqual([[], expect.not.arrayContaining(["uploads"])]);
  });

  it("finds rows and the tables above them also without folders for subpages", async () => {
    await bring({
      [`Tasks ${TASKS}.csv`]: "Name,Estimate\nOne,1\nTwo,2\n", [`One ${DESIGN}.md`]: "# One\n\nEstimate: 1\n\nText", [`Two ${LAUNCH}.md`]: "# Two\n\nJust another page",
    });
    expect(db.listRecords().map(({ title, body, partOf }) => [title, body.split("\n")[0], partOf?.length ?? 0])).toEqual(expect.arrayContaining([["One", "Text", 1], ["Two", "Just another page", 0], ["Two", "- **Estimate**: 2", 1]]));
  });

  it("tells two pages of one name apart by what links to them, and says so when nothing does", async () => {
    const two = (body: string): Files => ({
      [`Log ${HOME}.md`]: `# Log\n\n${body}`, [`Log ${NOTES}.md`]: "# Log\n\nOther", [`Log/Day ${PLAN}.md`]: "# Day",
    });
    expect((await look(two(""))).notes.find(({ title }) => title === "Day")!.differences).toEqual([{ what: "place", names: ["Log"] }]);
    await bring(two(`[Day](${at("Log", `Day ${PLAN}.md`)})`));
    expect(db.getRecord(titled("Day").partOf![0]!)!.body).toContain(link("Day"));
  });

  it("takes a page once that both parts of a large export have", async () => {
    const part = (more: Files) => zipOf({ [`집 ${HOME}.md`]: "# 집\n\nText", ...more });
    const seen = await look({ "Export-Part-1.zip": part({}), "Export-Part-2.zip": part({ [`집/Notes ${NOTES}.md`]: "# Notes" }) });
    expect([seen.counts.create, seen.leftOut.map(({ reason }) => reason)]).toEqual([2, ["twice"]]);
  });

  it("brings pages that have the names of other pages in Notion, but not beside a record of the user unasked", async () => {
    db.createRecord({ type: "note", title: "notes", provenance: "user_direct" });
    expect(planned(await look(markdown()), "Notes")).toMatchObject({ action: "conflict", because: "title" });
    await bring({ [`집 ${HOME}.md`]: "# 집" });
    expect(planned(await look({ [`집 ${OTHER}.md`]: "# 집" }), "집").action).toBe("create");
  });
});

describe("moving once more", () => {
  const twice = async (more: Files, options = RECORDS) => (await bring(markdown(more), options));

  it("brings nothing twice", async () => {
    await bring(markdown());
    const before = db.listRecords(), { seen, created, updated } = await twice({});
    expect(seen.counts).toEqual({ create: 0, copy: 0, update: 0, duplicate: 9, conflict: 0 });
    expect([created, updated, db.listRecords()]).toEqual([0, 0, before]);
  });

  it("brings what is new and what has changed, and leaves everything that the user has done", async () => {
    await bring(markdown());
    const plan = titled("Plan (2026)"), notes = titled("Notes"), launch = titled("Launch, at last");
    db.updateRecord(notes.id, { status: "done", tags: ["mine"], properties: { mine: 1 } }, "user");
    db.updateRecord(launch.id, { priority: "high" }, "user");
    const own = db.createRecord({ type: "project", title: "My own", provenance: "user_direct" });
    setPartOf(db, notes.id, own.id, true);
    const files = markdown({
      [`집/Plan (2026) ${PLAN}.md`]: "# Plan (2027)\n\nOther text\n",
      [`집/Notes/New ${id(20)}.md`]: "# New\n\nBelow",
      "집/Notes/photo.png": new Uint8Array([1, 2]),
    });
    files[`집/Notes ${NOTES}.md`] = "# Notes\n\nShorter\n\n![photo.png](Notes/photo.png)";
    const { seen, created, updated } = await bring(files);
    expect(planned(seen, "Plan (2027)")).toMatchObject({ action: "update", fields: ["title", "body"] });
    expect(planned(seen, "Notes")).toMatchObject({ action: "update", fields: ["body", "files"] });
    expect([created, updated]).toEqual([1, 2]);
    expect(db.getRecord(plan.id)).toMatchObject({ title: "Plan (2027)", body: "Other text" });
    const now = db.getRecord(notes.id)!;
    expect(now).toMatchObject({ body: "Shorter\n\n![photo.png](Notes/photo.png)", status: "done", tags: ["mine"], properties: { mine: 1 } });
    expect(now.partOf!.sort()).toEqual([own.id, titled("집").id].sort());
    // The older picture stays, because its record may still need it.
    expect(now.attachments).toHaveLength(2);
    expect(db.getRecord(launch.id)!.priority).toBe("high");
    expect(titled("New").partOf).toEqual([notes.id]);
    // The user can go back.
    const [change] = new RecordTrash(db).history(plan.id);
    expect(change).toMatchObject({ actor: "note-import", before: { title: "Plan (2026)", body: "Text" } });
    expect((await bring(files)).seen.counts).toMatchObject({ duplicate: 10, update: 0, create: 0 });
  });

  it("never writes over a field that both have changed", async () => {
    await bring(markdown());
    const plan = titled("Plan (2026)"), changed = { [`집/Plan (2026) ${PLAN}.md`]: "# Plan (2026)\n\nTheirs" };
    db.updateRecord(plan.id, { body: "Mine" }, "user");
    expect(planned((await twice(changed)).seen, "Plan (2026)")).toMatchObject({ action: "conflict", because: "edited", fields: ["body"] });
    expect(db.getRecord(plan.id)!.body).toBe("Mine");
    // It is said again until the user decides, and then the copy is known.
    expect(planned((await twice(changed, COPIES)).seen, "Plan (2026)")).toMatchObject({ action: "copy", target: "Plan (2026) (2)" });
    expect([db.getRecord(plan.id)!.body, titled("Plan (2026) (2)").body]).toEqual(["Mine", "Theirs"]);
    expect(titled("집").body).toContain(plan.id);
    expect((await twice(changed, COPIES)).seen.counts).toMatchObject({ copy: 0, create: 0, duplicate: 9 });
    // The same change on both sides is none.
    db.updateRecord(plan.id, { body: "Theirs" }, "user");
    expect((await look(markdown(changed))).counts.conflict).toBe(0);
  });

  it("brings a changed row by its columns, one by one", async () => {
    const table = (row: string): Files => ({ [`Tasks ${TASKS}.csv`]: `Name,Status,Estimate,Kind\n${row}\n` });
    await bring(table("One,Done,1,A"));
    const one = titled("One");
    db.updateRecord(one.id, { properties: { ...one.properties, Kind: "Mine" } }, "user");
    await bring(table("One,In progress,2,A"));
    expect(db.getRecord(one.id)).toMatchObject({ status: "in_progress", properties: { Estimate: 2, Kind: "Mine" } });
    expect(planned(await look(table("One,In progress,2,B")), "One")).toMatchObject({ action: "conflict", because: "edited", fields: ["properties"] });
    // A row that got a page since is the same row.
    const { seen } = await bring({ ...table("One,In progress,2,A"), [`Tasks/One ${DESIGN}.md`]: "# One\n\nStatus: In progress\n\nNow with a text" });
    expect([planned(seen, "One").action, db.countRecords()]).toEqual(["update", 2]);
    expect(db.getRecord(one.id)!.body).toBe("Now with a text");
  });

  it("does not bring back what the user has deleted, and knows it again when it is restored", async () => {
    await bring(markdown());
    const trash = new RecordTrash(db), home = titled("집").body;
    trash.put(titled("Plan (2026)").id, "user");
    const { seen } = await twice({});
    expect(planned(seen, "Plan (2026)")).toMatchObject({ action: "conflict", because: "trash" });
    expect([db.countRecords(), titled("집").body]).toEqual([8, home]);
    trash.restore(trash.list().items[0]!.id, "user");
    expect((await look(markdown())).counts).toMatchObject({ duplicate: 9 });
  });

  it("links to a page that was skipped once it is there", async () => {
    const mine = db.createRecord({ type: "note", title: "Notes", provenance: "user_direct" });
    await bring(markdown());
    expect(titled("집").body).toContain("[Notes](%EC%A7%91/Notes");
    db.updateRecord(mine.id, { title: "Mine" }, "user");
    const { seen } = await twice({});
    expect([planned(seen, "Notes").action, planned(seen, "집").fields]).toEqual(["create", ["body"]]);
    expect(titled("집").body).toContain(link("Notes"));
  });

  it("does only what the preview showed, also when a record changed in between", async () => {
    await bring(markdown());
    const files = markdown({ [`집/Plan (2026) ${PLAN}.md`]: "# Plan (2026)\n\nTheirs" }), seen = await look(files);
    db.updateRecord(titled("Plan (2026)").id, { body: "Mine" }, "user");
    await expect(importNotes(target(), sourceOf(files), RECORDS, seen.receipt)).rejects.toThrow(StaleImportError);
    expect(titled("Plan (2026)").body).toBe("Mine");
  });

  it("is all or nothing, and leaves no file when Solum stops in the middle", async () => {
    await bring(markdown());
    const uploads = path.join(db.workspaceDir, "uploads"), before = [db.listRecords(), await readdir(uploads)];
    const files = markdown({ [`집/Plan (2026) ${PLAN}.md`]: "# Plan (2026)\n\nTheirs", [`집/Notes/New ${id(20)}.md`]: "# New\n\n![x](x.png)", "집/Notes/x.png": PNG });
    db.sqlite.exec("CREATE TRIGGER full BEFORE UPDATE OF body ON records BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    await expect(bring(files)).rejects.toThrow("the disk is full");
    db.sqlite.exec("DROP TRIGGER full");
    expect([db.listRecords(), await readdir(uploads)]).toEqual(before);
    // As when the process ends: the file is there, and nothing after it has happened.
    db.storeFile({ name: "half.png", bytes: PNG });
    expect(await readdir(uploads)).toHaveLength(before[1]!.length + 1);
    db.removeDeletedFiles();
    expect(await readdir(uploads)).toEqual(before[1]);
    expect((await bring(files)).updated).toBe(1);
    db.removeDeletedFiles();
    expect(await readFile(path.join(db.workspaceDir, titled("New").attachments[0]!.relativePath))).toEqual(Buffer.from(PNG));
  });

  it("says that a record of an import before this version has changed, and does not touch it", async () => {
    await bring(markdown());
    db.sqlite.exec("UPDATE imported_notes SET written = NULL");
    const seen = await look(markdown({ [`집/Plan (2026) ${PLAN}.md`]: "# Plan (2026)\n\nTheirs" }));
    expect([seen.counts, planned(seen, "Plan (2026)").because]).toEqual([{ create: 0, copy: 0, update: 0, duplicate: 8, conflict: 1 }, "source"]);
  });
});

const uuid = (hex: string) => hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
const page = (hex: string, title: string, body: string, top = "") =>
  `<html><head><meta charset="utf-8"/><title>${title}</title><style>p > a { color: red }</style></head><body><article id="${uuid(hex)}" class="page sans"><header>${top.startsWith("<div") ? top : ""}<h1 class="page-title">${title}</h1><p class="page-description"></p>${top.startsWith("<div") ? "" : top}</header><div class="page-body">${body}</div></article></body></html>`;
const property = (type: string, name: string, value: string) => `<tr class="property-row property-row-${type}"><th><span class="icon property-icon"></span>${name}</th><td>${value}</td></tr>`;
const head = (type: string, name: string) => `<th><span class="icon property-icon"><svg class="types${type}"></svg></span>${name}</th>`;

const html = (): Files => ({
  "index.html": "<html><body><ul><li>Home</li></ul></body></html>",
  [`Home ${HOME}.html`]: page(HOME, "Home &amp; more", [
    "<h2>Start</h2><p>A <strong>bold </strong>word, <em>one</em> <code>x*y</code> and 2 * 3<br/>next line</p>",
    `<ul class="bulleted_list"><li>One<ul class="bulleted_list"><li>Below</li></ul></li></ul><ul class="bulleted_list"><li>Two</li></ul>`,
    `<ol type="1" class="numbered_list" start="3"><li>Three</li></ol>`,
    `<ul class="to_do_list"><li><input type="checkbox" checked=""/><span class="to-do-children-checked">Ticked</span></li></ul><ul class="to_do_list"><li><input type="checkbox"/><span>Open</span></li></ul>`,
    `<ul class="toggle"><li><details open=""><summary>More</summary><p>Hidden</p></details></li></ul>`,
    `<figure class="callout gray_bg"><div style="font-size:1.5em"><span class="icon">💡</span></div><div style="width:100%"><p>Mind <mark class="highlight-red">this</mark></p></div></figure>`,
    "<blockquote>Said</blockquote><hr/>",
    `<pre class="code"><code class="language-JavaScript">if (a &lt; b) {\n  go()\n}</code></pre>`,
    `<table class="simple-table"><tbody><tr><td>A</td><td>B|C</td></tr><tr><td>1</td><td>2</td></tr></tbody></table>`,
    `<div class="column-list"><div class="column"><p>Left</p></div><div class="column"><p>Right</p></div></div>`,
    `<figure class="image"><a href="Home/photo.png"><img src="Home/photo.png"/></a><figcaption>The view</figcaption></figure>`,
    `<figure><a href="https://example.com/x" class="bookmark source"><div class="bookmark-info"><div class="bookmark-title">Example</div></div></a></figure>`,
    `<figure class="equation"><style>x</style><div class="equation-container"><span class="katex"><math><annotation encoding="application/x-tex">E=mc^2</annotation></math><span>E=mc2</span></span></div></figure>`,
    `<p>With <a href="Home/Tasks%20${TASKS}/Design%20${DESIGN}.html">Design</a> on <time>@May 3, 2026</time></p>`,
    `<div id="${uuid(TASKS)}" class="collection-content"><h4 class="collection-title">Tasks</h4><table class="collection-content"><thead><tr>${head("Title", "Name")}${head("Status", "Stage")}${head("MultiSelect", "Labels")}${head("Checkbox", "Ok")}${head("Number", "Cost")}${head("Formula", "Sum")}</tr></thead><tbody>`
      + `<tr id="${uuid(DESIGN)}"><td class="cell-title"><a href="Home/Tasks%20${TASKS}/Design%20${DESIGN}.html">Design</a></td><td><span class="status-value"><div class="status-dot"></div>Going</span></td><td><span class="selected-value">a, b</span><span class="selected-value">c</span></td><td><div class="checkbox checkbox-on"></div></td><td>1,200</td><td>2400</td></tr>`
      + `<tr id="${uuid(LAUNCH)}"><td class="cell-title">Launch</td><td></td><td><span class="selected-value">c</span></td><td><div class="checkbox checkbox-off"></div></td><td>007</td><td></td></tr></tbody></table></div>`,
  ].join(""), `<div class="page-header-icon"><span class="icon">🏠</span></div>`),
  "Home/photo.png": PNG,
  [`Home/Tasks ${TASKS}/Design ${DESIGN}.html`]: page(DESIGN, "Design", "<p>Text</p>", `<table class="properties"><tbody>${property("status", "Stage", `<span class="status-value"><div class="status-dot"></div>Going</span>`)}${property("date", "Due", "<time>@May 3, 2026</time>")}${
    property("person", "Owner", `<span class="user"><img class="icon user-icon"/>Kim</span>`)}${property("number", "Cost", "1,200")}${property("relation", "Next", `<a href="Launch%20${LAUNCH}.html">Launch</a>`)}</tbody></table>`),
});

describe("moving from an export of Notion in HTML", () => {
  it("keeps the texts with their marks, the rows with the kinds of their columns, and the page that a table was on", async () => {
    const { seen, created } = await bring(html());
    expect([seen.format, created, seen.leftOut]).toEqual(["notion", 4, []]);
    const home = titled("Home & more"), tasks = titled("Tasks"), design = titled("Design"), launch = titled("Launch");
    expect(home.body).toBe([
      "## Start", "A **bold** word, *one* `x*y` and 2 \\* 3\nnext line", "- One\n  - Below\n- Two\n3. Three\n- [x] Ticked\n- [ ] Open\n- More\n\n  Hidden", "> 💡 Mind this", "> Said", "---",
      "```javascript\nif (a < b) {\n  go()\n}\n```", "| A | B\\|C |\n| --- | --- |\n| 1 | 2 |", "Left", "Right", "![](Home/photo.png)", "The view", "[Example](https://example.com/x)", "`E=mc^2`",
      `With [Design](solum://record/${design.id}) on May 3, 2026`, `[Tasks](solum://record/${tasks.id})`,
    ].join("\n\n"));
    expect(home).toMatchObject({ properties: { Icon: "🏠" }, attachments: [{ name: "photo.png" }] });
    expect([tasks.partOf, design.partOf, launch.partOf]).toEqual([[home.id], [tasks.id], [tasks.id]]);
    // A choice with a comma is one choice, and a number has no commas.
    expect(design).toMatchObject({ dueAt: "2026-05-03", properties: { Stage: "Going", Labels: ["a, b", "c"], Ok: true, Cost: 1200, Owner: "Kim", Next: ["Launch"] }, body: `**Next**: [Launch](solum://record/${launch.id})\n\nText` });
    expect(launch).toMatchObject({ properties: { Labels: ["c"], Ok: false, Cost: 7 } });
    expect(tasks.body).toBe("- **Name** `title`\n- **Stage** `status` Going\n- **Labels** `multi_select` a, b, c\n- **Ok** `checkbox`\n- **Cost** `number`\n- **Sum** `formula`");
    expect(told(seen, "Home & more")).toEqual({ toggle: ["More"], callout: ["💡Mind this"], color: ["this"], columns: [], bookmark: ["https://example.com/x"], equation: ["E=mc^2"] });
    expect(told(seen, "Tasks")).toEqual({ view: [], computed: ["Sum"] });
    expect(told(seen, "Design")).toMatchObject({ people: ["Owner"] });
  });

  it("knows the pages again that came in Markdown before", async () => {
    await bring({ [`Home ${HOME}.md`]: "# Home\n\nText" });
    const { seen } = await bring({ [`Home ${HOME}.html`]: page(HOME, "Home", "<p>Text</p>") });
    expect([seen.counts.duplicate, db.countRecords()]).toEqual([1, 1]);
  });

  it("takes comments that stand beside the text of a page, and keeps those of an earlier import that an export does not have", async () => {
    const said = page(HOME, "Home", "<p>Text</p>").replace("</article>", `<div class="page-comments"><div class="comment"><p><strong>Kim</strong></p><p>Really?</p></div></div></article>`);
    await bring({ [`Home ${HOME}.html`]: said });
    expect(titled("Home").body).toBe("Text\n\n## Comments\n\n**Kim**\n\nReally?");
    const { seen } = await bring({ [`Home ${HOME}.html`]: page(HOME, "Home", "<p>Text</p>") });
    expect([planned(seen, "Home").action, titled("Home").body.includes("Really?"), seen.comments]).toEqual(["duplicate", true, undefined]);
    await bring({ [`Home ${HOME}.html`]: page(HOME, "Home", "<p>Text, and more</p>") });
    expect(titled("Home").body).toBe("Text, and more\n\n## Comments\n\n**Kim**\n\nReally?");
  });

  it("offers views by the columns of a table, because an export has none", async () => {
    const table = (rows: string) => ({ [`Tasks ${TASKS}.html`]: page(TASKS, "Tasks", `<table class="collection-content"><thead><tr>${head("Title", "Name")}${head("Status", "Status")}${head("Date", "Due")}</tr></thead><tbody>${rows}</tbody></table>`) });
    const row = (status: string) => `<tr id="${uuid(DESIGN)}"><td>Design</td><td><span class="status-value">${status}</span></td><td><time>@May 3, 2026</time></td></tr>`;
    const { seen, views } = await bring(table(row("Done")));
    expect([views, seen.views.map(({ name, suggested, ticked }) => [name, suggested, ticked])]).toEqual([undefined, [["Tasks · Board", true, undefined], ["Tasks · Calendar", true, undefined]]]);
    // A status that Solum has no name for makes no columns of a board.
    expect((await look(table(row("Going")))).views.map(({ kind }) => kind)).toEqual(["calendar"]);
    expect((await look(table(""))).views).toEqual([]);
  });

  it("leaves HTML alone that is no page of Notion", async () => {
    expect((await look({ "a.md": "# A", "b.html": page(HOME, "B", "") })).notes.map(({ title }) => title)).toEqual(["A"]);
    expect(readNotionPage("<html><body><p>Hi</p></body></html>", "x")).toBeUndefined();
  });
});

describe("what comes in an archive", () => {
  it("is never taken for more than text, however it is made", () => {
    const seconds = (work: () => unknown) => {
      const from = performance.now();
      work();
      return (performance.now() - from) / 1000;
    };
    for (const text of ["<!--".repeat(300_000), "<a \"".repeat(300_000), "<style>".repeat(200_000), "<div>".repeat(200_000), "</p>".repeat(200_000), "&#x".repeat(300_000), "<b x='".repeat(200_000)]) {
      expect(seconds(() => readNotionPage(`<article class="page">${text}`, "x")), text.slice(0, 8)).toBeLessThan(5);
    }
    expect(seconds(() => parseRefs("((".repeat(2400) + ".md"))).toBeLessThan(2);
    expect(textOf(parseHtml("a<script>evil('<p>')</script>b &amp;lt; &#0; &#xD800; 1 < 2 <3"))).toBe("ab &lt; &#0; &#xD800; 1 < 2 <3");
    // Only elements are made of it, so an address stays an address. The app opens only those of the web.
    expect(readNotionPage(`<article class="page"><div class="page-body"><p onclick="x"><a href="javascript:alert(1)">x</a><img src="data:x"/><iframe src="http://x"></iframe></p></div></article>`, "x")!.body).toBe("[x](javascript:alert%281%29)");
  });

  it("cannot lead out of its folder, by a file, a relation or a cover", async () => {
    await mkdir(path.join(dir, "secret"));
    const evil = { [`Home ${HOME}.html`]: page(HOME, "Home", `<p><a href="../../secret/x.txt">x</a></p><img src="file:///etc/passwd"/>`, `<div><img class="page-cover-image" src="../../../etc/passwd"/></div>`) };
    const { seen } = await bring(evil);
    expect(seen.notes[0]).toMatchObject({ files: 0, missing: expect.arrayContaining(["../../secret/x.txt", "../../../etc/passwd"]) });
    expect(titled("Home").attachments).toEqual([]);
  });

  it("counts for the limits as often as it is used", async () => {
    TRANSFER_LIMITS.bytes = 5000;
    const files: Files = { "big.bin": "x".repeat(2000) };
    for (let i = 0; i < 4; i++) files[`P${i} ${id(100 + i)}.md`] = "# P\n\n[b](big.bin)";
    await expect(look(files)).rejects.toThrow("more than Solum takes at once");
  });

  it("can have columns that are called as anything", async () => {
    await bring({ [`Odd ${TASKS}.csv`]: "Name,__proto__,constructor,Status,Status\nOne,a,b,constructor,x\n" });
    expect(titled("One")).toMatchObject({ status: "inbox", properties: { constructor: "b", Status: "constructor", "Status (2)": "x" } });
  });
});

it("reads dates with their zone, and none whose zone it does not know", () => {
  expect(["May 3, 2026 9:00 AM (GMT+9)", "May 3, 2026 9:00 AM (UTC)", "May 3, 2026 9:00 AM (KST)"].map(dateOf)).toEqual(["2026-05-03T00:00:00.000Z", "2026-05-03T09:00:00.000Z", undefined]);
});

it("reads relations with any title, and no other text", () => {
  expect(parseRefs("a (b), c (../x/A%20b(1).md), d (https://www.notion.so/d-1?pvs=2)")).toEqual([{ title: "a (b), c", target: "../x/A%20b(1).md" }, { title: "d", target: "https://www.notion.so/d-1?pvs=2" }]);
  expect(parseRefs("../P/Web%20site.md")).toEqual([{ title: "Web site", target: "../P/Web%20site.md" }]);
  expect(["see readme.md for more", "", "notion.so is an app", "x (y)"].map(parseRefs)).toEqual([undefined, undefined, undefined, undefined]);
});
