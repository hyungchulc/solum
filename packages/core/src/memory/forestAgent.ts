import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { Conversations } from "../db/conversations.js";
import { isIncognito } from "../incognito/session.js";
import { PermissionStore } from "../security/permissions.js";
import { told } from "../texts.js";
import { ForestError, runForest, superseded, type ForestRunner } from "./agentForest.js";

/** Where Solum is an agent of a forest. A restore takes it out, so that chats go nowhere without a new yes. */
export const FOREST_AGENT_KEY = "memory.forestAgent";

export const FOREST_CHOICES = { conversations: ["all", "asked", "none"], keeper: ["other", "nobody"] } as const;

/** The user's answers to `forest setup`. It asks for each of them, and nobody else answers one. */
export interface ForestAnswers {
  root: string;
  name: string;
  /** Whether Solum reads the trees of the other agents, too. */
  main: boolean;
  conversations: (typeof FOREST_CHOICES.conversations)[number];
  /** Whether chats from before today come in. Not asked with `none`. */
  earlier?: boolean;
  /** Who writes the daily record and files it. Solum cannot do that yet. */
  keeper: (typeof FOREST_CHOICES.keeper)[number];
  /** For a new forest. Without one it takes that of this computer. */
  timezone?: string;
}

/** What `forest setup` would write. `digest` stands for exactly this, with these answers. */
export interface ForestPreview {
  isNew: boolean;
  agent: { id: string; name: string };
  /** In the words of the forest. */
  changes: string[];
  digest: string;
}

export interface ForestAgentInfo {
  dir: string;
  /** Where that was when the user said yes, without links. */
  real: string;
  /** Of what the forest wrote down about the answers of the user. Another forest at this place does not have it. */
  record: string;
  /** For the messages that went there. It stays while Solum is the same agent of the same forest. */
  key: string;
  id: string;
  name: string;
  main: boolean;
  conversations: ForestAnswers["conversations"];
  keeper: ForestAnswers["keeper"];
  /** The number of the last message before `key` began. */
  began: number;
  /** Messages up to this one stay out, but for the ones that were allowed to come in before and still wait. The clock of a computer can go back, a number does not. */
  after: number;
}

export interface ForestCheck {
  name: string;
  state: "ok" | "todo" | "problem" | "skipped";
  /** In the words of the forest. */
  evidence: string;
}

type SetupAnswer = { next: "ask_owner"; questions: { key: string; question: string }[] } | { next: "done"; agent: ForestPreview["agent"]; new: boolean; changed: string[] };
type IntakeAnswer = { files: { read_to_end: boolean }[] };

/** Turns in one file for the forest. */
const BATCH = 200;

const versionOf = () => new Promise<string | null>((done) => {
  execFile("forest", ["--version"], { timeout: 10_000, windowsHide: true }, (error, stdout) => done(error ? null : /\d+\.\d+\S*/.exec(stdout)?.[0] ?? null));
});

/** Of a message that may come in and waits, while the ones from its time do not. */
const due = (key: string) => "+" + key;
const FOLDER = "forest", HAND_OVER = /^handover-[^/]+\.jsonl$/;

/** Makes Solum an agent of a forest and brings its chats there, all of it through the `forest` command. */
export class ForestAgent {
  /** One file at a time, because the forest knows it by its name. */
  private bringing: Promise<number> | undefined;
  /** Why the last time failed. It is tried again with the next chat. */
  problem?: Error;
  private wishes = 0;

  constructor(
    private readonly db: OneDb,
    private readonly run: ForestRunner = runForest,
    readonly version: () => Promise<string | null> = versionOf,
  ) {
    // The turns are its table.
    void new Conversations(db);
  }

  info(): ForestAgentInfo | undefined {
    return this.db.getSetting<ForestAgentInfo>(FOREST_AGENT_KEY) ?? undefined;
  }

  /** Only for solumd, when it starts: nobody else works in this workspace then. */
  start(): void {
    this.sweep();
    // Such as after a restore. What was marked was marked for a forest that Solum is no agent of any more.
    if (!this.info()) this.forgetMarks();
  }

  /** For anything that takes time to say where memory is. The answer is false as soon as the user wants something else. */
  begin(): () => boolean {
    const mine = ++this.wishes;
    return () => mine === this.wishes;
  }

  /** The name to read a forest with, when Solum is an agent of it. */
  readerOf(dir: string): string | undefined {
    const info = this.info();
    return info && resolve(info.dir) === resolve(dir) && this.isThere(info) ? info.id : undefined;
  }

  /** The folder can be another one by now, or a link can lead to another one. Then nobody has said yes to it. */
  private isThere({ dir, real, id, record }: ForestAgentInfo): boolean {
    try {
      return realpathSync(dir) === real && recordOf(real, id) === record;
    } catch {
      return false;
    }
  }

