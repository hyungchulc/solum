import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryForestAdapter } from "../memory/memoryForest.js";
import { importNotes, previewImport, type ImportOptions } from "./importNotes.js";
import { checkNotionToken, readNotion, type NotionCopy } from "./notionApi.js";
import { TRANSFER_LIMITS, writeZip } from "./zip.js";

/** A made-up workspace of Notion for tests, on this computer. */
type Item = Record<string, unknown>;
const uuidOf = (hex: string) => hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
const run = (text: string, more: Item = {}, href: string | null = null): Item => ({ type: "text", text: { content: text }, plain_text: text, href, annotations: { color: "default", ...more } });
const mention = (hex: string, text: string): Item => ({ type: "mention", mention: { type: "page", page: { id: uuidOf(hex) } }, plain_text: text, href: `https://www.notion.so/${hex}`, annotations: { color: "default" } });

class FakeNotion {
  /** Pages and databases as they are, and what is below each page or block. */
  readonly objects = new Map<string, Item>();
  readonly children = new Map<string, Item[]>();
  readonly rows = new Map<string, string[]>();
  readonly hidden = new Set<string>();
  readonly files = new Map<string, Buffer>();
  readonly requests: { method: string; path: string; token: string | undefined; version: string | undefined }[] = [];
  /** Answers in place of the usual one, such as an error. */
  before: (path: string, res: http.ServerResponse) => boolean = () => false;
  pageSize = 2;
  private readonly server = http.createServer((req, res) => void this.answer(req, res));
  private blocks = 0;

