import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, normalize, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackup } from "../backup/backup.js";
import { encryptBackups, stopEncryptingBackups } from "../backup/encryption.js";
import { OneDb } from "../db/oneDb.js";
import { ProjectProfileStore } from "../profiles/projectProfiles.js";
import { updateSettings } from "../settings/settings.js";
import { APP_NAMES, appFolders, findPlaces, planRemoval, trashCommand, type Computer, type PlaceKind } from "./places.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let base: string, home: string, workspace: string, db: OneDb, computer: Computer;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "solum 자리 ")));
  home = join(base, "home");
  workspace = join(home, ".solum");
  mkdirSync(join(base, "tmp"), { recursive: true });
  db = new OneDb({ workspaceDir: workspace });
  computer = { platform: "darwin", home, temporary: join(base, "tmp"), env: {} };
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true, maxRetries: 10 });
});

const put = (path: string, content = "x") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, content); };
const look = () => findPlaces(db, computer);
const of = async (kind: PlaceKind) => (await look()).places.filter((place) => place.kind === kind);
const files = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(root, entry.name)) : [join(root, entry.name)])).sort();

describe("the places of Solum", () => {
  it("are only what is there: a new one has its workspace and nothing else", async () => {
    const before = files(base), { places, platform } = await look();
    expect([platform, places.map(({ kind, path }) => [kind, path])]).toEqual(["darwin", [["workspace", workspace]]]);
    expect(places[0]).toMatchObject({ owner: "solum", items: [{ path: workspace, folder: true }], parts: [{ kind: "database", names: ["solum.db", "solum.db-shm", "solum.db-wal"] }] });
    expect(places[0]!.bytes).toBeGreaterThan(0);
    // It has only looked.
    expect(files(base)).toEqual(before);
  });

  it("say where the files of this device in the sync folder are, and leave those of the others", async () => {
    const dir = join(base, "cloud"), device = "0b1f1a2a-696c-4230-b113-083ac437031f", mine = join(dir, "solum-sync/devices", device);
    put(join(mine, "000001.age")); put(join(mine, ".000002.age.icloud")); put(join(dir, "solum-sync/devices/another/000001.age"));
    db.setSetting("sync.folder", { on: true, dir, device, bytes: 5 });
    expect(await of("sync")).toMatchObject([{ path: mine, owner: "solum", there: true, items: [{ path: mine, folder: true }] }]);
    const before=files(dir);
    db.setSetting("sync.folder",{ on:false, dir,device,bytes:5,suspended:true });
    expect(await of("sync")).toEqual([]);
    expect(files(dir)).toEqual(before);
    db.setSetting("sync.folder",{ on:true, dir,device,bytes:5 });
    put(join(mine, "letter.txt"));
    expect(await of("sync")).toMatchObject([{ items: [], stays: ["letter.txt"] }]);
    rmSync(dir, { recursive: true });
    expect(await of("sync")).toMatchObject([{ path: mine, items: [], there: false }]);
  });

  it("say what is in the workspace by kind, with passwords and what a restore has set aside", async () => {
    for (const path of ["uploads/a.png", "recordings/r.wav", "incoming/a.part", "memory-forest/02-ltm/a.md", "llm-wiki/index.md", "memory-plugins/x/data/y", "credentials/a", "credentials-mcp/b", "credentials-memory/key", "credentials-calendar/c", "credentials-devices/k", "credentials-sync/c", ".solum-keychain/credentials/x.json", "before-restore-20300101-000000_2/solum.db", "restore/state.json",
      "restore.lock", "locks/solum.db-1", "agents/solum-mcp", "forest/handover-solum.jsonl", "config-copies/codex-1-config.toml", "skill-copies/notes-1/SKILL.md", "telemetry/install.json", ".reprise-import/x.part", "scheduler.json.imported", "model-updates.json", "daemon-ownership.sqlite", ".backup-folder", ".workspace-identity", ".recovery-journal.json", "damaged-20300101-000000/solum.db", ".DS_Store"]) put(join(workspace, path));
    const [place] = await of("workspace");
    expect(Object.fromEntries(place!.parts!.map(({ kind, names }) => [kind, names]))).toEqual({
      database: ["solum.db", "solum.db-shm", "solum.db-wal"], files: ["incoming", "recordings", "uploads"], memory: ["llm-wiki", "memory-forest", "memory-plugins"], passwords: [".solum-keychain", "credentials", "credentials-calendar", "credentials-devices", "credentials-mcp", "credentials-memory", "credentials-sync"],
      before_restore: ["before-restore-20300101-000000_2", "damaged-20300101-000000", "restore"], upkeep: [".backup-folder", ".recovery-journal.json", ".reprise-import", ".workspace-identity", "agents", "config-copies", "daemon-ownership.sqlite", "forest", "locks", "model-updates.json", "restore.lock", "scheduler.json.imported", "skill-copies", "telemetry"],
    });
    expect([place!.items, place!.stays]).toEqual([[{ path: workspace, folder: true }], undefined]);
  });

  it("name the folder with the added accounts of AI programs, by its number and never by who they are", async () => {
    const root = join(home, ".solum-ai-accounts");
    expect(await of("ai_accounts")).toEqual([]);
    put(join(root, "claude-1a2b3c4d/home/.credentials.json")); put(join(root, "codex-1a2b3c4d/home/auth.json")); put(join(root, "answers-claude.json"));
    expect(await of("ai_accounts")).toMatchObject([{ path: root, owner: "solum", count: 2, items: [{ path: root, folder: true }] }]);
    const list = await look();
    expect(planRemoval(list, list.digest, [`ai_accounts ${root}`])).toEqual([{ kind: "ai_accounts", folders: [{ from: home, names: [".solum-ai-accounts"] }] }]);
  });

  it("tell how many passwords are in a keychain, which nobody can move to the trash", async () => {
    const index = (folder: string, name: string, text: string) => { put(join(workspace, ".solum-keychain", folder, name)); writeFileSync(join(workspace, ".solum-keychain", folder, name), text); };
    const login = join(home, "Library/Keychains/login.keychain-db"), item = (keychain: string) => JSON.stringify({ createdAt: 1, keychain });
    put(login);
    index("credentials", "a.json", item(login)); index("credentials-mcp", "b.json", item(login)); index("credentials-mcp", "c.json", item("/Volumes/key/other.keychain-db"));
    index("credentials-mcp", "d.json", "{"); index("credentials-mcp", ".e.new", item(login));
    const list = await look(), found = list.places.filter(({ kind }) => kind === "keychain");
    expect(found.map(({ path, owner, items, count, there }) => [path, owner, items, count, there])).toEqual([[login, "yours", [], 2, true], ["/Volumes/key/other.keychain-db", "yours", [], 1, false]]);
    expect(() => planRemoval(list, list.digest, [found[0]!.id])).toThrow("This is not Solum's to remove");
  });

  it("never take the whole folder when something else is in it, or when it holds what the user has connected", async () => {
    put(join(workspace, "uploads/a.png")); put(join(workspace, "my thesis.docx")); put(join(workspace, "llm-wiki/index.md"));
    let [place] = await of("workspace");
    expect(place!.stays).toEqual(["my thesis.docx"]);
    expect(place!.items.map(({ path }) => path)).toEqual(["llm-wiki", "solum.db", "solum.db-shm", "solum.db-wal", "uploads"].map((name) => join(workspace, name)));
    rmSync(join(workspace, "my thesis.docx"));
    // A folder of the user's inside of one of Solum's.
    put(join(workspace, "uploads/wiki/index.md"));
    db.setSetting("memory.connectedDirs", { "llm-wiki": join(workspace, "uploads/wiki") });
    [place] = await of("workspace");
    expect([place!.stays, place!.items.map(({ path }) => path).filter((path) => /uploads|solum$/.test(path))]).toEqual([["uploads"], []]);
    db.close();
    // The home folder as the workspace.
    db = new OneDb({ workspaceDir: home });
    rmSync(workspace, { recursive: true });
    [place] = await of("workspace");
    expect(place!.items.map(({ path }) => path)).toEqual(["solum.db", "solum.db-shm", "solum.db-wal"].map((name) => join(home, name)));
  });

  it("know a workspace behind a link, and another one in the usual place", async () => {
    db.close();
    symlinkSync(join(base, "disk"), join(base, "link"), "dir");
    mkdirSync(join(base, "disk"));
    db = new OneDb({ workspaceDir: join(base, "link") });
    const { places } = await look();
    expect(places[0]).toMatchObject({ kind: "workspace", path: join(base, "link"), leadsTo: join(base, "disk"), items: [{ path: join(base, "disk"), folder: true }, { path: join(base, "link"), folder: false }] });
    expect(places[1]).toMatchObject({ kind: "other_workspace", path: workspace, owner: "yours", items: [] });
  });

  it("have the backups of this workspace, and not those of another one or other things in the folder", async () => {
    const folder = join(base, "backups"), other = new OneDb({ workspaceDir: join(base, "other") });
    updateSettings(db, { advanced: { backupDir: folder } });
    expect(await of("backups")).toMatchObject([{ there: false, items: [] }]);
    const { name } = await createBackup(db, folder, { now: new Date(2030, 0, 1) });
    await createBackup(other, folder, { now: new Date(2031, 0, 1) });
    other.close();
    put(join(folder, "photos/a.jpg")); put(join(folder, "solum-backup-20320101-000000/manifest.json"), "{");
    db.sqlite.prepare("VACUUM INTO ?").run((put(join(folder, ".solum-backup-20300101-000000-0a1b2c3d.partial/x")), join(folder, ".solum-backup-20300101-000000-0a1b2c3d.partial/solum.db")));
    expect(await of("backups")).toMatchObject([{ path: folder, items: [{ path: join(folder, name) }], others: 2, there: true }]);
    expect((await of("unfinished_backups"))[0]!.items).toEqual([{ path: join(folder, ".solum-backup-20300101-000000-0a1b2c3d.partial"), folder: true }]);
  });

  // A passphrase takes about a second, as in encryption.test.ts, and more when the computer is busy.
  it("have encrypted backups by the workspace that their outer manifest names, and count them", async () => {
    const folder = join(base, "backups"), other = new OneDb({ workspaceDir: join(base, "other") });
    updateSettings(db, { advanced: { backupDir: folder } });
    const plain = await createBackup(db, folder, { now: new Date(2030, 0, 1) });
    expect((await of("backups"))[0]).not.toHaveProperty("encrypted");
    const seen = await encryptBackups(db, "correct horse battery staple", null);
    // Even with the same key, which takes no second passphrase here.
    other.setSetting("backup.encryption", db.getSetting("backup.encryption"));
    const locked = await createBackup(db, folder, { now: new Date(2031, 0, 1) }), theirs = await createBackup(other, folder, { now: new Date(2032, 0, 1) });
    other.close();
    // It still is what it was when new ones are not encrypted any more.
    stopEncryptingBackups(db, seen);
    const part = (n: number, from: string, names: string[]) => { const name = `.solum-backup-20300101-00000${n}-0a1b2c3d.partial`; for (const file of names) { put(join(folder, name, file)); writeFileSync(join(folder, name, file), readFileSync(join(folder, from, file))); } return name; };
    const mine = part(0, locked.name, ["key.age", "files/1.age", "manifest.json"]);
    part(1, theirs.name, ["key.age", "files/1.age", "manifest.json"]);
    // Cut off before its manifest, nothing outside says whose it is.
    const nobodys = [part(2, locked.name, ["files/1.age"]), part(3, locked.name, ["key.age", "contents.age"])];
    expect(await of("backups")).toMatchObject([{ items: [{ path: join(folder, locked.name) }, { path: join(folder, plain.name) }], others: 1, encrypted: 1 }]);
    expect(await of("unfinished_backups")).toMatchObject([{ items: [{ path: join(folder, mine) }], others: 1, unsure: nobodys }]);
  }, 30_000);

  it("have the plain copy of the database that an encrypted backup needs, as long as it is there", async () => {
    updateSettings(db, { appearance: { theme: "dark" } });
    await createBackup(db, join(base, "backups"));
    db.sqlite.prepare("VACUUM INTO ?").run(join(workspace, ".backup-copy-mine.db"));
    const [place] = await of("workspace");
    expect(place!.parts!.find(({ kind }) => kind === "database")!.names).toContain(".backup-copy-mine.db");
    expect([place!.unsure, place!.items]).toEqual([undefined, [{ path: workspace, folder: true }]]);
  });

  it("never have the results of an answer adapter in a folder that the user chose", async () => {
    const tmp = join(base, "tmp"), results = ["manifest.json", "run.lock", "a.pending", "a.answer.json"];
    for (const folder of [join(tmp, "my-results"), join(workspace, "results"), join(base, "backups/solum-backup-20300101-000000")]) for (const file of results) put(join(folder, file), "{}");
    updateSettings(db, { advanced: { backupDir: join(base, "backups") } });
    const list = await look();
    expect(list.places.map(({ kind, items, stays, others }) => ({ kind, paths: items.map(({ path }) => path).filter((path) => /result|solum-backup-/.test(path)), stays, others })))
      .toEqual([{ kind: "workspace", paths: [], stays: ["results"] }, { kind: "backups", paths: [], others: 1 }].map((item) => expect.objectContaining(item)));
    expect(list.places[0]!.items).not.toContainEqual({ path: workspace, folder: true });
  });

  it("list the files of other programs that an extension was added to, as the user's", async () => {
    db.sqlite.exec("CREATE TABLE extension_places (extension_id TEXT NOT NULL, target TEXT NOT NULL, file TEXT NOT NULL, real TEXT, written TEXT NOT NULL, state TEXT NOT NULL, problem TEXT)");
    const claude = join(home, ".claude.json"), codex = join(home, ".codex", "config.toml");
    put(claude);
    const add = db.sqlite.prepare("INSERT INTO extension_places VALUES ('e1', ?, ?, NULL, 'x', 'written', NULL)");
    add.run("claude", claude); add.run("codex", codex); add.run("solum", join(workspace, "solum.db"));
    const list = await look(), found = list.places.filter(({ kind }) => kind === "extension_file");
    expect(found.map(({ path, owner, items, there }) => [path, owner, items, there])).toEqual([[claude, "yours", [], true], [codex, "yours", [], false]]);
    for (const item of found) expect(() => planRemoval(list, list.digest, [item.id])).toThrow("not Solum's");
  });

  it("lists the files of programs that start Solum for an agent, also where the user has written that by hand", async () => {
    const entry = { solum: { command: join(workspace, "agents", "solum-mcp"), args: ["7b0e2c1a-0000-4000-8000-000000000001"] } }, claude = join(home, ".claude.json"), cursor = join(home, ".cursor", "mcp.json");
    put(claude, JSON.stringify({ mcpServers: entry })); put(cursor, JSON.stringify({ mcpServers: { mine: entry.solum } }));
    put(join(home, ".gemini", "settings.json"), JSON.stringify({ mcpServers: { solum: { command: "/elsewhere/agents/solum-mcp" } } }));
    put(join(home, ".codex", "config.toml"), "not = [ toml");
    const found = (await look()).places.filter(({ kind }) => kind === "extension_file");
    expect(found.map(({ path, owner, items }) => [path, owner, items])).toEqual([[claude, "yours", []], [cursor, "yours", []]]);
  });

  it("warns about interrupted speech copies in this workspace and old temp roots without offering deletion or backing them up", async()=>{
    const local=".solum-speech-A1b2C3", old="solum-speech-A1b2C3", shared=join(base,"legacy-shared-tmp");
    const independent=join(base,"another-workspace");
    put(join(workspace,local,"recording.wav"),"invented audio");
    put(join(workspace,local,"piece.wav"),"invented fragment");
    put(join(independent,local,"recording.wav"),"another workspace");
    put(join(computer.temporary,old,"recording.wav"));
    put(join(shared,old,"recording.wav"));
    put(join(shared,"solum-model-A1b2C3","prompt"));
    symlinkSync(join(independent,local),join(shared,"solum-speech-linked"));
    symlinkSync(join(independent,local),join(workspace,".solum-speech-linked"));
    computer.legacySpeechTemporary=shared;
    const listing=await look(), own=listing.places.find(place=>place.kind==="workspace")!;
    expect(own.unsure).toEqual([local,".solum-speech-linked"]);
    expect(own.items.some(item=>item.path===workspace||item.path.startsWith(join(workspace,local)))).toBe(false);
    const tmp=listing.places.filter(place=>place.kind==="temporary");
    expect(tmp).toMatchObject([{path:computer.temporary,items:[],unsure:[old]},{path:shared,items:[],unsure:[old]}]);
    for(const row of tmp)expect(()=>planRemoval(listing,listing.digest,[row.id])).toThrow("not Solum's to remove");
    const plan=planRemoval(listing,listing.digest,[own.id]);
    expect(JSON.stringify(plan)).not.toContain(independent);
    expect(readFileSync(join(independent,local,"recording.wav"),"utf8")).toBe("another workspace");
    const backupDir=join(base,"speech-excluded-backups"),{name}=await createBackup(db,backupDir);
    expect(files(join(backupDir,name)).some(path=>path.includes("solum-speech-")||path.endsWith("piece.wav")||path.endsWith("recording.wav"))).toBe(false);
    expect(readFileSync(join(workspace,local,"recording.wav"),"utf8")).toBe("invented audio");
  });

  it("only show temporary folders with a name of Solum, because nothing says who made them", async () => {
    const tmp = join(base, "tmp"), made = (name: string, ...files: string[]) => { for (const file of files) put(join(tmp, name, file)); chmodSync(join(tmp, name), 0o700); };
    // One of a run that was cut off, and one of the user's that looks just like it.
    made("solum-answer-adapter-aB3xYz", "adapter"); made("solum-answer-adapter-result", "adapter", "my letters.txt"); made("solum-model-aB3xYz", "instructions.txt"); made("solum-model-31337-aB3xYz", "instructions.txt"); made("solum-model-catalog-aB3xYz", "metadata"); made("solum-quota-aB3xYz", "status"); made("solum-install-aB3xYz", "claude"); made("solum-grok-probe-aB3xYz", "probe"); made("solum-grok-home-aB3xYz", "home"); made("solum-grok-status-aB3xYz", "status"); made("solum-grok-cli-aB3xYz", "cli"); made("solum-grok-build-aB3xYz", "build");
    made("solum-model-latest-1", "x"); made("solum-other-aB3xYz", "x"); put(join(tmp, "solum-model-abcdef")); symlinkSync(join(tmp, "solum-other-aB3xYz"), join(tmp, "solum-model-linked"));
    const list = await look(), found = list.places.filter(({ kind }) => kind === "temporary");
    expect(found).toMatchObject([{ path: tmp, items: [], bytes: 0, unsure: ["solum-answer-adapter-aB3xYz", "solum-answer-adapter-result", "solum-grok-build-aB3xYz", "solum-grok-cli-aB3xYz", "solum-grok-home-aB3xYz", "solum-grok-probe-aB3xYz", "solum-grok-status-aB3xYz", "solum-install-aB3xYz", "solum-model-31337-aB3xYz", "solum-model-aB3xYz", "solum-model-catalog-aB3xYz", "solum-quota-aB3xYz"] }]);
    expect(() => planRemoval(list, list.digest, [found[0]!.id])).toThrow("not Solum's to remove");
    expect(list.places.flatMap(({ items }) => items).filter(({ path }) => path.startsWith(tmp))).toEqual([]);
    const uid = process.getuid;
    if (!uid) return;
    try {
      vi.spyOn(process as { getuid(): number }, "getuid").mockReturnValue(uid.call(process) + 1);
      expect(await of("temporary")).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("have what the system keeps for the app, but nothing of others", async () => {
    put(join(home, "Library/WebKit/dev.solum.app/LocalStorage/x"), "12345"); put(join(home, "Library/Preferences/dev.solum.app.plist")); put(join(home, "Library/Caches/solum-desktop/x"));
    put(join(home, "Library/WebKit/dev.solum.application/x")); put(join(home, "Library/Caches/com.example/x"));
    expect((await of("app_data")).map(({ path, bytes }) => [normalize(path), bytes])).toEqual([
      [join(home, "Library/WebKit/dev.solum.app"), 5], [join(home, "Library/Preferences/dev.solum.app.plist"), 1], [join(home, "Library/Caches/solum-desktop"), 1],
    ]);
  });

  it("have what an update of the app has left beside it on a Mac, and the downloads in the workspace", async () => {
    const apps = join(base, "Applications");
    put(join(apps, ".Solum-before/Contents/Info.plist"));
    put(join(workspace, "updates/state.json"), "{}");
    computer = { ...computer, program: join(apps, "Solum.app/Contents/Resources/daemon/daemon/dist/server.js") };
    expect(await of("app_before")).toMatchObject([{ path: join(apps, ".Solum-before"), owner: "solum", items: [{ path: join(apps, ".Solum-before"), folder: true }] }]);
    expect((await of("workspace"))[0]!.parts!.find(({ kind }) => kind === "upkeep")!.names).toContain("updates");
    // With the separators of Windows too, where these tests run as well.
    computer = { ...computer, program: `${apps}\\Solum.app\\Contents\\Resources\\daemon\\daemon\\dist\\server.js` };
    expect((await of("app_before")).map(({ path }) => path)).toEqual([join(apps, ".Solum-before")]);
    // Neither beside a program that is in no app, nor on another system.
    computer = { ...computer, program: join(apps, "solum/daemon/dist/server.js") };
    expect(await of("app_before")).toEqual([]);
    computer = { ...computer, platform: "linux", program: join(apps, "Solum.app/Contents/Resources/daemon/daemon/dist/server.js") };
    expect(await of("app_before")).toEqual([]);
  });

  it("leave everything that is the user's, and name what Solum has written there", async () => {
    const wiki = join(base, "wiki"), plugin = join(base, "plugin"), forest = join(base, "forest");
    put(join(wiki, "index.md"), "mine"); put(join(wiki, ".solum-meta/state.json"), "{}"); put(join(plugin, "main.js"));
    db.setSetting("memory.connectedDirs", { "llm-wiki": wiki, "memory-forest": forest });
    db.setSetting("memory.plugins", { box: plugin });
    db.setSetting("memory.forestAgent", { dir: forest, name: "Solum" });
    const list = await findPlaces(db, { ...computer, program: "/somewhere/server.js" }), at = (kind: PlaceKind) => list.places.filter((place) => place.kind === kind);
    expect(at("memory")).toMatchObject([{ path: wiki, name: "llm-wiki", owner: "yours", there: true, items: [], bytes: 6 }, { path: forest, owner: "yours", there: false, items: [] }]);
    expect(at("memory_notes")).toMatchObject([{ owner: "solum", items: [{ path: join(wiki, ".solum-meta"), folder: true }] }]);
    expect([at("plugin"), at("forest_agent"), at("program")]).toMatchObject([[{ path: plugin, owner: "yours", items: [] }], [{ path: forest, name: "Solum", owner: "yours", items: [] }], [{ path: "/somewhere/server.js", owner: "yours", items: [] }]]);
    for (const place of list.places) if (place.owner === "yours") expect(() => planRemoval(list, list.digest, [place.id])).toThrow("not Solum's");
  });
});

describe("what the user has connected", () => {
  const cache = () => join(home, "Library/Caches/dev.solum.app");
  const memory = (dir: string) => db.setSetting("memory.connectedDirs", { "llm-wiki": dir });
  /** The places that a plan can have. */
  const free = async () => (await look()).places.filter(({ items }) => items.length).map(({ kind }) => kind);

  it("keeps the place around it from going, however its path is written", async () => {
    put(join(cache(), "wiki/index.md"), "mine"); put(join(cache(), "x"));
    symlinkSync(join(cache(), "wiki"), join(base, "link")); symlinkSync(join(home, "Library"), join(base, "lib"));
    const inside = join(cache(), "wiki");
    for (const dir of [inside, cache(), `${inside}/`, `${cache()}/x/../wiki`, join(base, "link"), join(base, "lib/Caches/dev.solum.app/wiki"), join(home, "library/CACHES/Dev.Solum.App/wiki"), join(cache(), "not there now"), join(home, "Library")]) {
      memory(dir);
      const list = await look(), found = list.places.find(({ kind }) => kind === "app_data")!;
      expect([dir, found.items, found.stays]).toEqual([dir, [], [resolve(dir)]]);
      expect(() => planRemoval(list, list.digest, [found.id])).toThrow("not Solum's");
    }
    // One with nearly the same name is another.
    memory(`${cache()}-mine`);
    expect(await free()).toEqual(["workspace", "app_data"]);
  });

  it("counts for the folder of a project with a profile, and a whole home folder as one keeps nothing back", async () => {
    put(join(cache(), "x")); put(join(home, "Library/Caches/solum-desktop/x"));
    const profiles = new ProjectProfileStore(db);
    profiles.bindFolder(home, "default");
    expect(await free()).toEqual(["workspace", "app_data", "app_data"]);
    profiles.bindFolder(join(cache(), "project"), "default");
    expect(await free()).toEqual(["workspace", "app_data"]);
  });

  it("counts for a link that is the place itself", async () => {
    put(join(base, "disk/wiki/index.md")); mkdirSync(join(cache(), ".."), { recursive: true }); symlinkSync(join(base, "disk"), cache());
    memory(join(base, "disk/wiki"));
    expect(await free()).toEqual(["workspace"]);
  });

  it("counts for each kind of place, and for a plugin, a forest, the workspace, a keychain and the folder for backups", async () => {
    const backups = join(base, "backups");
    put(join(cache(), "x")); put(join(backups, "photo.jpg"));
    updateSettings(db, { advanced: { backupDir: backups } });
    const { name } = await createBackup(db, backups);
    expect(await free()).toEqual(["workspace", "backups", "app_data"]);
    for (const [dir, stays] of [[cache(), "app_data"], [join(backups, name, "a"), "backups"]] as const) {
      db.setSetting("memory.plugins", { box: dir });
      expect((await free()).includes(stays), stays).toBe(false);
    }
    // The notes of one that comes with Solum, whose folder is behind its name.
    db.setSetting("memory.plugins", { box: `solum:memory-plugin-markdown#${join(cache(), "notes")}` });
    expect(await free()).toEqual(["workspace", "backups"]);
    expect((await look()).places.filter(({ kind }) => kind === "plugin")).toMatchObject([{ path: join(cache(), "notes"), owner: "yours", items: [] }]);
    // All that is in a folder of the user's stays, too.
    db.setSetting("memory.plugins", { box: base });
    expect(await free()).toEqual([]);
    db.setSetting("memory.plugins", {});
    db.setSetting("memory.forestAgent", { dir: join(cache(), "forest"), name: "Solum" });
    expect(await free()).not.toContain("app_data");
    db.setSetting("memory.forestAgent", null);
    updateSettings(db, { advanced: { backupDir: join(cache(), "backups") } });
    expect(await free()).toEqual(["workspace"]);
    updateSettings(db, { advanced: { backupDir: "" } });
    put(join(workspace, ".solum-keychain/credentials/a.json")); writeFileSync(join(workspace, ".solum-keychain/credentials/a.json"), JSON.stringify({ createdAt: 1, keychain: join(cache(), "my.keychain-db") }));
    expect(await free()).toEqual(["workspace"]);
    db.close();
    db = new OneDb({ workspaceDir: join(cache(), "workspace") });
    expect(await free()).toEqual(["workspace"]);
  });

  it("has notes of Solum that go, but not when they are in another folder of the user's", async () => {
    put(join(base, "wiki/.solum-meta/x"));
    memory(join(base, "wiki"));
    expect(await free()).toEqual(["workspace", "memory_notes"]);
    db.setSetting("memory.connectedDirs", { "llm-wiki": join(base, "wiki"), "memory-forest": join(base, "wiki/.solum-meta/x") });
    expect(await free()).toEqual(["workspace"]);
  });
});

describe("what was cut off", () => {
  it("is Solum's only when it says so itself", async () => {
    const folder = join(base, "backups"), other = new OneDb({ workspaceDir: join(base, "other") });
    updateSettings(db, { advanced: { backupDir: folder } });
    const mine = join(folder, (await createBackup(db, folder)).name), theirs = join(folder, (await createBackup(other, folder, { now: new Date(2031, 0, 1) })).name);
    other.close();
    const part = (n: number, files: Record<string, string>, what = "backup") => { const dir = join(folder, `.solum-${what}-20300101-00000${n}-0a1b2c3d.partial`); mkdirSync(dir); for (const [name, from] of Object.entries(files)) writeFileSync(join(dir, name), readFileSync(from)); return basename(dir); };
    put(join(base, "bad"), "{"); put(join(base, "nobody"), "{}");
    const own = [part(0, { "manifest.json": join(mine, "manifest.json") }), part(1, { "solum.db": join(mine, "solum.db") })];
    part(2, { "manifest.json": join(theirs, "manifest.json") }); part(3, { "solum.db": join(theirs, "solum.db"), "manifest.json": join(theirs, "manifest.json") });
    const unsure = [part(4, {}), part(5, { "manifest.json": join(base, "bad") }), part(6, { "manifest.json": join(base, "nobody"), "solum.db": join(mine, "solum.db") }), part(7, { "manifest.json": join(theirs, "manifest.json"), "solum.db": join(mine, "solum.db") }), part(8, { "solum.db": join(base, "bad") })];
    unsure.push(part(9, { "manifest.json": join(mine, "manifest.json") }, "export"));
    const before = files(folder), list = await look(), found = list.places.find(({ kind }) => kind === "unfinished_backups")!;
    expect(found).toMatchObject({ items: own.map((name) => ({ path: join(folder, name), folder: true })), others: 2, unsure });
    expect(files(folder)).toEqual(before);
    const [step] = planRemoval(list, list.digest, [found.id]);
    expect(step).toEqual({ kind: "unfinished_backups", folders: [{ from: folder, names: own }], unsure });
    // With none of its own, there is nothing to choose.
    for (const name of own) rmSync(join(folder, name), { recursive: true });
    const next = await look();
    expect(() => planRemoval(next, next.digest, [found.id])).toThrow("not Solum's");
  });

  it("is in the workspace only when it is a copy of this database", async () => {
    const other = new OneDb({ workspaceDir: join(base, "other") });
    db.setSetting("workspace.id", "me"); other.setSetting("workspace.id", "them");
    for (const [from, name] of [[db, "a"], [other, "b"]] as const) from.sqlite.prepare("VACUUM INTO ?").run(join(workspace, `.backup-copy-${name}.db`));
    other.close();
    put(join(workspace, ".backup-copy-c.db"));
    const [place] = await of("workspace"), names = place!.items.map(({ path }) => basename(path));
    expect([place!.unsure, names]).toEqual([[".backup-copy-b.db", ".backup-copy-c.db"], [".backup-copy-a.db", ".workspace-identity", "solum.db", "solum.db-shm", "solum.db-wal"]]);
  });
});

describe("the plan", () => {
  it("has exactly what was chosen, from the list that was seen", async () => {
    put(join(home, "Library/Caches/dev.solum.app/x")); put(join(workspace, "my.txt"));
    const list = await look(), [mine, cache] = list.places;
    const [one, two] = planRemoval(list, list.digest, [cache!.id, mine!.id]);
    expect(one).toEqual({ kind: "app_data", folders: [{ from: expect.any(String), names: ["dev.solum.app"] }],
      // A path of Windows is none for a Mac, so it gets no command there.
      ...(process.platform !== "win32" && { commands: [`mv -n '${cache!.path}' ~/.Trash/'dev.solum.app (Caches)'`] }) });
    expect(normalize(one!.folders[0]!.from)).toBe(join(home, "Library/Caches"));
    // The workspace has the work of the user, so there is no command for it.
    expect(two).toEqual({ kind: "workspace", folders: [{ from: workspace, names: ["solum.db", "solum.db-shm", "solum.db-wal"] }], stays: ["my.txt"] });
    expect(planRemoval(list, list.digest, [])).toEqual([]);
    expect(() => planRemoval(list, list.digest, ["workspace /"])).toThrow("not Solum's");
    // More text changes nothing about what is where. Another file in the folder does.
    db.createRecord({ type: "note", title: "x".repeat(100_000), provenance: "user_direct" });
    expect((await look()).digest).toBe(list.digest);
    put(join(workspace, "new.txt"));
    const next = await look();
    expect(() => planRemoval(next, list.digest, [mine!.id])).toThrow("Stale list");
  });

  it("gives commands that shells read as one path, for any name, and none for one that a shell could read in another way", () => {
    if (process.platform === "win32") return;
    const bin = join(base, "bin"), trash = join(base, "fake/.Trash");
    mkdirSync(bin); mkdirSync(trash, { recursive: true });
    // Stands in for the program of the system, and says exactly what it was given.
    runnable(join(bin, "gio"), `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)))\n`);
    const names = ["-rf", "--", "two  words", "$(touch pwned)", "`touch pwned`", "$HOME", "~", "*", "a;touch pwned", "a&&touch pwned|x", "''", "'; touch pwned; '", '"', "#", "한글 é 日本", "%PATH%", "{a,b}", "🌲"];
    for (const [index, name] of names.entries()) {
      const path = join(base, `in${index}`, name), env = { ...process.env, HOME: join(base, "fake"), PATH: `${bin}:${process.env.PATH}` };
      mkdirSync(path, { recursive: true });
      expect(JSON.parse(execFileSync("sh", ["-c", trashCommand({ path, folder: true }, "linux")!], { env, cwd: base, encoding: "utf8" }))).toEqual(["trash", path]);
      execFileSync("sh", ["-c", trashCommand({ path, folder: true }, "darwin")!], { env, cwd: base });
      expect([existsSync(path), existsSync(join(trash, `${name} (in${index})`))]).toEqual([false, true]);
      expect(trashCommand({ path: `C:\\${name}`, folder: true }, "win32")).toContain(`DeleteDirectory('C:\\${name.replaceAll("'", "''")}', `);
    }
    expect(existsSync(join(base, "pwned"))).toBe(false);
    // Two folders with the same name both go.
    for (const place of ["Caches", "WebKit"]) { put(join(base, place, "same/x")); execFileSync("sh", ["-c", trashCommand({ path: join(base, place, "same"), folder: true }, "darwin")!], { env: { ...process.env, HOME: join(base, "fake") } }); }
    expect(readdirSync(trash)).toEqual(expect.arrayContaining(["same (Caches)", "same (WebKit)"]));
    // fish reads \\' within quotes as a quote, and csh the exclamation mark as a command from before.
    for (const path of ["/a\\'; touch pwned #", "/a!b", "/a\nb", "/a\rb", "/a\u0085b", "/a\u202eb", "/a\u200bb", "/a\ufffd", "/a\ud800", "-rf", "relative/x"]) for (const platform of ["darwin", "linux"] as const) expect(trashCommand({ path, folder: true }, platform), path).toBeUndefined();
    for (const path of ["C:\\a\nb", "C:\\a\u2019; x", "\\\\server\\share\\x", "\\x", "x", "-x"]) expect(trashCommand({ path, folder: true }, "win32"), path).toBeUndefined();
    expect(appFolders({ platform: "linux", home: "/h", temporary: "/t", env: { XDG_DATA_HOME: "-rf", XDG_CACHE_HOME: "../x" } })).toEqual(APP_NAMES.map((name) => `/h/.config/${name}`));
  });

  it("gives commands that a shell reads as exactly one path, and changes nothing itself", async () => {
    const odd = join(base, `it's $(touch pwned) ${process.platform === "win32" ? "x" : '"x"'} \`y\` ; rm`), trash = join(base, "fake/.Trash");
    put(join(odd, "x")); mkdirSync(trash, { recursive: true });
    const before = files(base), command = trashCommand({ path: odd, folder: true }, "darwin")!;
    expect(files(base)).toEqual(before);
    if (process.platform !== "win32") {
      execFileSync("sh", ["-c", command], { env: { ...process.env, HOME: join(base, "fake") }, cwd: base });
      expect([existsSync(odd), readdirSync(trash), existsSync(join(base, "pwned"))]).toEqual([false, [`${odd.slice(base.length + 1)} (${basename(base)})`], false]);
    }
    expect(trashCommand({ path: "/home/a'b/.cache/x", folder: true }, "linux")).toBe(`gio trash '/home/a'\\''b/.cache/x'`);
    expect(trashCommand({ path: "C:\\Users\\O'Neil\\x", folder: false }, "win32")).toContain("DeleteFile('C:\\Users\\O''Neil\\x', 'OnlyErrorDialogs', 'SendToRecycleBin')");
    for (const [path, platform] of [["/a\nrm -rf ~", "linux"], ["/a\u0000", "darwin"], ["C:\\a’; Remove-Item C:\\", "win32"]] as const) expect(trashCommand({ path, folder: true }, platform)).toBeUndefined();
  });
});

describe("what this list goes by", () => {
  const root = join(import.meta.dirname, "../../../.."), read = (path: string) => readFileSync(join(root, path), "utf8");
  const sources = ["packages/core/src", "packages/daemon/src"].flatMap((dir) => files(join(root, dir)).map((path) => path.slice(root.length + 1).replaceAll("\\", "/"))).filter((path) => path.endsWith(".ts") && !/\.test\.ts$|(?:testVault|testProgram)\.ts$/.test(path));

  it("is what the app is called to the system", () => {
    expect([JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")).identifier, /^name = "([^"]+)"/m.exec(read("apps/desktop/src-tauri/Cargo.toml"))![1]]).toEqual([...APP_NAMES]);
    const at = (platform: NodeJS.Platform, env = {}) => appFolders({ platform, home: platform === "win32" ? "C:\\Users\\me" : "/home/me", temporary: "", env });
    expect(at("win32", { LOCALAPPDATA: "D:\\Local" }).slice(0, 2)).toEqual(["D:\\Local\\dev.solum.app", "C:\\Users\\me\\AppData\\Roaming\\dev.solum.app"]);
    expect(at("linux", { XDG_CACHE_HOME: "/cache" }).slice(0, 3)).toEqual(["/home/me/.local/share/dev.solum.app", "/cache/dev.solum.app", "/home/me/.config/dev.solum.app"]);
    expect(at("darwin")).toContain("/home/me/Library/WebKit/dev.solum.app");
  });

  /**
   * The app says that Solum is a login item only when its switch was turned on (login_item.rs in the shell), has no shortcut that stays without it, and has changed no
   * configuration of other programs. When one of these fails, that is not true any more, or somebody has to look whether it is:
   * then add the new place to `findPlaces`, and change what the app says.
   */
  it("holds for everything that writes a file", () => {
    const writes = /import \{[^}]*\b(?:writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|cp|cpSync|createWriteStream|rename|renameSync|mkdir|mkdirSync|mkdtemp|mkdtempSync|symlink|symlinkSync|link|open|openSync)\b[^}]*\} from "node:fs(?:\/promises)?"|from "\.\.\/replaceFile\.js"/;
    expect(sources.filter((path) => writes.test(read(path)))).toEqual([
      // In the workspace, in folders that the user names, in connected memories, or in a temporary folder with a name of Solum.
      // The first two are of app plugins: one only reads their folder, the other copies one into a temporary folder.
      // Files that a paired device sends: incoming/ while they come, and uploads/ when they are whole (#771).
      "packages/core/src/adapters/deviceFiles.ts",
      // The key of each agent on this computer and the launcher that they start, in the folder `agents` of the workspace (#823).
      "packages/core/src/adapters/localAgents.ts",
      // Opens the head of a history file O_RDONLY for its first timestamp; writes nothing (#622).
      "packages/core/src/agentHistory/sources.ts",
      // A plugin of Solum's own, which tries whether it can get out of the temporary folder that process.ts has made for it (#498).
      "packages/core/src/appPlugins/enforcement.ts",
      // Copies the folder of an app plugin into a temporary folder.
      "packages/core/src/appPlugins/process.ts",
      "packages/core/src/backup/backup.ts",
      // Which files of a prepared restore were checked, beside its copy in `restore/`, and gone with it (#726).
      "packages/core/src/backup/checked.ts",
      "packages/core/src/backup/cutOff.ts", "packages/core/src/backup/restore.ts", "packages/core/src/benchmarks/answerAdapter.ts", "packages/core/src/benchmarks/retrievalBenchmark.ts",
      // Writes the backup folder pointer beside the workspace so a damaged database can still find its backups (#240).
      "packages/core/src/db/backupFolderPointer.ts",
      "packages/core/src/db/oneDb.ts",
      // Writes the recovery journal and keeps the damaged database in a `damaged-…/` folder inside the workspace (#240).
      "packages/core/src/db/recovery.ts",
      // Opens a bounded, regular recovery journal O_RDONLY to derive the current consent fingerprint; no writes.
      "packages/core/src/db/recoveryJournal.ts",
      // Writes the workspace identity beside the workspace so a damaged database can still prove which backups are its own (#240).
      "packages/core/src/db/workspaceIdentity.ts",
      // Writes the copies in the workspace, and a CLI's own settings file, only after a preview the user saw.
      "packages/core/src/extensions/configFile.ts",
      // Writes the skill files into the skill folders of the CLIs, only after a preview the user saw.
      "packages/core/src/extensions/skillFolders.ts",
      "packages/core/src/meetings/recordings.ts",
      "packages/core/src/memory/checkPlugin.ts",
      // A pass of a Memory Forest writes only into the copy in the workspace that it puts into the forest or throws away, and keeps what would have been lost there.
      "packages/core/src/memory/forestCopy.ts",
      // The file with messages for a forest, under forest/ of the workspace (mode 0600) and gone right after `forest intake` has read it (#622).
      "packages/core/src/memory/forestIntake.ts",
      "packages/core/src/memory/forestLock.ts", "packages/core/src/memory/forestPasses.ts", "packages/core/src/memory/forestTools.ts", "packages/core/src/memory/memoryForest.ts", "packages/core/src/memory/memoryHub.ts", 
      // Start the programs in a temporary folder of Solum (a catalog) or of the quota check (who is signed in). Accounts that were added have the folder ~/.solum-ai-accounts, which is a place of its own (#629). Only tests use the stand-ins.
      "packages/core/src/models/accountStatus.ts", "packages/core/src/models/aiAccounts.testPrograms.ts", "packages/core/src/models/aiAccounts.ts", "packages/core/src/models/catalogProcess.ts", "packages/core/src/models/grokCompatibility.ts", "packages/core/src/models/modelUpdates.ts", "packages/core/src/models/providers.ts", "packages/core/src/models/quotaStatus.ts", "packages/core/src/models/usagePrograms.ts",
      // Fetches Claude Code or Codex into a temporary folder of Solum, and puts it into the user's own ~/.local/bin, only after a press on the button that names it (#421).
      "packages/core/src/onboarding/install.ts",
      // Opens a file that is there already and no link, for the ones that read an app plugin, the list of a folder in a chat, a sealed recording (#13) or the
      // models of Codex. Only staging.ts writes into what it gives, and only into its own note in the workspace (#830).
      "packages/core/src/openPlain.ts",
      // Writes the recovery log and safe mode file in the workspace.
      "packages/core/src/recovery/recovery.ts",
      // Puts what one of the others in this list has written in the place of the old one (#830).
      "packages/core/src/replaceFile.ts",
      // A full-size picture in the folder of an import, from where it moves to uploads/ (#131).
      "packages/core/src/reprise/repriseFiles.ts", "packages/core/src/reprise/repriseFrames.ts", "packages/core/src/reprise/repriseMigration.ts", "packages/core/src/reprise/repriseVault.ts", "packages/core/src/reprise/staging.ts", "packages/core/src/scheduler/jobLock.ts",
      "packages/core/src/scheduler/scheduler.ts", "packages/core/src/security/credentials.ts", "packages/core/src/security/keychain.ts",
      // Writes the keyring index in the workspace; the secrets themselves stay in the system keyring.
      "packages/core/src/security/secretService.ts",
      // Writes the credential index and sealed files in the workspace; the secrets themselves stay in Windows Credential Manager.
      "packages/core/src/security/windowsCredentialManager.ts",
      // Writes into a folder of its own in the sync folder that the user has chosen.
      "packages/core/src/sync/folder.ts",
      // Writes old capture pictures half the size inside the workspace uploads/ folder, with a private .shrink- temporary folder there (#135).
      "packages/core/src/timeline/pictureStorage.ts",
      "packages/core/src/transfer/exportAll.ts", "packages/core/src/transfer/exportNotes.ts", "packages/core/src/transfer/exportOutput.ts",
      // The download of an update, in the folder `updates` of the workspace, and what is known of updates there (#134).
      "packages/core/src/updates/updateFetch.ts",
      // A recording from elsewhere, and a large file that comes from a window in pieces, in the folder incoming of the workspace.
      "packages/daemon/src/addedMeeting.ts",
      "packages/daemon/src/app.ts", "packages/daemon/src/comingFiles.ts", "packages/daemon/src/daemonOwnership.ts",
      // Opens what somebody has attached for its start; writes nothing.
      "packages/daemon/src/fileReading.ts",
      // Puts the model for speech into the folder speech-models of the workspace after a yes, and takes it away again (#828).
      "packages/daemon/src/localSpeech.ts",
      // Only tests use this stand-in for the helper that records the screen. It writes into the folder of the test.
      "packages/daemon/src/nativeCapture.testPrograms.ts",
      "packages/daemon/src/nativeMeeting.testPrograms.ts",
      // Owns a private sealed audio copy and pieces under the canonical workspace.
      "packages/daemon/src/nativeSpeechOwner.ts",
      // Opens only bounded, regular NVM alias metadata O_RDONLY.
      "packages/daemon/src/programFolders.ts",
      // Makes the folder `.solum-speech-…` for that copy and its note in `locks`, and removes at a start what a note proves to be left of one.
      "packages/daemon/src/speechCopies.ts",
      // Only removes the copy that the program below has made, in the folder incoming of the workspace (#771).
      "packages/daemon/src/spokenNotes.ts",
      "packages/daemon/src/updates.ts",
      // Opens a sound that somebody has attached; writes nothing.
      "packages/daemon/src/waveFile.ts",
    ]);
    // Every temporary folder has a name that `findPlaces` looks for.
    expect(sources.flatMap((path) => [...read(path).matchAll(/\bmkdtemp(?:Sync)?\((.*)\);/g)].map((found) => found[1]))).toEqual([
      'join(realpathSync(tmpdir()), "solum-plugin-")',
      // The first "quota" is for who is signed in to an account, the second for what is left there.
      ...["answer-adapter", "retrieval-eval", "memory-check", "quota", "model-catalog"].map((name) => `join(tmpdir(), "solum-${name}-")`),
      // Compatibility and model discovery use distinct temporary Grok homes (#941).
      "join(tmpdir(), \"solum-grok-probe-\")", "join(tmpdir(), \"solum-grok-home-\")", "join(tmpdir(), \"solum-grok-home-\")",
      // The folder of a model run carries the id of its Solum, so that what a crash leaves can be found again.
      "join(tmpdir(), `${RUN_FOLDER}${process.pid}-`)",
      // The own home of a Grok run (cli or build), and the one of a Grok sign-in check (#941).
      "join(tmpdir(), `solum-grok-${grokEvidence?.flavor ?? \"cli\"}-`)", "join(tmpdir(), \"solum-grok-status-\")",
      "join(tmpdir(), \"solum-quota-\")", "join(tmpdir(), \"solum-quota-\")",
      // Installer checks, download, installation and sign-in each run in a clean folder (#421, #941).
      ...Array<string>(4).fill('join(tmpdir(), "solum-install-")'),
    ]);
    // Nor in a way that the line above does not see.
    expect(sources.filter((path) => /import (?:\* as )?\w+ from "(?:node:)?fs|import\("(?:node:)?fs/.test(read(path)))).toEqual([]);
    expect(sources.filter((path) => /homedir\b/.test(read(path)))).toEqual(["packages/core/src/adapters/mcpSession.ts", "packages/core/src/agentHistory/sources.ts", "packages/core/src/db/workspaceFilesystem.ts", "packages/core/src/models/aiAccounts.ts", "packages/core/src/models/grokCompatibility.ts", "packages/core/src/models/localModels.ts", "packages/core/src/models/namedChoices.ts", "packages/core/src/models/programs.ts", "packages/core/src/onboarding/install.ts", "packages/core/src/removal/places.ts", "packages/daemon/src/app.ts", "packages/daemon/src/doctor.ts", "packages/daemon/src/localSpeech.ts", "packages/daemon/src/server.ts"]);
    // cliPermissionProbe.ts runs only each CLI's own --version / --help with fixed constant arguments (shell: false, 3 s timeout), reads what it prints and writes no file (#525).
    expect(sources.filter((path) => /\bspawn\w*\(|\bexec(?:File)?(?:Sync)?\(["'`a-z]/.test(read(path)) && /node:child_process/.test(read(path)) || /\b(?:startProgram|askInstalled)\(/.test(read(path)))).toEqual([
      // funnel.ts has Tailscale open a public address for the inbox after a yes, only for as long as solumd runs. Nothing of it stays.
      "packages/core/src/adapters/funnel.ts",
      "packages/core/src/adapters/mcpSession.ts", // portKeeper.ts holds the port of the inbox while an address of the user may lead there, also after solumd. docs/removing-solum.md says how it goes.
      "packages/core/src/adapters/portKeeper.ts", "packages/core/src/adapters/tunnels.ts",
      // Tries to start only the Node.js that is running, to see that it is refused (#498).
      "packages/core/src/appPlugins/enforcement.ts", "packages/core/src/appPlugins/process.ts", "packages/core/src/benchmarks/answerAdapter.ts",
      // Runs macOS's osascript with one of three fixed scripts that read Notes, Contacts and Mail, or open a draft in Mail, after a press of the user. It writes no file (#491, #490, #489).
      "packages/core/src/connectors/automation.ts",
      "packages/core/src/db/workspaceFilesystem.ts", "packages/core/src/extensions/clis.ts", "packages/core/src/memory/agentForest.ts", "packages/core/src/memory/forestAgent.ts", "packages/core/src/memory/forestLock.ts", "packages/core/src/memory/forestPasses.ts", "packages/core/src/memory/forestTools.ts", "packages/core/src/models/accountStatus.ts",
      // The program of the Mac app that asks Apple's model. It writes nothing (#515).
      "packages/core/src/models/appleModel.ts", "packages/core/src/models/catalogProcess.ts", "packages/core/src/models/cliPermissionProbe.ts", "packages/core/src/models/grokCompatibility.ts", "packages/core/src/models/providers.ts", "packages/core/src/models/quotaStatus.ts", "packages/core/src/models/usagePrograms.ts",
      // Runs only the maker's signed program with fixed arguments (install, --version, sign-in), and macOS's codesign on it (#421). On Windows windowsSignature.ts looks at it (#760).
      "packages/core/src/onboarding/install.ts",
      // Asks Windows' own PowerShell with a fixed script for the PATH of a new terminal, and writes no file (#760).
      "packages/core/src/onboarding/windowsPath.ts",
      // Runs Windows' own taskkill with the number of a program that Solum has started (#760).
      "packages/core/src/processTree.ts",
      // Runs macOS's caffeinate with fixed arguments while a Task works, tied to the number of solumd, and asks its pmset for the power. Neither writes a file (#748).
      "packages/core/src/scheduler/keepAwake.ts",
      // Asks Windows' own reg.exe for the time zone, and writes nothing (#830).
      "packages/core/src/scheduler/windowsZone.ts",
      // For keychain.ts, secretService.ts and windowsCredentialManager.ts, which each name one fixed program of the system.
      "packages/core/src/security/passwordGate.ts",
      // Asks Windows' own PowerShell with a fixed script who may open a file, and changes nothing (#239).
      "packages/core/src/security/windowsAcl.ts",
      // Asks Windows' own PowerShell with a fixed script who has signed a program, and writes nothing (#760).
      "packages/core/src/security/windowsSignature.ts",
      // The one way to start what the user has installed. It only reads what a script of npm starts on Windows (#758).
      "packages/core/src/startProgram.ts", "packages/core/src/timeline/pictureStorage.ts",
      // caffeinate of macOS, which writes nothing (#769).
      "packages/daemon/src/devicesAwake.ts",
      // The program of the Mac app that reads in attached files and single frames of a movie. It writes nothing (#131).
      "packages/daemon/src/helperRun.ts",
      // netstat and arp of macOS, route and arp of Windows, to see which network this is. They write nothing (#774).
      "packages/daemon/src/homeNetwork.ts",
      "packages/daemon/src/nativeCapture.testPrograms.ts",
      // Starts the exact packaged helper that records the screen, over pipes of its own. It writes no file.
      "packages/daemon/src/nativeCaptureOwner.ts",
      "packages/daemon/src/nativeMeeting.testPrograms.ts",
      // Starts the same helper in its other role, which sees who uses the microphone and hears a call app. It writes no file.
      "packages/daemon/src/nativeMeetingOwner.ts",
      // Launches the exact packaged speech helper on an owned sealed local file, no user-wide installation.
      "packages/daemon/src/nativeSpeechOwner.ts",
      // afconvert of macOS, which writes the sound of a spoken note for that helper into the folder incoming of the workspace, from where it goes at once (#771).
      "packages/daemon/src/spokenNotes.ts",
      // Asks a whisper.cpp that somebody has installed for its help, and has it write the words of one sound into the private folder of its copy (#828).
      "packages/daemon/src/whisper.ts",
    ]);
    // The keychain has its own line in the list.
    // clis.ts names the CLIs' own settings files for extensions; quotaStatus.ts reads a JSON bucket byId.codex (not a file); privacySummary.ts and its texts in other languages only have a text key called provider.codex. PROGRAM_NAMES.codex is its name.
    expect(sources.filter((path) => /\.claude\.json|claude_desktop_config|(?<!PROGRAM_NAMES)\.codex\b|\.mcp\.json|\bmcp add\b|LaunchAgents|crontab|keytar|add-generic-password/.test(read(path)))).toEqual([
      // Only reads the history folders of Claude Code and Codex (transcripts and sessions); never ~/.claude.json, config.toml, auth.json or any credential file (#622).
      "packages/core/src/agentHistory/records.ts", "packages/core/src/agentHistory/sources.ts",
      "packages/core/src/extensions/clis.ts", "packages/core/src/extensions/skillFolders.ts", "packages/core/src/models/aiAccounts.testPrograms.ts", "packages/core/src/models/namedChoices.ts", "packages/core/src/models/quotaStatus.ts", "packages/core/src/privacy/privacySummary.ts",
      ...["de", "es", "fr", "pt-BR", "sv", "zh-Hans", "zh-Hant"].map((language) => `packages/core/src/privacy/summaryTexts/${language}.ts`), "packages/core/src/security/keychain.ts",
    ]);
  });

  it("holds for the shell of the app", () => {
    const cargo = read("apps/desktop/src-tauri/Cargo.toml"), native = files(join(root, "apps/desktop/src-tauri/src")), shell = native.map((path) => readFileSync(path, "utf8")).join("\n");
    expect([...cargo.slice(cargo.indexOf("[dependencies]")).matchAll(/^([\w-]+) = /gm)].map((found) => found[1])).toEqual([
      "tauri", "tauri-plugin-notification", "serde", "serde_json", "global-hotkey", "solum-managed-launch",
      // sha2/hmac prove a fresh, in-memory launch secret.
      "sha2", "hmac",
      // The remaining crates buffer/parse messages, drive one direct HTTP/1 loopback stream, bound its lifetime, or parse a URL.
      // No disk cache, credential store, persistent service, external connection or new removal location is used by these calls.
      "bytes", "base64", "http-body-util", "hyper", "hyper-util", "tokio", "futures-util", "url",
      // Not on Windows. libc reads the effective account name (getpwuid_r/geteuid), and on a Mac which program has started this one (getppid/proc_pidpath).
      "libc",
      // On Linux the window's own toolkit draws the question before a link opens or a file is saved, and asks the desktop to open the link. It was already in the lock file through tauri, and is in-process UI only.
      "gtk",
      // The window of Linux itself, which was in the lock file through tauri too. Only its requests for the microphone and the like are answered with it, in memory.
      "webkit2gtk",
    ]);
    // Tray icon/image decoding are in-process UI only. The bundled icon bytes are compile-time assets,
    // not writable removal locations. Keep the exact added Tauri features visible in this audit.
    expect(cargo.match(/^tauri = \{ version = "2", features = \[(.*?)\] \}$/m)?.[1])
      .toBe('"tray-icon", "image-png"');
    // A shortcut for the whole system is registered for as long as the app runs, and only this file does it. No system keeps one after that.
    expect(native.filter((path) => /global_hotkey/.test(readFileSync(path, "utf8"))).map((path) => basename(path))).toEqual(["native_shortcuts.rs"]);
    // Audit every filesystem reference, not just which source file contains it. Production checks metadata/mode for the
    // bundled runtime and existing workspace. The only writes below are to the test-owned scratch fixture and its cleanup.
    const fsReferences = /\bfs::(?:[A-Za-z_]\w*|\{[^}]+\})|\bfs,|File::create/g;
    expect(native.flatMap((path) => {
      const references = [...readFileSync(path, "utf8").matchAll(fsReferences)].map(([name]) => name);
      return references.length ? [[basename(path), references]] : [];
    })).toEqual([["app_update.rs", [
      // An update of the app on a Mac: `.Solum-new` and `.Solum-before` beside the app, which findPlaces lists, and `updates/install.json` in the workspace. It reads the head of the database, and the list of the new app.
      "fs,", "fs::{DirBuilderExt, OpenOptionsExt}", "fs::read_to_string", "fs::symlink_metadata", "fs::DirBuilder", "fs::read_dir", "fs::OpenOptions", "fs::symlink_metadata", "fs::remove_dir_all", "fs::remove_file", "fs::rename", "fs::OpenOptions", "fs::OpenOptions", "fs::rename", "fs::remove_file", "fs::File",
      // Test fixtures, an app and a workspace of their own in the temporary folder.
      "fs::remove_dir_all", "fs::remove_dir_all", "fs::create_dir_all", "fs::create_dir_all", "fs::write", "fs::read_dir", "fs::write", "fs::create_dir_all", "fs::write", "fs::write", "fs::write", "fs::write", "fs::symlink", "fs::symlink", "fs::rename", "fs::remove_dir_all", "fs::create_dir_all",
      // What another program could do to the new app while it waits.
      "fs::read_to_string", "fs::write", "fs::write", "fs::rename", "fs::symlink", "fs::remove_dir_all", "fs::read",
      "fs::write", "fs::remove_dir_all", "fs::write",
    ]], ["apple_calendar.rs", [
      // Only a test: a made-up bundle in the temp folder, for who gets an answer. Production resolves two paths and asks whether one is a file.
      "fs::remove_dir_all", "fs::create_dir_all", "fs::write", "fs::remove_dir_all",
    ]], ["autostart.rs", [
      // Launch at login on Linux: one file in the `autostart` folder of the user's settings, only while its switch is on, and gone with it. Test fixtures after that.
      "fs,", "fs::OpenOptionsExt", "fs::File", "fs::remove_file", "fs::create_dir_all", "fs::OpenOptions", "fs::rename", "fs::remove_file",
      "fs::remove_dir_all", "fs::remove_dir_all", "fs::create_dir", "fs::read_dir", "fs::read_to_string", "fs::read_to_string", "fs::write", "fs::write", "fs::write", "fs::write",
    ]], ["desktop_actions.rs", [
      // Only a test: what desktop_download.c saves in a linked Downloads folder.
      "fs,", "fs::{symlink,PermissionsExt}", "fs::remove_dir_all", "fs::create_dir_all", "fs::set_permissions", "fs::Permissions", "fs::read", "fs::read_dir", "fs::set_permissions", "fs::Permissions", "fs::remove_dir_all",
    ]], ["linux_instance.rs", [
      // One Solum at a time on Linux: a lock and a socket it owns, in $XDG_RUNTIME_DIR or a folder of this user alone in the temp folder (0600, O_NOFOLLOW, checked by metadata). The rest are writes to test fixtures.
      "fs::{self, DirBuilder, File, OpenOptions}", "fs::{DirBuilderExt, MetadataExt, OpenOptionsExt}", "fs::remove_file", "fs::remove_file", "fs::symlink_metadata", "fs::remove_dir_all", "fs::symlink_metadata", "fs::set_permissions", "fs::Permissions", "fs::PermissionsExt",
    ]], ["managed_daemon.rs", [
      "fs::PermissionsExt", "fs,", "fs::symlink_metadata", "fs::metadata",
      // Metadata of the fixed packaged helpers for speech and for the screen + no-follow bounded Mach-O header read.
      "fs::{MetadataExt, OpenOptionsExt}", "fs::OpenOptions", "fs::symlink_metadata", "fs::symlink_metadata",
      // Read-only: what solumd has noted about the error that ended it, from one fixed file of the workspace. Windows has a trait of the same name for it.
      "fs::OpenOptionsExt", "fs::OpenOptionsExt", "fs::symlink_metadata", "fs::OpenOptions",
      "fs::{symlink, PermissionsExt}", "fs::create_dir", "fs::remove_dir_all", "fs::create_dir_all", "fs::create_dir_all",
      "fs::create_dir", "fs::write", "fs::write", "fs::set_permissions", "fs::Permissions",
      // Only disposable fixture files: never start the synthetic executables for speech and for the screen.
      "fs::create_dir_all", "fs::write", "fs::create_dir_all", "fs::write", "fs::set_permissions", "fs::Permissions", "fs::set_permissions", "fs::Permissions", "fs::set_permissions", "fs::Permissions", "fs::set_permissions",
      "fs::Permissions", "fs::write", "fs::remove_file", "fs::remove_file",
    ]], ["quick_ask_apps.rs", [
      // Read-only bundle metadata for explicit app selection; writes only in test fixtures.
      "fs,","fs::MetadataExt","fs::symlink_metadata","fs::symlink_metadata","fs::symlink_metadata","fs::read_dir","fs::symlink_metadata","fs::symlink","fs::create_dir","fs::create_dir_all","fs::write","fs::write","fs::remove_dir_all",
    ]]]);
    // The native shell only plugs in notifications, and on Linux its own answer to the window's request for the microphone.
    expect([...shell.matchAll(/\.plugin\((\w+)/g)].map((found) => found[1])).toEqual(["tauri_plugin_notification", "linux_media"]);
    // No process is started, ended or waited for with libc: solumd starts the helper that records the screen, as it starts the one for speech.
    const ownedProcess = /\blibc::(?:posix_spawn\w*|kill|waitpid)\b/;
    expect(native.filter((path) => ownedProcess.test(readFileSync(path, "utf8"))).map((path) => basename(path))).toEqual([]);
    // Timeline compares the current PID to an already-running application's PID only, for safe focus restoration.
    // Permit exactly both read-only std::process::id() expressions in that file, not any other process API or Command::new.
    const selfPid = /\bstd::process::id\(\)/g;
    const timeline = native.find((path) => basename(path) === "native_timeline.rs")!;
    expect([...readFileSync(timeline, "utf8").matchAll(selfPid)].map(([name]) => name)).toEqual(["std::process::id()", "std::process::id()"]);
    // Quick write tells Solum's own windows from the app in front by the same read-only number, and starts nothing.
    const writes = native.find((path) => basename(path) === "quick_write.rs")!;
    expect([...readFileSync(writes, "utf8").matchAll(selfPid)].map(([name]) => name)).toEqual(["std::process::id()"]);
    // On Linux the lock and socket of one Solum at a time; the number is only in its test fixture.
    const oneAtATime = native.find((path) => basename(path) === "linux_instance.rs")!;
    expect([...readFileSync(oneAtATime, "utf8").matchAll(selfPid)].map(([name]) => name)).toEqual(["std::process::id()"]);
    // These name a file or a test folder by their own number. They start nothing.
    const named = new Set(["autostart.rs", "desktop_actions.rs"]);
    // Quick Ask uses only a fixed Info.plist reader and an explicitly selected, revalidated app launch.
    const quick = native.find((path) => basename(path) === "quick_ask_apps.rs")!;
    const quickSource = readFileSync(quick,"utf8");
    expect([...quickSource.matchAll(/Command::new\("([^"]+)"\)/g)].map((match)=>match[1])).toEqual(["/usr/bin/plutil","/usr/bin/open"]);
    expect([...quickSource.matchAll(/\bprocess::\w+|Command::new/g)].map(([name])=>name)).toEqual(["process::Command","Command::new","Command::new","process::Stdio","process::Stdio","process::id"]);
    // An update of the app takes the new one out of its archive with a tool of macOS, and opens the app again. Only a Mac has that part.
    const update = readFileSync(native.find((path) => basename(path) === "app_update.rs")!, "utf8").split("#[cfg(test)]\nmod tests")[0]!;
    expect([...update.matchAll(/Command::new\("([^"]+)"\)/g)].map((match) => match[1])).toEqual(["/usr/bin/ditto", "/usr/bin/open"]);
    expect([...update.matchAll(/Command::new/g)]).toHaveLength(2);
    // The language of the Mac: one fixed program that only reads a setting.
    const language = native.find((path) => basename(path) === "mac_language.rs")!;
    const languageSource = readFileSync(language, "utf8");
    expect([...languageSource.matchAll(/\bprocess::\w+|Command::new\([^)]*\)/g)].map(([name]) => name)).toEqual(["process::Command", 'Command::new("/usr/bin/defaults")']);
    expect(languageSource).toContain('.args(["read", "-g", "AppleLanguages"])');
    expect(native.filter((path) => {
      if(path===quick||path===language)return false;
      const source = readFileSync(path, "utf8");
      return /\bprocess::|Command::new/.test(path === timeline || path === writes || named.has(basename(path)) ? source.replace(selfPid, "") : source);
    }).map((path) => basename(path))).toEqual([
      // Linux: the number of the process in the test fixture of the one-at-a-time lock, and a stand-in command in the test of what the session passes on. Neither starts a program. The same for Windows' session.
      "app_update.rs",
      // For Calendar and Reminders of a Mac: solumd is told in its environment which program it can ask. A stand-in command in the test, and the number of the process in its folder.
      "apple_calendar.rs", "linux_instance.rs", "linux_session.rs", "managed_daemon.rs", "windows_session.rs",
    ]);
  });
});