  /** Files with raw words that a stop has left behind. Only ones that Solum made, and never through a link. */
  private sweep(): void {
    const folder = join(this.db.workspaceDir, FOLDER);
    if (!isFolder(folder)) return;
    for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isFile() && HAND_OVER.test(entry.name)) rmSync(join(folder, entry.name), { force: true });
  }

  private forgetMarks(): void {
    this.db.sqlite.exec("UPDATE conversations SET forest = 0 WHERE forest = 1; UPDATE conversation_turns SET forest = NULL WHERE forest LIKE '+%'");
  }

  private setup({ root, name, main, conversations, earlier, keeper, timezone }: ForestAnswers, more: string[] = []): Promise<unknown> {
    // With "=", so that no answer can be read as an option.
    return this.run(["setup", "--json", `--root=${root}`, `--as=${name}`, `--main=${main ? "yes" : "no"}`, `--conversations=${conversations}`,
      ...(conversations === "none" ? [] : [`--earlier=${earlier ? "yes" : "no"}`]), `--keeper=${keeper}`, ...(timezone ? [`--timezone=${timezone}`] : []), ...more]);
  }

  /** What would be written. Writes nothing. */
  async preview(given: ForestAnswers): Promise<ForestPreview> {
    const answers = checked(given), answer = (await this.setup(answers, ["--dry-run"])) as SetupAnswer;
    // It has a question that is not answered by these, or one that Solum does not know.
    if (answer.next !== "done") throw told(TypeError, "The forest asks something else first: {question}", { question: answer.questions.map(({ question }) => question).join(" ") });
    const preview = { isNew: answer.new, agent: answer.agent, changes: answer.changed };
    let real: string | undefined;
    try { real = realpathSync(answers.root); } catch { /* A new one. */ }
    return { ...preview, digest: sha256(JSON.stringify([answers, preview, real])) };
  }

  /** Sets it up when it would still write exactly what the user has seen. The folder is not connected by this. */
  async apply(given: ForestAnswers, digest: string, newest = this.begin()): Promise<ForestAgentInfo> {
    const answers = checked(given), preview = await this.preview(answers);
    if (!newest()) throw superseded();
    if (preview.digest !== digest) throw told(Error, "Stale preview: the forest would write something else now. Look at it again.");
    // The setup writes its record anew, so whether it is the forest from before has to be known now.
    const known = this.info(), before = known && this.isThere(known) ? known : undefined;
    const { last } = this.db.sqlite.prepare("SELECT coalesce(max(id), 0) AS last FROM conversation_turns").get() as { last: number }, answer = (await this.setup(answers)) as SetupAnswer;
    if (answer.next !== "done") throw new ForestError("Memory Forest did not set it up.");
    const { id, name } = answer.agent;
    // It becomes a part of file names. The forest itself makes only such ones.
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new ForestError(`Memory Forest gave an agent ID that Solum does not take: ${JSON.stringify(id).slice(0, 80)}`);
    const real = realpathSync(answers.root), record = recordOf(real, id);
    // So that it can be searched at once.
    await this.run(["index", "build", "--json", `--root=${real}`]);
    // Leaving, or another folder, is newer than this. What the forest has written cannot be taken back here.
    if (!newest()) throw superseded();
    return this.db.transaction(() => {
      const same = before?.real === real && before.id === id ? before : undefined;
      // The same agent goes on from where it was, but no message comes in by a new answer that was not allowed to by the one before.
      // So after a time without chats, or with only marked ones, the others of that time stay out.
      const goesOn = same && same.conversations !== "none" && !(same.conversations === "asked" && answers.conversations === "all");
      const key = same?.key ?? randomUUID(), began = same?.began ?? last;
      if (same?.conversations === "asked" && answers.conversations === "all") {
        const mark = this.db.sqlite.prepare("UPDATE conversation_turns SET forest = ? WHERE id = ?");
        for (const turn of this.turns(same, -1)) mark.run(due(key), turn.id);
      }
      if (!same || answers.conversations === "none") this.forgetMarks();
      const info: ForestAgentInfo = {
        dir: answers.root, real, record, key, id, name, main: answers.main, conversations: answers.conversations, keeper: answers.keeper, began,
        after: answers.earlier ? 0 : goesOn ? same.after || began : last,
      };
      this.db.setSetting(FOREST_AGENT_KEY, info);
      return info;
    });
  }

  /** From now on nothing goes there. What the forest has stays. */
  leave(): boolean {
    this.begin();
    const left = this.db.transaction(() => {
      this.forgetMarks();
      return this.db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(FOREST_AGENT_KEY).changes > 0;
    });
    this.sweep();
    delete this.problem;
    return left;
  }

  /** Whether everything works, in the words of the forest. With `phrase`, it makes one that the user writes in a chat as the proof. */
  async doctor(phrase = false): Promise<{ result: string; checks: ForestCheck[]; phrase?: string }> {
    const { real, name } = this.need();
    const { result, checks, phrase: words } = (await this.run(["doctor", "--json", `--root=${real}`, `--as=${name}`, "--doors=commands", ...(phrase ? ["--phrase"] : [])])) as
      { result: string; checks: ForestCheck[]; phrase?: string };
    return { result, checks: checks.map(({ name: check, state, evidence }) => ({ name: check, state, evidence })), ...(words && { phrase: words }) };
  }

  private need(): ForestAgentInfo {
    const info = this.info();
    if (!info) throw told(TypeError, "Solum is not an agent of a forest yet.");
    return this.sure(info);
  }

  private sure(info: ForestAgentInfo): ForestAgentInfo {
    if (!this.isThere(info)) throw told(ForestError, "This is not the forest any more in which you have set Solum up, or it was set up there in another way. Nothing goes there until you do that again: {folder}", { folder: info.dir });
    return info;
  }

  /** Turns that the user wants in the forest and that are not there yet. One that is kept to models on this computer is never one, and one from another app neither: nobody said it to Solum. */
  private turns(info: ForestAgentInfo, limit: number) {
    if (info.conversations === "none") return [];
    return this.db.sqlite.prepare(`SELECT t.id, t.conversation_id AS chat, t.message, t.reply, t.created_at AS at FROM conversation_turns t JOIN conversations c ON c.id = t.conversation_id
      WHERE t.imported = 0 AND t.on_device = 0 AND c.on_device = 0 AND (t.id > ? OR t.forest = ?) AND t.forest IS NOT ? ${info.conversations === "asked" ? "AND c.forest = 1" : ""} ORDER BY t.id LIMIT ?`)
      .all(info.after, due(info.key), info.key, limit) as { id: number; chat: string; message: string; reply: string; at: string }[];
  }

  waiting(): number {
    const info = this.info();
    return info ? this.turns(info, -1).length : 0;
  }

  /** Brings what waits into the lane of Solum. The forest knows each turn by its ID, so nothing is there twice. */
  bring(): Promise<number> {
    return this.bringing ??= this.bringAll().then((brought) => {
      delete this.problem;
      return brought;
    }, (error: Error) => {
      // After the user has left, it is nobody's any more.
      if (this.info()) this.problem = error;
      throw error;
    }).finally(() => { this.bringing = undefined; });
  }

  private async bringAll(): Promise<number> {
    let brought = 0;
    for (;;) {
      // They wait for the end of the session, and go with the next chat after it.
      if (isIncognito(this.db)) return brought;
      // Asked again each time, because the user can leave in between.
      const info = this.info(), turns = info ? this.turns(info, BATCH) : [];
      if (!info || !turns.length) {
        // So that what came in is found.
        if (info && brought) await this.run(["index", "build", "--json", `--root=${this.sure(info).real}`]);
        return brought;
      }
      const { real, id: agent } = this.sure(info), folder = join(this.db.workspaceDir, FOLDER), file = join(folder, `handover-${agent}.jsonl`);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!isFolder(folder)) throw told(ForestError, "This has to be a folder, not a link: {folder}", { folder });
      try {
        // The words as they were said. The forest masks secrets when it takes them, so this must not stay.
        rmSync(file, { force: true });
        writeFileSync(file, turns.flatMap(({ id, chat, message, reply, at }) => {
          // The number alone comes back for another message after a restore. The forest keeps the chat with it.
          const turn = `${id}@${at}`;
          return [{ at, session: chat, role: "owner", text: message, id: `${turn}:u` }, { at, session: chat, role: "agent", text: reply, id: `${turn}:a` }];
        }).map((line) => JSON.stringify(line) + "\n").join(""), { mode: 0o600, flag: "wx" });
        chmodSync(file, 0o600);
        const { files } = (await this.run(["intake", "--from=jsonl", `--as=${agent}`, `--transcript=${file}`, "--once", `--root=${real}`, "--json"])) as IntakeAnswer;
        if (files.length !== 1 || !files[0]!.read_to_end) throw told(ForestError, "The forest has not taken every message yet. Solum tries it again with the next one.");
        const mark = this.db.sqlite.prepare("UPDATE conversation_turns SET forest = ? WHERE id = ?");
        this.db.transaction(() => { for (const { id } of turns) mark.run(info.key, id); });
        new PermissionStore(this.db).noteFeature("used", { id: "forest", name: "Memory Forest" }, "solum");
        brought += turns.length;
      } finally {
        rmSync(file, { force: true });
      }
    }
  }
}

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const isFolder = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
/** `forest setup` keeps the answers there and when they were given. */
const recordOf = (root: string, id: string) => sha256(readFileSync(join(root, ".forest", "setup", `${id}.json`)));

function checked({ root, name, ...rest }: ForestAnswers): ForestAnswers {
  if (!isAbsolute(root.trim())) throw told(TypeError, "Give the whole path of the folder.");
  const title = name.trim();
  if (!title || title.length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
  return { ...rest, root: resolve(root.trim()), name: title };
}