  async open(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return this;
  }
  close = () => (this.server.closeAllConnections(), new Promise((resolve) => this.server.close(resolve)));
  get root() {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  get place() {
    return { api: this.root + "/v1", second: 1 };
  }

  page(hex: string, title: string, parent: Item, blocks: Item[] = [], more: Item = {}, properties: Item = {}) {
    this.objects.set(hex, { object: "page", id: uuidOf(hex), parent, properties: { Name: { id: "title", type: "title", title: title ? [run(title)] : [] }, ...properties }, ...more });
    this.children.set(hex, blocks);
  }
  table(hex: string, title: string, parent: Item, columns: Record<string, string>, rows: string[], more: Item = {}) {
    this.objects.set(hex, { object: "database", id: uuidOf(hex), parent, title: [run(title)], description: [], properties: Object.fromEntries(Object.entries({ Name: "title", ...columns }).map(([name, type]) => [name, { id: name, name, type }])), ...more });
    this.rows.set(hex, rows);
  }
  block(type: string, data: Item = {}, below?: Item[]): Item {
    const hex = (0xb10c0000 + ++this.blocks).toString(16).repeat(4);
    if (below) this.children.set(hex, below);
    return { object: "block", id: uuidOf(hex), type, has_children: !!below, [type]: data };
  }
  sub(type: "child_page" | "child_database", hex: string, title: string): Item {
    return { object: "block", id: uuidOf(hex), type, has_children: type === "child_page", [type]: { title } };
  }
  file(name: string, content: string): Item {
    this.files.set("/files/" + name, Buffer.from(content));
    return { type: "file", file: { url: `${this.root}/files/${encodeURIComponent(name)}?X-Amz-Signature=${"s".repeat(2500)}`, expiry_time: "2026-01-01T00:00:00.000Z" } };
  }

  private answer(req: http.IncomingMessage, res: http.ServerResponse) {
    let text = "";
    req.on("data", (chunk) => (text += chunk)).on("end", () => {
      const url = new URL(req.url!, "http://x"), path = decodeURIComponent(url.pathname), body = text ? (JSON.parse(text) as Item) : {};
      this.requests.push({ method: req.method!, path, token: req.headers.authorization, version: req.headers["notion-version"] as string | undefined });
      if (this.before(path, res)) return;
      const send = (status: number, value: unknown) => void res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      const file = this.files.get(path);
      if (file) return void res.writeHead(200).end(file);
      const cursor = Number(url.searchParams.get("start_cursor") ?? body.start_cursor ?? 0), list = (all: unknown[]) =>
        send(200, { object: "list", results: all.slice(cursor, cursor + this.pageSize), has_more: cursor + this.pageSize < all.length, next_cursor: cursor + this.pageSize < all.length ? String(cursor + this.pageSize) : null });
      const [, what, raw, more, part] = /^\/v1\/(\w+)(?:\/([\w-]+))?(?:\/(\w+))?(?:\/(.+))?$/.exec(path) ?? [], id = (raw ?? "").replaceAll("-", "");
      if (what === "search" && req.method === "POST") return list([...this.objects].filter(([hex]) => !this.hidden.has(hex)).map(([, object]) => object));
      if (what === "databases" && more === "query" && req.method === "POST" && this.rows.has(id)) return list(this.rows.get(id)!.map((hex) => this.objects.get(hex)));
      if (what === "blocks" && more === "children" && this.children.has(id)) return list(this.children.get(id)!);
      if (what === "pages" && more === "properties") {
        const property = Object.values(this.objects.get(id)!.properties as Record<string, Item>).find((one) => one.id === part)!, type = property.type as string;
        return list(((property.all ?? property[type]) as unknown[]).map((item) => ({ object: "property_item", type, [type]: item })));
      }
      const object = (what === "pages" || what === "databases") && !more ? this.objects.get(id) : undefined;
      return object ? send(200, object) : send(404, { object: "error", status: 404, code: "object_not_found", message: "secret details" });
    });
  }
}

let dir: string, db: OneDb, memory: MemoryForestAdapter, notion: FakeNotion;
const limits = { ...TRANSFER_LIMITS }, TOKEN = "ntn_made_up_for_this_test_only", RECORDS: ImportOptions = { destination: "records", conflicts: "skip" };

beforeEach(async () => {
  dir = realpathSync(await mkdtemp(path.join(os.tmpdir(), "solum-notion-api-")));
  db = new OneDb({ workspaceDir: path.join(dir, "workspace") });
  memory = new MemoryForestAdapter(path.join(dir, "memory"));
  await memory.init();
  notion = await new FakeNotion().open();
});
afterEach(async () => {
  Object.assign(TRANSFER_LIMITS, limits);
  db.close();
  await notion.close();
  await rm(dir, { recursive: true, force: true });
});

const id = (n: number) => n.toString(16).padStart(4, "0").repeat(8);
const [HOME, NOTES, TASKS, DESIGN, LAUNCH, OTHER, LINKED, LATE] = Array.from({ length: 8 }, (_, i) => id(i + 1)) as [string, string, string, string, string, string, string, string];
const target = () => ({ db, memory, instance: "a" });
const read = (signal = new AbortController().signal) => readNotion({ token: TOKEN, signal, place: notion.place });
const look = (copy: NotionCopy, options = RECORDS) => previewImport(target(), { notion: copy }, options);
async function bring(options = RECORDS) {
  const copy = await read(), seen = await look(copy, options);
  return { copy, seen, ...(await importNotes(target(), { notion: copy }, options, seen.receipt)) };
}
type Seen = Awaited<ReturnType<typeof look>>;
const titled = (title: string) => db.listRecords().find((record) => record.title === title)!;
const planned = (seen: Seen, title: string) => seen.notes.find((note) => note.title === title)!;
const told = (seen: Seen, title: string) => Object.fromEntries(planned(seen, title).differences.map(({ what, names }) => [what, names]));
const link = (title: string) => `[${title}](solum://record/${titled(title).id})`;
const text = (words: string, more: Item = {}) => ({ rich_text: words ? [run(words)] : [], ...more });
const top = { type: "workspace", workspace: true }, on = (hex: string) => ({ type: "page_id", page_id: uuidOf(hex) }), rowOf = (hex: string) => ({ type: "database_id", database_id: uuidOf(hex) });

/** A page with a page and a database on it, and two rows of which one is only a row. */
function workspace() {
  const b = notion.block.bind(notion);
  notion.page(HOME, "집", top, [
    b("paragraph", text("Welcome.")), b("image", { ...notion.file("photo.png", "PNG"), caption: [run("The view")] }), notion.sub("child_page", NOTES, "Notes"), notion.sub("child_database", TASKS, "Tasks"),
  ], { icon: { type: "emoji", emoji: "🏠" }, cover: notion.file("cover.jpg", "JPG") });
  notion.page(NOTES, "Notes", on(HOME), [b("paragraph", { rich_text: [run("Ask about "), mention(DESIGN, "Design"), run(" and "), mention(OTHER, "Elsewhere"), run(".")] })]);
  notion.table(TASKS, "Tasks", on(HOME), { Status: "status", Due: "date", Cost: "number", Labels: "multi_select", Ok: "checkbox", Next: "relation", Brief: "files", Owner: "people", Sum: "formula", Press: "button" }, [DESIGN, LAUNCH], { description: [run("All that is to do.")] });
  const row = (more: Item) => ({ Status: { id: "s", type: "status", status: null }, Press: { id: "p", type: "button", button: {} }, ...more });
  notion.page(DESIGN, "Design", rowOf(TASKS), [b("paragraph", text("Text"))], {}, row({
    Status: { id: "s", type: "status", status: { name: "In progress" } }, Due: { id: "d", type: "date", date: { start: "2026-05-03", end: null, time_zone: null } }, Cost: { id: "c", type: "number", number: 1200.5 },
    Labels: { id: "l", type: "multi_select", multi_select: [{ name: "web" }, { name: "urgent" }] }, Ok: { id: "o", type: "checkbox", checkbox: true },
    Next: { id: "n", type: "relation", relation: [{ id: uuidOf(LAUNCH) }], has_more: true, all: [{ id: uuidOf(LAUNCH) }, { id: uuidOf(OTHER) }] },
    Brief: { id: "b", type: "files", files: [{ name: "brief.csv", ...notion.file("brief.csv", "a,b\n1,2\n") }, { name: "web", type: "external", external: { url: "https://example.com/x.pdf" } }] },
    Owner: { id: "w", type: "people", people: [{ object: "user", id: "u1", name: "Kim" }] }, Sum: { id: "f", type: "formula", formula: { type: "number", number: 2401 } },
  }));
  notion.page(LAUNCH, "Launch", rowOf(TASKS), [b("paragraph", text(""))], {}, row({
    Status: { id: "s", type: "status", status: { name: "Waiting" } }, Due: { id: "d", type: "date", date: { start: "2026-05-03T09:00:00", end: "2026-05-04T09:00:00", time_zone: "Asia/Seoul" } }, Ok: { id: "o", type: "checkbox", checkbox: false },
  }));
}

describe("reading a workspace of Notion", () => {
  it("brings the pages, the rows with the kinds of their columns, the links and the files", async () => {
    workspace();
    notion.hidden.add(NOTES);
    const { seen, created } = await bring();
    expect(seen).toMatchObject({ format: "notion", counts: { create: 5, conflict: 0 }, leftOut: [] });
    expect([created, seen.notes.map(({ title }) => title)]).toEqual([5, ["집", "Notes", "Tasks", "Design", "Launch"]]);
    const home = titled("집"), tasks = titled("Tasks"), design = titled("Design"), launch = titled("Launch");
    expect(home).toMatchObject({ body: `Welcome.\n\n![](${encodeURIComponent("집")}/photo.png)\n\nThe view\n\n${link("Notes")}\n\n${link("Tasks")}`, properties: { Icon: "🏠" } });
    expect(home.attachments.map(({ name }) => name).sort()).toEqual(["cover.jpg", "photo.png"]);
    expect(await readFile(path.join(db.workspaceDir, home.attachments.find(({ name }) => name === "photo.png")!.relativePath), "utf8")).toBe("PNG");
    expect(titled("Notes").body).toBe(`Ask about ${link("Design")} and [Elsewhere](https://www.notion.so/${OTHER}).`);
    expect([titled("Notes").partOf, tasks.partOf, design.partOf, launch.partOf]).toEqual([[home.id], [home.id], [tasks.id], [tasks.id]]);
    expect(design).toMatchObject({
      status: "in_progress", dueAt: "2026-05-03", tags: ["Tasks"], attachments: [{ name: "brief.csv" }],
      properties: { Cost: 1200.5, Labels: ["web", "urgent"], Ok: true, Next: ["Launch", `https://www.notion.so/${OTHER}`], Brief: ["brief.csv", "https://example.com/x.pdf"], Owner: "Kim", Sum: "2401" },
      body: `**Next**: ${link("Launch")}, https://www.notion.so/${OTHER}\n\nText`,
    });
    expect(launch).toMatchObject({ startAt: "2026-05-03T00:00:00.000Z", endAt: "2026-05-04T00:00:00.000Z", properties: { Status: "Waiting", Ok: false }, body: expect.stringContaining("- **Ok**: false") });
    expect(tasks.body).toBe("All that is to do.\n\n- **Name** `title`\n- **Status** `status` In progress, Waiting\n- **Due** `date`\n- **Cost** `number`\n- **Labels** `multi_select` web, urgent\n- **Ok** `checkbox`\n- **Next** `relation`\n- **Brief** `file`\n- **Owner** `person`\n- **Sum** `formula`\n- **Press** `button`");
    expect(told(seen, "Tasks")).toEqual({ view: [], unsupported: ["Press"], computed: ["Sum"], people: ["Owner"] });
    expect(told(seen, "Design")).toMatchObject({ relation: [`https://www.notion.so/${OTHER}`] });
    expect(told(seen, "Notes")).toEqual({ link: ["Elsewhere"] });
  });

  it("sends the token to the API alone, and only reads", async () => {
    workspace();
    await read();
    const { requests } = notion, files = requests.filter(({ path }) => path.startsWith("/files/"));
    expect(files.map(({ token, version }) => [token, version])).toEqual(Array(3).fill([undefined, undefined]));
    for (const { method, path, token, version } of requests.filter((one) => !files.includes(one))) {
      expect([token, version]).toEqual([`Bearer ${TOKEN}`, "2022-06-28"]);
      if (method !== "GET") expect(path).toMatch(/^\/v1\/(?:search|databases\/[\w-]+\/query)$/);
    }
  });

  it("writes nothing before the import, and nothing of the token ever", async () => {
    workspace();
    const copy = await read();
    await look(copy);
    expect([db.listRecords(), await readdir(db.workspaceDir)]).toEqual([[], expect.not.arrayContaining(["uploads"])]);
    await bring();
    db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    for (const name of (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())) expect((await readFile(path.join(name.parentPath, name.name))).includes(TOKEN), name.name).toBe(false);
    expect(JSON.stringify(copy)).not.toContain(TOKEN);
  });

  it("keeps every usual kind of block", async () => {
    const b = notion.block.bind(notion), p = (words: string) => b("paragraph", text(words)), cell = (words: string) => [run(words)];
    notion.page(HOME, "All", top, [
      b("heading_1", text("One")), b("heading_2", text("Two"), [p("Under it")]), b("heading_3", text("Three")),
      b("paragraph", { rich_text: [run("a "), run("bold", { bold: true }), run(" both", { bold: true, italic: true }), run(" x*y ", { code: true }), run("gone", { strikethrough: true }), run("site", {}, "https://example.com/(a)"), run(" red", { color: "red" }), { type: "equation", equation: { expression: "x^2" }, plain_text: "x^2" }] }, [p("Below")]),
      b("bulleted_list_item", text("A"), [b("bulleted_list_item", text("A1"))]), b("bulleted_list_item", text("B")),
      b("numbered_list_item", text("First", { list_start_index: 3 })), b("numbered_list_item", text("Second")),
      b("to_do", text("Done", { checked: true })), b("to_do", text("Open", { checked: false })), b("toggle", text("More"), [p("Hidden")]),
      b("callout", text("Mind <this> & that", { icon: { type: "emoji", emoji: "💡" } }), [p("and more")]), b("quote", text("Said")), b("divider"),
      b("code", { ...text("if (a < b) {\n  go()\n}"), language: "javascript", caption: [] }), b("equation", { expression: "E=mc^2" }),
      b("table", { table_width: 2 }, [b("table_row", { cells: [cell("A"), cell("B|C")] }), b("table_row", { cells: [cell("1"), cell("2")] })]),
      b("column_list", {}, [b("column", {}, [p("Left")]), b("column", {}, [p("Right")])]),
      b("synced_block", { synced_from: { block_id: uuidOf(OTHER) } }, [p("Copied")]),
      b("bookmark", { url: "https://example.com/x", caption: [run("Look")] }), b("embed", { url: "https://example.com/y" }), b("link_to_page", { type: "page_id", page_id: uuidOf(NOTES) }),
      b("file", { ...notion.file("notes.md", "# No note"), name: "notes.md", caption: [] }), b("video", { type: "external", external: { url: "https://example.com/v" } }),
      notion.sub("child_database", LINKED, "A view"), b("table_of_contents"), b("unsupported", { block_type: "ai_block" }), b("tab_of_tomorrow", text("Still text")),
    ]);
    notion.page(NOTES, "Notes", top);
    const { seen } = await bring();
    expect(titled("All").body).toBe([
      "# One", "- Two\n\n  Under it", "### Three", "a **bold *both***` x*y `~~gone~~[site](https://example.com/%28a%29) red`x^2`", "Below", "- A\n  - A1\n- B\n3. First\n4. Second\n- [x] Done\n- [ ] Open\n- More\n\n  Hidden",
      "> 💡 Mind <this> & that\n>\n> and more", "> Said", "---", "```javascript\nif (a < b) {\n  go()\n}\n```", "`E=mc^2`", "| A | B\\|C |\n| --- | --- |\n| 1 | 2 |", "Left", "Right", "Copied",
      "[https://example.com/x](https://example.com/x)", "Look", "[https://example.com/y](https://example.com/y)", link("Notes"), "[notes.md](All/notes.md)", "[https://example.com/v](https://example.com/v)", `[A view](https://www.notion.so/${LINKED})`, "Still text",
    ].join("\n\n"));
    expect(told(seen, "All")).toEqual({ toggle: ["Two", "More"], color: ["red"], equation: ["x^2", "E=mc^2"], callout: ["💡Mind <this> & thatand more"], columns: [], bookmark: ["https://example.com/x"], link: ["A view"], unsupported: ["A view", "ai_block", "tab_of_tomorrow"] });
    // A file that is Markdown itself is a file here, and no note.
    expect([titled("All").attachments.map(({ name }) => name), db.countRecords()]).toEqual([["notes.md"], 2]);
  });

  it("takes any title and any name of a file", async () => {
    const odd = [["node_modules", ".env"], ["../../etc", "a/b#1 (2).txt"], ["", `${"f".repeat(300)}.html`], ["<b>&amp;", `x ${OTHER}.csv`]] as const;
    odd.forEach(([title, name], i) => notion.page(id(50 + i), title, top, [notion.block("file", { type: "file", file: notion.file("plain", "x").file, name })]));
    const { seen } = await bring();
    expect(seen.notes.map(({ title, files, missing }) => [title, files, missing])).toEqual(expect.arrayContaining([["node_modules", 1, []], ["../../etc", 1, []], ["Untitled", 1, []], ["<b>&amp;", 1, []]]));
  });

  it("puts pages of one name with files of one name apart", async () => {
    const image = (name: string, content: string) => notion.block("image", notion.file(name, content));
    notion.page(HOME, "Log", top, [image("a.png", "1"), notion.sub("child_page", LATE, "Day")]);
    notion.page(NOTES, "Log", top, [image("a.png", "1")]);
    notion.page(LATE, "Day", { type: "block_id", block_id: uuidOf(OTHER) });
    const { seen } = await bring();
    expect(seen.counts.create).toBe(3);
    expect(db.listRecords().filter(({ title }) => title === "Log").map(({ attachments }) => attachments.length)).toEqual([1, 1]);
    expect(db.getRecord(titled("Day").partOf![0]!)!.body).toContain(link("Day"));
    expect(planned(seen, "Day").differences).toEqual([]);
  });
});

describe("reading it once more", () => {
  it("brings nothing twice, only what changed, and never over what the user has changed", async () => {
    workspace();
    await bring();
    const before = db.listRecords();
    expect((await bring()).seen.counts).toEqual({ create: 0, copy: 0, update: 0, duplicate: 5, conflict: 0 });
    expect(db.listRecords()).toEqual(before);
    db.updateRecord(titled("Notes").id, { body: "Mine" }, "user");
    notion.children.set(NOTES, [notion.block("paragraph", text("Theirs"))]);
    notion.children.set(LAUNCH, [notion.block("paragraph", text("Now a text"))]);
    const { seen } = await bring();
    expect(planned(seen, "Notes")).toMatchObject({ action: "conflict", because: "edited", fields: ["body"] });
    expect(planned(seen, "Launch").action).toBe("update");
    expect([titled("Notes").body, titled("Launch").body, db.countRecords()]).toEqual(["Mine", "Now a text", 5]);
  });

  it("knows the pages that came from an export before", async () => {
    const files = { [`Home ${HOME}.md`]: "# Home\n\nText", [`Home/Tasks ${TASKS}.csv`]: "Name,Cost\nOne,1\n" };
    const source = { files: [{ path: "Export.zip", contentBase64: writeZip(Object.entries(files).map(([path, content]) => ({ path, bytes: Buffer.from(content) }))).toString("base64") }] };
    await importNotes(target(), source, RECORDS, (await previewImport(target(), source, RECORDS)).receipt);
    const ids = db.listRecords().map((record) => record.id).sort();
    notion.page(HOME, "Home", top, [notion.block("paragraph", text("Text"))]);
    notion.table(TASKS, "Tasks", on(HOME), { Cost: "number" }, [DESIGN]);
    // In CSV, a row without a page has no id. It is known by its name.
    notion.page(DESIGN, "One", rowOf(TASKS), [], {}, { Cost: { id: "c", type: "number", number: 2 } });
    const { seen } = await bring();
    expect([planned(seen, "Home").action, planned(seen, "One").action, seen.counts.create]).toEqual(["duplicate", "update", 0]);
    expect([titled("One").properties.Cost, db.listRecords().map((record) => record.id).sort()]).toEqual([2, ids]);
  });

  it("leaves a page alone of which only a part came, and says so", async () => {
    workspace();
    notion.children.get(NOTES)!.push(...["b", "c"].map((words) => notion.block("paragraph", text(words))));
    await bring();
    const notes = titled("Notes"), home = titled("집"), design = titled("Design");
    // The second part of the text, and the whole table, do not come.
    let asked = 0;
    notion.before = (path, res) => {
      const fails = (path === `/v1/blocks/${NOTES}/children` && ++asked > 1) || path === `/v1/databases/${TASKS}/query`;
      if (fails) res.writeHead(path.includes("query") ? 400 : 503).end("{}");
      return fails;
    };
    const { seen, created, updated } = await bring();
    expect([created, updated, seen.counts.conflict]).toEqual([0, 0, 4]);
    for (const title of ["Notes", "Tasks", "Design", "Launch"]) expect(planned(seen, title)).toMatchObject({ action: "conflict", because: "unread" });
    expect([db.getRecord(notes.id), db.getRecord(home.id), db.getRecord(design.id)]).toEqual([notes, home, design]);
    // Into an empty memory neither.
    expect((await look(await read(), { destination: "memory", conflicts: "copy" })).counts).toMatchObject({ create: 1, conflict: 4 });
  });
});

describe("when something goes wrong", () => {
  const status = (code: number, headers = {}, times = Infinity) => {
    let left = times;
    notion.before = (path, res) => path.startsWith("/v1/") && left-- > 0 && !!res.writeHead(code, headers).end(JSON.stringify({ message: "Bearer " + TOKEN }));
  };

  it("waits when Notion says so, and goes on", async () => {
    workspace();
    const from = performance.now();
    status(429, { "Retry-After": "60" }, 2);
    expect((await read()).pages).toHaveLength(4);
    expect(performance.now() - from).toBeGreaterThan(110);
    status(500, {}, 2);
    expect((await read()).pages).toHaveLength(4);
  });

  it("says what the user can do, without the token and without the words of the server", async () => {
    workspace();
    for (const [code, words] of [[401, "did not accept"], [403, "Allow it to read content"], [429, "wait for longer"]] as const) {
      status(code);
      const error = (await read().catch((problem: Error) => problem)) as Error;
      expect(error.message).toContain(words);
      expect(String(error.stack) + JSON.stringify(error)).not.toContain(TOKEN);
    }
    notion.before = () => false;
    notion.objects.clear();
    await expect(read()).rejects.toThrow("cannot see any page");
    for (const odd of ["", "short", "ntn_with a space in the middle", "ntn_line\nbreak-and-more-letters"]) expect(() => checkNotionToken(odd)).toThrow(/^This is not a token of Notion/);
    await notion.close();
    await expect(readNotion({ token: TOKEN, signal: new AbortController().signal, place: { api: "http://127.0.0.1:9/v1", second: 1 } })).rejects.toThrow("Notion could not be reached. Nothing was imported.");
    await notion.open();
  });

  it("ends as a whole when Notion goes away in the middle, instead of page by page", async () => {
    workspace();
    notion.before = (path, res) => path.includes("/blocks/") && !!res.writeHead(502).end();
    await expect(read()).rejects.toThrow("Notion could not be reached");
  });

  it("can be stopped at any time", async () => {
    workspace();
    const stopping = new AbortController();
    notion.before = (path) => path.includes("/blocks/") && (stopping.abort(), true);
    await expect(read(stopping.signal)).rejects.toThrow(/abort/i);
  });

  it("names files that do not come, follows none to somewhere else, and goes to no private place for one", async () => {
    const b = notion.block.bind(notion), away = (url: string) => ({ type: "file", file: { url } });
    notion.files.set("/files/inside.txt", Buffer.from("inside"));
    notion.before = (path, res) => path === "/files/moved.txt" && !!res.writeHead(302, { Location: notion.root + "/files/inside.txt" }).end();
    notion.page(HOME, "Files", top, [b("file", away(notion.root + "/files/moved.txt")), b("file", away(notion.root + "/files/gone.md")), b("file", away("ftp://example.com/a")), b("pdf", { ...notion.file("big.pdf", "x".repeat(5000)), caption: [] })]);
    TRANSFER_LIMITS.bytes = 5000;
    const { seen } = await bring();
    expect(planned(seen, "Files")).toMatchObject({ files: 0, missing: ["Files/a", "Files/big.pdf", "Files/gone.md", "Files/moved.txt"] });
    expect(notion.requests.some(({ path }) => path === "/files/inside.txt")).toBe(false);
  });

  it("takes no more than Solum can hold", async () => {
    workspace();
    TRANSFER_LIMITS.files = 3;
    await expect(read()).rejects.toThrow("more than Solum takes at once");
  });
});

it("asks only for public places in the app", async () => {
  const { reach } = await import("../adapters/mcpReach.js");
  // As `download` does it when the API is the real one.
  for (const address of ["https://127.0.0.1/x", "https://169.254.169.254/latest", "https://[::1]/x", "http://example.com/x", "https://localhost/x"]) await expect(reach(new URL(address), { local: false, raw: true }), address).rejects.toThrow(/Solum does not go there/);
});
