import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import { LANGUAGES } from "../languages.js";
import { ForestReadGrants } from "../memory/forestGrants.js";
import { SentLog } from "../models/sentLog.js";
import { updateSettings } from "../settings/settings.js";
import { AGENT_FILE_LIMITS } from "./agentFiles.js";
import { AgentInbox, INBOX_KINDS, INBOX_LIMITS, InboxRefusal, publicAddress } from "./agentInbox.js";
import { checkScript, INBOX_SECRET, setupText, TEST_TASK, tunnelCommands } from "./agentInboxSetup.js";
import { checkTunnels, TAILSCALE_APP } from "./tunnels.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb, inbox: AgentInbox, clock: number;
const LEASE = INBOX_LIMITS.leaseMs;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum 작업함 ")); clock = Date.parse("2030-01-02T03:04:05Z");
  db = new OneDb({ workspaceDir: join(dir, "workspace") }); inbox = new AgentInbox(db, () => clock);
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const add = (name = "Pickle") => { const { agent, token } = inbox.add("pickle", name); return { id: agent.id, token }; };
const post = (agent: string, text = "Book a table", key: string = crypto.randomUUID()) => inbox.post(agent, { text, key })!;
/** The code that an agent gets, or "ok". */
const code = (work: () => unknown) => { try { work(); return "ok"; } catch (error) { if (error instanceof InboxRefusal) return error.code; throw error; } };

describe("a token with an end", () => {
  const DAY = 86_400_000;
  it("is good until then and not a moment longer, and one press makes a new one that is good for as long", () => {
    const { agent, token } = inbox.add("other", "Mine", { days: 30 });
    expect(agent).toMatchObject({ token: "active", tokenDays: 30, tokenEndsAt: new Date(clock + 30 * DAY).toISOString() });
    post(agent.id);
    clock += 30 * DAY - 1;
    expect([inbox.whose(token), inbox.standing(token)]).toEqual([agent.id, { id: agent.id, expired: false }]);
    clock++;
    expect([inbox.whose(token), inbox.standing(token), inbox.standing(token + "x")]).toEqual([null, { id: agent.id, expired: true }, null]);
    expect(inbox.agent(agent.id)).toMatchObject({ token: "expired", tokenEndsAt: new Date(clock).toISOString() });
    expect(() => post(agent.id)).toThrow(/no token/);
    const next = inbox.renew(agent.id)!;
    expect(next.agent).toMatchObject({ token: "active", tokenDays: 30, tokenEndsAt: new Date(clock + 30 * DAY).toISOString() });
    expect([inbox.whose(next.token), inbox.standing(token)]).toEqual([agent.id, null]);
    expect(inbox.renew(agent.id, 0)!.agent).not.toHaveProperty("tokenEndsAt");
    expect(inbox.renew(agent.id)!.agent).not.toHaveProperty("tokenDays");
    for (const days of [1, -30, 1e9, 0.5]) expect(() => inbox.renew(agent.id, days)).toThrow(/days must be/);
  });

  it("is nothing that an agent from before has", () => {
    const { id, token } = add();
    db.sqlite.exec("ALTER TABLE inbox_agents DROP COLUMN token_ends_at; ALTER TABLE inbox_agents DROP COLUMN token_days; ALTER TABLE inbox_agents DROP COLUMN icon");
    inbox = new AgentInbox(db, () => clock);
    clock += 3_000 * DAY;
    expect([inbox.whose(token), inbox.agent(id)!.token]).toEqual([id, "active"]);
  });
});

it("takes an icon of its own or a small picture, and never an address", () => {
  const { agent } = inbox.add("other", "Mine", { icon: "rabbit" }), png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(100, 1)]);
  const address = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString("base64")}`;
  expect(agent.icon).toBe("rabbit");
  expect(inbox.setIcon(agent.id, address("image/png", png))!.icon).toBe(address("image/png", png));
  for (const bad of ["https://example.com/a.png", "nobody", "toString", address("image/jpeg", png), address("image/svg+xml", Buffer.from("<svg/>")), address("image/png", Buffer.concat([png, Buffer.alloc(AGENT_FILE_LIMITS.icon)])), "data:image/png,x", `${address("image/png", png)}"`]) {
    expect(() => inbox.setIcon(agent.id, bad), bad.slice(0, 40)).toThrow(/cannot be used as an icon/);
  }
  expect(() => inbox.add("other", "Two", { icon: "https://example.com/a.png" })).toThrow(/icon/);
  expect(inbox.setIcon(agent.id, "")).not.toHaveProperty("icon");
});

describe("files with an answer", () => {
  const PDF = Buffer.from("%PDF-1.7 made up"), given = (name: string, bytes: Buffer | string) => ({ name, contentBase64: Buffer.from(bytes as string).toString("base64") });
  const begin = () => { const { id } = add(), task = post(id), { claim } = inbox.claim(id)!; return { id, task, claim }; };
  const kept = () => db.sqlite.prepare("SELECT COUNT(*) AS n FROM inbox_files").get()!.n;

  it("are kept apart from everything until the user saves one, and then are a record once", async () => {
    const { id, task, claim } = begin(), answer = { claim, text: "Here", status: "done" as const, files: [given("표.csv", "a,b\n1,2\n"), given("report.pdf", PDF)] };
    inbox.reply(id, answer);
    expect(inbox.reply(id, answer).replayed).toBe(true);
    for (const files of [undefined, [answer.files[0]!], [...answer.files].reverse()]) expect(code(() => inbox.reply(id, { ...answer, files }))).toBe("conflict");
    const [csv, pdf] = inbox.task(task.id)!.answer!.files!;
    expect([csv, pdf]).toEqual([{ id: expect.any(String), name: "표.csv", type: "text/plain", size: 8 }, { id: expect.any(String), name: "report.pdf", type: "application/pdf", size: 16 }]);
    expect([db.listRecords(), db.listAttachments(), readdirSync(db.workspaceDir).includes("uploads")]).toEqual([[], [], false]);
    const { record } = inbox.saveFile(pdf!.id)!;
    expect(inbox.saveFile(pdf!.id)).toEqual({ record });
    expect(db.getRecord(record)).toMatchObject({ type: "artifact", title: "report.pdf", provenance: "agent_service", properties: { agent: "Pickle" }, attachments: [{ name: "report.pdf", mimeType: "application/pdf" }] });
    expect(readFileSync(join(db.workspaceDir, db.getRecord(record)!.attachments[0]!.relativePath))).toEqual(PDF);
    expect(inbox.task(task.id)!.answer!.files!.map(({ savedAs }) => savedAs)).toEqual([undefined, record]);
    // The agent hears nothing of that.
    expect(inbox.result(id, task.id).answer!.files).toEqual([{ name: "표.csv", size: 8 }, { name: "report.pdf", size: 16 }]);
    db.deleteRecord(record);
    expect(inbox.task(task.id)!.answer!.files![1]).not.toHaveProperty("savedAs");
    expect([inbox.saveFile("gone"), inbox.saveFile(pdf!.id)!.record === record]).toEqual([null, false]);
    inbox.forget(task.id);
    expect(kept()).toBe(0);
  });

  it("go with the agent", () => {
    const { id, claim } = begin();
    inbox.reply(id, { claim, text: "Here", status: "done", files: [given("a.txt", "x")] });
    inbox.remove(id);
    expect(kept()).toBe(0);
  });

  it("notes a saved file whose name looks like one that is here already, and still saves it (#903)", () => {
    const { id } = add(), first = post(id), { claim: one } = inbox.claim(id)!;
    inbox.reply(id, { claim: one, text: "Here", status: "done", files: [given("report.pdf", PDF)] });
    const firstSaved = inbox.saveFile(inbox.task(first.id)!.answer!.files![0]!.id)!;
    expect(firstSaved).toEqual({ record: expect.any(String) });
    const second = post(id, "And this one"), { claim: two } = inbox.claim(id)!;
    inbox.reply(id, { claim: two, text: "Here", status: "done", files: [given("report.pdf", PDF)] });
    const saved = inbox.saveFile(inbox.task(second.id)!.answer!.files![0]!.id)!;
    expect(saved.similar?.candidates).toContainEqual({ recordId: firstSaved.record, title: "report.pdf", reasons: expect.arrayContaining(["same-title"]) });
    // Nothing is blocked or dropped: the second file is a record of its own.
    expect(saved.record).not.toBe(firstSaved.record);
    expect(db.listRecords()).toHaveLength(2);
    // Saving the same file again finds the record that is there, and says nothing more.
    expect(inbox.saveFile(inbox.task(second.id)!.answer!.files![0]!.id)).toEqual({ record: saved.record });
  });

  it.each([
    ["a script", "run.command", "#!/bin/sh\nrm -rf /", "run.command.txt"], ["a web page", "invoice.html", "<script>x</script>", "invoice.html.txt"], ["a picture with a program", "a.svg", "<svg onload='x'/>", "a.svg.txt"], ["Markdown", "Notes.MD", "# A", "Notes.MD"],
    ["a name that is read backwards", "gpj.\u202eexe.pdf", PDF, "gpj.exe.pdf"], ["another ending than it is", "photo.png", PDF, "photo.png.pdf"], ["a way out of the folder", "../../.ssh/authorized_keys", "ssh-rsa", "authorized_keys.txt"], ["a way of Windows", "C:\\x\\con.txt", "x", "_con.txt"],
    ["nothing", " ", "x", "file.txt"], ["only a dot", "..", "x", "Untitled.txt"], ["a document", "Plan.docx", "PK\x03\x04rest", "Plan.docx"], ["one with macros", "Plan.docm", "PK\x03\x04rest", "Plan.docm.zip"],
  ])("get a name that says what they are: %s", (_, name, bytes, becomes) => {
    const { id, task, claim } = begin();
    inbox.reply(id, { claim, text: "Here", status: "done", files: [given(name, bytes)] });
    expect(inbox.task(task.id)!.answer!.files!.map(({ name }) => name)).toEqual([becomes]);
  });

  it("have limits, and one that is refused leaves the task as it was", () => {
    const { id, task, claim } = begin(), { each, files: most } = AGENT_FILE_LIMITS, big = Buffer.alloc(each, "a");
    const reply = (files: { name: string; contentBase64: string }[]) => code(() => inbox.reply(id, { claim, text: "Here", status: "done", files }));
    expect(reply(Array(most + 1).fill(given("a.txt", "x")))).toBe("too_long");
    expect([reply([given("a.txt", Buffer.concat([big, big.subarray(0, 1)]))]), reply(["a", "b", "c"].map((name) => given(name, big))), reply([given("x".repeat(301), "x")])]).toEqual(["too_long", "too_long", "too_long"]);
    for (const bytes of [Buffer.from("MZ\x90\x00\x03", "latin1"), Buffer.from("\x7fELF\x02\x01\x01\x00", "latin1"), Buffer.from("\xca\xfe\xba\xbe", "latin1"), Buffer.from("a\0b"), Buffer.alloc(0)]) expect(reply([given("a.txt", bytes)])).toBe("invalid");
    for (const contentBase64 of ["%%%", "eA", "eB==", "e A=", "data:text/plain;base64,eA=="]) expect(reply([{ name: "a.txt", contentBase64 }])).toBe("invalid");
    expect([inbox.task(task.id)!.state, kept()]).toEqual(["claimed", 0]);
    expect(reply([given("a.txt", "x"), given("A.txt", "y")])).toBe("ok");
    expect(inbox.task(task.id)!.answer!.files!.map(({ name }) => name)).toEqual(["a.txt", "A (2).txt"]);
  });

  it("are kept with an answer that came too late, because the work is done", () => {
    const { id, task, claim } = begin();
    inbox.cancel(task.id);
    expect(code(() => inbox.reply(id, { claim, text: "Here", status: "done", files: [given("a.txt", "x")] }))).toBe("claim_over");
    expect(inbox.task(task.id)!.late).toMatchObject([{ text: "Here", files: [{ name: "a.txt" }] }]);
  });
});

describe("a task", () => {
  it("goes from the user to the agent and its answer comes back", () => {
    const { id, token } = add();
    expect(inbox.whose(token)).toBe(id);
    expect([inbox.count(id), inbox.claim(id)]).toEqual([0, null]);
    const first = post(id, "  첫 번째 작업 🍜\r\n둘째 줄 "), second = post(id, "Second");
    expect([inbox.count(id), first.text, first.state]).toEqual([2, "첫 번째 작업 🍜\r\n둘째 줄", "waiting"]);
    const given = inbox.claim(id)!;
    expect(given).toMatchObject({ id: first.id, text: "첫 번째 작업 🍜\r\n둘째 줄", attempt: 1, leaseUntil: "2030-01-02T03:14:05.000Z" });
    clock += LEASE - 1;
    expect(inbox.progress(id, { claim: given.claim, text: "Calling" })).toEqual({ leaseUntil: new Date(clock + LEASE).toISOString(), replayed: false });
    clock += LEASE - 1;
    expect(inbox.task(first.id)).toMatchObject({ state: "claimed", notes: [{ text: "Calling" }] });
    expect(inbox.reply(id, { claim: given.claim, text: "Booked", status: "done" })).toEqual({ task: first.id, state: "done", replayed: false });
    expect(inbox.task(first.id)).toMatchObject({ state: "done", claims: 1, answer: { text: "Booked", status: "done" }, late: [] });
    expect(inbox.result(id, first.id)).toMatchObject({ state: "done", attempts: 1, answer: { text: "Booked" } });
    expect(JSON.stringify(inbox.result(id, second.id))).not.toContain("Second");
    expect(inbox.agents()).toMatchObject([{ id, waiting: 1, claimed: 0, token: "active" }]);
    const other = inbox.claim(id)!;
    inbox.reply(id, { claim: other.claim, text: "No table left", status: "failed" });
    expect(inbox.task(second.id)).toMatchObject({ state: "failed", reason: "agent", answer: { status: "failed" } });
    // Nothing of it became a record or a memory by itself.
    expect(db.listRecords().filter(({ body, title }) => /Booked|Calling/.test(title + body))).toEqual([]);
  });

  it("changes nothing when the same request comes again, and refuses another one with its key", () => {
    const { id } = add(), task = post(id, "Once", "k1");
    expect(inbox.post(id, { text: "Once", key: "k1" })!.id).toBe(task.id);
    expect(() => inbox.post(id, { text: "Twice", key: "k1" })).toThrow(/another task/);
    post(id, "Next");
    const given = inbox.claim(id, { key: "c1" })!;
    clock += 60_000;
    // The answer to the claim was lost. The same task again, not the next one, and no more time.
    expect(inbox.claim(id, { key: "c1" })).toEqual(given);
    expect(inbox.count(id)).toBe(1);
    const { leaseUntil } = inbox.progress(id, { claim: given.claim, text: "Half", key: "p1" });
    clock += 60_000;
    expect(inbox.progress(id, { claim: given.claim, text: "Half", key: "p1" })).toEqual({ leaseUntil, replayed: true });
    expect(inbox.task(task.id)!.notes).toHaveLength(1);
    expect(code(() => inbox.progress(id, { claim: given.claim, text: "Paid already", key: "p1" }))).toBe("conflict");
    const answer = { claim: given.claim, text: "Done", status: "done" as const };
    expect(inbox.reply(id, answer).replayed).toBe(false);
    const { finishedAt } = inbox.task(task.id)!;
    clock += 60_000;
    expect(inbox.reply(id, answer)).toEqual({ task: task.id, state: "done", replayed: true });
    for (const other of [{ text: "Something else" }, { status: "failed" as const }]) expect(code(() => inbox.reply(id, { ...answer, ...other }))).toBe("conflict");
    expect(inbox.task(task.id)).toMatchObject({ finishedAt, answer: { text: "Done" } });
    expect(code(() => inbox.progress(id, { claim: given.claim, text: "Half", key: "p1" }))).toBe("claim_over");
    expect(code(() => inbox.claim(id, { key: "c1" }))).toBe("claim_over");
    expect(code(() => inbox.claim(id, { key: " " }))).toBe("invalid");
  });

  it("leaves the key of a claim free while nothing waits, so that a repeated question is no lost task", () => {
    const { id } = add();
    expect([inbox.claim(id, { key: "poll" }), inbox.claim(id, { key: "poll" })]).toEqual([null, null]);
    expect(new SentLog(db).list({}).entries).toEqual([]);
    const first = post(id, "First"), given = inbox.claim(id, { key: "poll" })!;
    post(id, "Second");
    expect([given.id, inbox.claim(id, { key: "poll" })]).toEqual([first.id, given]);
    inbox.reply(id, { claim: given.claim, text: "Done", status: "done" });
    expect(code(() => inbox.claim(id, { key: "poll" }))).toBe("claim_over");
    expect(inbox.claim(id, { key: "next" })).toMatchObject({ text: "Second", attempt: 1 });
  });

  it("gives a task to nobody else when its agent says nothing for a while, and takes what a slow one says later", () => {
    const { id } = add(), task = post(id), { claim } = inbox.claim(id, { key: "a" })!;
    clock += LEASE - 1; expect(inbox.task(task.id)!.state).toBe("claimed");
    clock += 1; const since = new Date(clock).toISOString();
    expect(inbox.task(task.id)).toMatchObject({ state: "silent", silentSince: since, claims: 1 }); expect(inbox.task(task.id)).not.toHaveProperty("leaseUntil");
    // The next run comes every few minutes, for hours.
    for (let run = 0; run < 100; run++) { expect([inbox.count(id), inbox.claim(id, { key: `run ${run}` })]).toEqual([0, null]); clock += 5 * 60_000; }
    expect(code(() => inbox.claim(id, { key: "a" }))).toBe("claim_over");
    expect(inbox.result(id, task.id)).toMatchObject({ state: "silent", attempts: 1 });
    // It was slow. It has the task again, and nothing was cut off.
    expect(inbox.progress(id, { claim, text: "Still on hold" }).leaseUntil).toBe(new Date(clock + LEASE).toISOString());
    expect(inbox.task(task.id)).toMatchObject({ state: "claimed", claims: 1, notes: [{ text: "Still on hold" }] }); expect(inbox.task(task.id)).not.toHaveProperty("silentSince");
    clock += LEASE * 3;
    expect(inbox.reply(id, { claim, text: "Booked", status: "done" }).state).toBe("done");
    expect(inbox.task(task.id)).toMatchObject({ claims: 1, answer: { text: "Booked" }, late: [] });
    // Other tasks do not wait for a silent one, and it counts as open.
    const quiet = post(id, "Quiet"), next = post(id, "Next"); inbox.claim(id); clock += LEASE;
    expect(inbox.claim(id)!.id).toBe(next.id); expect(inbox.forget(quiet.id)).toBe(false);
    expect(inbox.cancel(quiet.id)).toMatchObject({ state: "cancelled", reason: "user" });
  });

  it("gives a silent task out again only when the user says so, and never while the agent is heard of", () => {
    const { id } = add(), task = post(id), a = inbox.claim(id)!;
    expect(inbox.again(task.id)).toBeNull();
    clock += LEASE; expect(inbox.again(task.id)).toMatchObject({ state: "waiting", claims: 1 }); expect([inbox.again(task.id), inbox.count(id)]).toEqual([null, 1]);
    // The first run is still there, and nobody has the task yet.
    inbox.progress(id, { claim: a.claim, text: "Here" }); expect([inbox.count(id), inbox.claim(id), inbox.task(task.id)!.state]).toEqual([0, null, "claimed"]);
    clock += LEASE; inbox.again(task.id); const b = inbox.claim(id)!; expect(b).toMatchObject({ id: task.id, attempt: 2 });
    expect(code(() => inbox.progress(id, { claim: a.claim, text: "Me too" }))).toBe("claim_over");
    expect(inbox.reply(id, { claim: b.claim, text: "Booked", status: "done" }).state).toBe("done"); expect(inbox.again(task.id)).toBeNull();
  });

  it("ends a task that nobody takes for 7 days, or that nobody says a word about for 7 days", () => {
    const { id } = add(), old = post(id, "Tonight");
    clock += INBOX_LIMITS.waitMs;
    expect([inbox.count(id), inbox.task(old.id)!.reason]).toEqual([0, "not_picked_up"]);
    const quiet = post(id, "Quiet"); clock += INBOX_LIMITS.waitMs - 1; const { claim } = inbox.claim(id)!;
    clock += LEASE + INBOX_LIMITS.waitMs - 1; expect(inbox.task(quiet.id)!.state).toBe("silent");
    clock += 1; expect(inbox.task(quiet.id)).toMatchObject({ state: "failed", reason: "leases", claims: 1 });
    expect(inbox.again(quiet.id)).toBeNull();
    expect(inbox.reply(id, { claim, text: "At last", status: "done" }).state).toBe("done"); expect(inbox.task(quiet.id)).not.toHaveProperty("reason");
    // Given out again, it has its 7 days from then on.
    const again = post(id, "Again"); clock += INBOX_LIMITS.waitMs - 1; inbox.claim(id); clock += LEASE; inbox.again(again.id);
    clock += INBOX_LIMITS.waitMs - 1; expect(inbox.count(id)).toBe(1); clock += 1; expect(inbox.task(again.id)).toMatchObject({ state: "failed", reason: "not_picked_up", claims: 1 });
  });

  it("does not stay with an agent for a day when the clock was put back by a day", () => {
    const { id } = add(), task = post(id);
    clock += 24 * 60 * 60_000; const { claim } = inbox.claim(id)!; clock -= 24 * 60 * 60_000;
    expect(inbox.task(task.id)!.leaseUntil).toBe(new Date(clock + LEASE).toISOString());
    clock += LEASE - 1; expect(inbox.task(task.id)!.state).toBe("claimed");
    clock += 1; expect(inbox.task(task.id)!.state).toBe("silent");
    expect(inbox.reply(id, { claim, text: "Done", status: "done" }).state).toBe("done");
  });

  it("takes a late answer while nobody else has the task, and keeps any other one for the user without counting it", () => {
    const { id } = add(), late = (claim: string, text = "Paid", status: "done" | "failed" = "done") => inbox.reply(id, { claim, text, status });
    // The user has given the task out again, and it waits.
    const one = post(id, "One"), a = inbox.claim(id)!;
    clock += LEASE; inbox.again(one.id);
    expect(late(a.claim)).toMatchObject({ state: "done", replayed: false });
    expect([inbox.count(id), inbox.task(one.id)!.answer!.text]).toEqual([0, "Paid"]);
    // Another claim has it.
    const two = post(id, "Two"), b = inbox.claim(id)!;
    clock += LEASE; inbox.again(two.id);
    const c = inbox.claim(id)!;
    expect(code(() => late(b.claim, "Paid once"))).toBe("claim_over");
    expect(code(() => late(b.claim, "Paid once"))).toBe("claim_over");
    expect(inbox.task(two.id)).toMatchObject({ state: "claimed", late: [{ text: "Paid once" }] });
    expect(late(c.claim, "Paid twice").state).toBe("done");
    expect(inbox.task(two.id)).toMatchObject({ answer: { text: "Paid twice" }, late: [{ text: "Paid once" }] });
    // The user has cancelled it.
    const three = post(id, "Three"), d = inbox.claim(id)!;
    expect(inbox.cancel(three.id)).toMatchObject({ state: "cancelled", reason: "user", claims: 1 });
    expect(inbox.cancel(three.id)).toBeNull();
    expect(code(() => inbox.progress(id, { claim: d.claim, text: "On it" }))).toBe("claim_over");
    expect(code(() => late(d.claim, "Sent all the same"))).toBe("claim_over");
    expect(inbox.task(three.id)).toMatchObject({ state: "cancelled", late: [{ text: "Sent all the same" }] });
    expect(inbox.task(three.id)).not.toHaveProperty("answer");
  });

  it("has limits on size, number and repeats", () => {
    const { id } = add();
    expect(() => post(id, "x".repeat(INBOX_LIMITS.task + 1))).toThrow(/at most 8000/);
    expect(() => post(id, " \0 ")).toThrow(/Write the task/);
    for (let n = 0; n < INBOX_LIMITS.openTasks; n++) post(id, "x".repeat(INBOX_LIMITS.task));
    expect(() => post(id)).toThrow(/are open for this agent/);
    const { claim, id: task } = inbox.claim(id, { key: "k" })!;
    for (let n = 0; n < INBOX_LIMITS.repeats; n++) inbox.claim(id, { key: "k" });
    expect(code(() => inbox.claim(id, { key: "k" }))).toBe("too_many");
    expect(code(() => inbox.progress(id, { claim, text: "n".repeat(INBOX_LIMITS.note + 1) }))).toBe("too_long");
    expect(code(() => inbox.progress(id, { claim, text: "  " }))).toBe("invalid");
    for (let n = 0; n < INBOX_LIMITS.notes; n++) inbox.progress(id, { claim, text: "n" });
    expect(code(() => inbox.progress(id, { claim, text: "n" }))).toBe("too_many");
    expect(code(() => inbox.reply(id, { claim, text: "a".repeat(INBOX_LIMITS.answer + 1), status: "done" }))).toBe("too_long");
    expect(inbox.reply(id, { claim, text: "a".repeat(INBOX_LIMITS.answer), status: "done" }).state).toBe("done");
    expect(inbox.task(task)).toMatchObject({ noteCount: INBOX_LIMITS.notes, notes: { length: 10 } });
    expect(inbox.tasks(id, { limit: 10 })).toMatchObject({ tasks: { length: 10 }, next: 11 });
    expect(inbox.tasks(id, { before: 11 }).tasks.map(({ number }) => number)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect([inbox.forget(inbox.tasks(id).tasks[0]!.id), inbox.forget(task), inbox.task(task)]).toEqual([false, true, null]);
    // Half of a character becomes the same in the answer and in what is kept, so that the same answer again is known.
    const next = inbox.claim(id)!, half = { claim: next.claim, text: "broken \ud83c here", status: "done" as const };
    expect([inbox.reply(id, half).replayed, inbox.reply(id, half).replayed]).toEqual([false, true]);
  });
});

describe("a token", () => {
  it("is shown once and kept only as a hash, also in backups and in the audit log", async () => {
    const { agent, token } = inbox.add("muse", "Muse");
    expect(token).toMatch(/^solum_inbox_[\w-]{43}$/);
    expect(JSON.stringify([agent, inbox.agents(), inbox.tasks(agent.id)])).not.toContain(token);
    const { name } = await createBackup(db, join(dir, "backups"));
    db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const files = (from: string): string[] => readdirSync(from, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(from, entry.name)) : [join(from, entry.name)]);
    for (const file of [...files(join(dir, "workspace")), ...files(join(dir, "backups", name))]) expect(readFileSync(file).includes(token.slice(12)), file).toBe(false);
  });

  it("is one agent's, and ends with a new one, when it is revoked and when the agent is removed", () => {
    const a = add("A"), b = add("B"), task = post(a.id, "For A");
    expect(inbox.whose(b.token)).toBe(b.id);
    expect([inbox.whose(a.token.slice(0, -1)), inbox.whose(""), inbox.whose(a.token + "x")]).toEqual([null, null, null]);
    const { claim } = inbox.claim(a.id)!;
    // Nobody finds the tasks of another agent, not even whether there are any.
    expect([inbox.count(b.id), inbox.claim(b.id), code(() => inbox.result(b.id, task.id)), code(() => inbox.progress(b.id, { claim, text: "x" })), code(() => inbox.reply(b.id, { claim, text: "x", status: "done" }))])
      .toEqual([0, null, "not_found", "not_found", "not_found"]);
    inbox.seen(a.id,"mcp");
    expect(inbox.agent(a.id)).toMatchObject({lastSeenAt:new Date(clock).toISOString(),lastRoute:"mcp"});
    const renewed = inbox.renew(a.id)!;
    expect(renewed.agent.lastSeenAt).toBeUndefined();expect(renewed.agent.lastRoute).toBeUndefined();
    expect([inbox.whose(a.token), inbox.whose(renewed.token), inbox.task(task.id)!.state]).toEqual([null, a.id, "claimed"]);
    const waiting = post(a.id, "Later");
    expect(inbox.revoke(a.id)).toMatchObject({ token: "revoked", waiting: 0, claimed: 0 });
    expect(inbox.whose(renewed.token)).toBeNull();
    for (const id of [task.id, waiting.id]) expect(inbox.task(id)).toMatchObject({ state: "cancelled", reason: "revoked" });
    expect(() => post(a.id)).toThrow(/no token/);
    // What was cancelled does not come back.
    inbox.renew(a.id);
    expect(inbox.count(a.id)).toBe(0);
    expect([inbox.remove(a.id), inbox.remove(a.id), inbox.renew(a.id), inbox.revoke(a.id), inbox.task(task.id), inbox.post(a.id, { text: "x", key: "x" })]).toEqual([true, false, null, null, null, null]);
    expect(() => inbox.add("other", " b ")).toThrow(/this name already/);
    expect(() => inbox.add("other", "n".repeat(61))).toThrow(/at most 60/);
    for (let n = inbox.agents().length; n < INBOX_LIMITS.agents; n++) add(`Agent ${n}`);
    expect(() => add("One more")).toThrow(/agents already/);
  });

  it("takes the agent's Memory Forest permission along when its token is revoked or the agent is removed (#524)", () => {
    const grants = new ForestReadGrants(db), a = add("A"), b = add("B");
    grants.grant(a.id, { scope: { kind: "all" } });
    grants.grant(b.id, { scope: { kind: "folders", folders: ["02-ltm"] } });
    expect([grants.accessState(a.id).active, grants.accessState(b.id).active]).toEqual([true, true]);
    inbox.revoke(a.id);
    expect(grants.accessState(a.id)).toMatchObject({ active: false, state: "revoked" });
    expect(grants.accessState(b.id).active).toBe(true);
    expect(inbox.remove(b.id)).toBe(true);
    expect(grants.accessState(b.id)).toMatchObject({ active: false, state: "revoked" });
    // Revoking the token a second time, or an agent that never had a grant, is no error.
    expect([inbox.revoke("no-such-agent"), inbox.revoke(a.id)]).toEqual([null, expect.objectContaining({ token: "revoked" })]);
  });

  it("is good no more after a restore, which also closes the inbox and takes back the open tasks", async () => {
    const { id, token } = add(), done = post(id, "Done"), claim = inbox.claim(id)!.claim;
    inbox.reply(id, { claim, text: "Yes", status: "done" }); inbox.hello(id, { about: "From before" }); inbox.setNote(id, "My note");
    const open = post(id, "Pay the rent");
    // The yes to a public address is none any more either.
    inbox.setDoor({ enabled: true, port: 40_000, url: "https://a.ts.net", funnel: { address: "https://a.ts.net" } });
    const { name } = await createBackup(db, join(dir, "backups"));
    await prepareRestore(db, join(dir, "backups"), name);
    db.close();
    await applyRestore(join(dir, "workspace"));
    db = new OneDb({ workspaceDir: join(dir, "workspace") }); inbox = new AgentInbox(db, () => clock);
    expect(inbox.whose(token)).toBeNull();
    expect(inbox.door()).toEqual({ enabled: false, port: 47823, url: "" });
    expect(inbox.agents()).toMatchObject([{ id, token: "restored", waiting: 0, note: "My note" }]);
    expect(inbox.agent(id)).not.toHaveProperty("hello");
    expect(inbox.task(open.id)).toMatchObject({ state: "cancelled", reason: "restored" });
    expect(inbox.task(done.id)).toMatchObject({ state: "done", answer: { text: "Yes" } });
  });
});

it("writes down each time that a task leaves, before it does, and that it arrived only when the agent shows it", () => {
  const log = new SentLog(db), { id } = add("My Pickle"), task = post(id, "Call the dentist");
  expect(log.list().entries).toEqual([]);
  const { claim } = inbox.claim(id, { key: "k" })!;
  inbox.claim(id, { key: "k" });
  const entries = () => log.list({ usedFor: "agent_task", left: true }).entries;
  expect(entries()).toMatchObject([1, 2].map(() => ({ name: "My Pickle", place: { at: "host", name: "My Pickle" }, parts: [{ kind: "task", count: 1 }], characters: 16, status: "running", hasText: false })));
  inbox.progress(id, { claim, text: "On it" });
  // Nobody can say which of the two got there.
  expect(entries().map(({ status }) => status)).toEqual(["ok", "running"]);
  inbox.reply(id, { claim, text: "Done", status: "done" });
  updateSettings(db, { privacy: { keepSentText: true } });
  post(id, "Second"); inbox.claim(id);
  expect(log.text(entries()[0]!.id)).toEqual({ task: "Second" });
  // When it cannot be written down, nothing is given out.
  const third = post(id, "Third");
  db.sqlite.exec("CREATE TRIGGER full BEFORE INSERT ON sent_requests BEGIN SELECT raise(ABORT, 'full'); END");
  expect(() => inbox.claim(id)).toThrow(/full/);
  expect(inbox.task(third.id)).toMatchObject({ state: "waiting", claims: 0 });
  expect(inbox.task(task.id)!.state).toBe("done");
});

describe("what is known of an agent (#487)", () => {
  const seen = (id: string) => { const { lastClaimAt, lastDoneAt } = inbox.agent(id)!; return [lastClaimAt, lastDoneAt]; };
  const at = () => new Date(clock).toISOString();
  const work = (id: string, status: "done" | "failed") => { const task = post(id), { claim } = inbox.claim(id)!; clock += 1_000; inbox.reply(id, { claim, text: "x", status }); return task.id; };

  it("is what it has done with the token of now, also when the task is deleted, and nothing with a new token", () => {
    const { id } = add(); expect(seen(id)).toEqual([undefined, undefined]);
    // A question that finds nothing is no task, and a failure is no success.
    inbox.claim(id); expect(seen(id)).toEqual([undefined, undefined]);
    const from = at(); work(id, "failed"); expect(seen(id)).toEqual([from, undefined]);
    const again = at(), done = work(id, "done"); expect(seen(id)).toEqual([again, at()]);
    const success = at(); expect(inbox.forget(done)).toBe(true); expect(seen(id)).toEqual([again, success]);
    // An answer that does not count proves nothing.
    clock += 1_000; const late = post(id), { claim } = inbox.claim(id)!; inbox.cancel(late.id);
    expect(code(() => inbox.reply(id, { claim, text: "x", status: "done" }))).toBe("claim_over"); expect(seen(id)[1]).toBe(success);
    clock += 1_000; expect(inbox.renew(id)!.agent).not.toHaveProperty("lastDoneAt"); expect(seen(id)).toEqual([undefined, undefined]);
    // Nor does it come back at the next start.
    inbox = new AgentInbox(db, () => clock); expect(seen(id)).toEqual([undefined, undefined]);
  });

  it("is read from the tasks for an agent from before this was written down", () => {
    const { id } = add(), other = add("Other"), from = at(); work(id, "done"); const success = at();
    for (const column of ["last_claim_at", "last_done_at", "hello", "hello_at", "note"]) db.sqlite.exec(`ALTER TABLE inbox_agents DROP COLUMN ${column}`);
    inbox = new AgentInbox(db, () => clock);
    expect([seen(id), seen(other.id)]).toEqual([[from, success], [undefined, undefined]]);
    expect(inbox.agent(id)).not.toHaveProperty("note"); inbox.hello(id, { about: "New" }); expect(inbox.agent(id)!.hello!.about).toBe("New");
  });

  it("keeps what an agent says about itself apart, short and only with its token, and allows it nothing for that", () => {
    const { id, token } = add();
    inbox.hello(id, { about: " A helper \0", can: ["search the web", "two\nlines"] });
    expect(inbox.agent(id)!.hello).toEqual({ at: at(), about: "A helper", can: ["search the web", "two lines"] });
    inbox.hello(id, { about: "Another" }); expect(inbox.agent(id)!.hello).toMatchObject({ about: "Another", can: [] });
    const { about, can, canEach } = INBOX_LIMITS;
    expect([{ about: " " }, { about: "x".repeat(about + 1) }, { about: "x", can: Array(can + 1).fill("y") }, { about: "x", can: ["y".repeat(canEach + 1)] }, { about: "x", can: [""] }].map((hello) => code(() => inbox.hello(id, hello)))).toEqual(["invalid", "too_long", "too_long", "too_long", "invalid"]);
    expect(inbox.agent(id)!.hello!.about).toBe("Another");
    expect([new ForestReadGrants(db).accessState(id).active, inbox.agent(id)!.name, inbox.count(id), inbox.whose(token)]).toEqual([false, "Pickle", 0, id]);
    expect(inbox.renew(id)!.agent).not.toHaveProperty("hello");
    inbox.hello(id, { about: "Again" }); expect(inbox.revoke(id)).not.toHaveProperty("hello"); expect(inbox.renew(id)!.agent).not.toHaveProperty("hello");
  });

  it("keeps the user's own note through a new token and gives it to no agent", () => {
    const { id } = add(); expect(inbox.setNote(id, " Only public things ")!.note).toBe("Only public things");
    post(id); const given = inbox.claim(id)!; expect(JSON.stringify([given, inbox.result(id, given.id)])).not.toContain("public things");
    inbox.revoke(id); expect(inbox.renew(id)!.agent.note).toBe("Only public things");
    expect(() => inbox.setNote(id, "x".repeat(INBOX_LIMITS.ownNote + 1))).toThrow(/at most 500/); expect(inbox.setNote(id, " ")).not.toHaveProperty("note"); expect(inbox.setNote("none", "x")).toBeNull();
  });
});

describe("the text for the agent", () => {
  it("tells only an agent of the user's own about hello, as something it can leave out, and has a test task for every language", () => {
    for (const language of LANGUAGES) {
      expect(setupText("other", language, "https://a.ts.net")).toContain("POST https://a.ts.net/v1/inbox/hello");
      for (const kind of ["pickle", "muse"] as const) expect(setupText(kind, language, "https://a.ts.net")).not.toContain("hello");
      expect(TEST_TASK[language].length).toBeGreaterThan(20);
    }
    expect(setupText("other", "en", "https://a.ts.net")).toContain("This is optional");
  });

  const address = "https://my-mac.tail1234.ts.net";
  it("has the address and the name of the secret in every language, and asks for a yes before anything counts", () => {
    for (const kind of INBOX_KINDS) for (const language of LANGUAGES) {
      const text = setupText(kind, language, address);
      expect(text).toContain(kind === "muse" ? `${address}/mcp` : `${address}/v1/inbox/count`);
      expect(text).not.toMatch(/undefined|solum_inbox_/);
      if (kind !== "muse") expect(text).toContain(INBOX_SECRET);
      if (kind === "pickle") expect(text).toContain(checkScript(address));
      expect(text, `${kind} ${language}`).toMatch({ en: /wait for my yes/, ko: /내 승인을 기다려/, ja: /承認を待/, "zh-Hans": /等我同意/, "zh-Hant": /等我同意/, es: /espera mi sí/, "pt-BR": /espere o meu sim/, fr: /attends mon accord/, de: /warte auf mein Ja/, sv: /väntar på mitt ja/ }[language]);
      expect(text).toMatch({ en: /never in the chat/, ko: /채팅으로 묻지 말고/, ja: /チャットで聞かず/, "zh-Hans": /不要在聊天里要/, "zh-Hant": /不要在聊天裡要/, es: /nunca en el chat/, "pt-BR": /nunca no chat/, fr: /jamais dans le chat/, de: /nie im Chat/, sv: /aldrig i chatten/ }[language]);
    }
    expect(setupText("pickle", "ko", address)).toContain(checkScript(address));
    expect(tunnelCommands(47823, "").cloudflared).toContain("inbox.example.com");
    expect(tunnelCommands(47823, address)).toMatchObject({ tailscale: { on: "tailscale funnel --bg 47823" }, cloudflared: expect.stringContaining("inbox.example.com") });
    expect(tunnelCommands(47823, "https://solum.my-domain.dev").cloudflared).toContain("route dns solum-inbox solum.my-domain.dev\n");
  });

  it("has a script that wakes the agent only when a task waits, and never prints the token", async () => {
    let count = 0, seen = "";
    const server = http.createServer((req, res) => { seen = `${req.url} ${req.headers.authorization}`; res.end(count < 0 ? "no JSON" : JSON.stringify({ count })); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const script = join(dir, "check.sh");
    writeFileSync(script, checkScript(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
    const run = () => new Promise((resolve) => execFile("sh", [script], { env: { PATH: process.env.PATH, [INBOX_SECRET]: "made-up" } }, (error, stdout) => resolve([error?.code ?? 0, stdout.trim()])));
    try { execFileSync("python3", ["--version"]); } catch { server.close(); return; }
    expect(await run()).toEqual([1, "Solum inbox: 0"]);
    expect(seen).toBe("/v1/inbox/count Bearer made-up");
    count = 2;
    expect(await run()).toEqual([0, "Solum inbox: 2"]);
    count = -1;
    expect(await run()).toEqual([1, "Solum inbox: JSONDecodeError"]);
    server.close();
  });

  it("takes only an address that an agent in the cloud can reach", () => {
    expect(publicAddress(" https://Inbox.Example.com/ ")).toBe("https://inbox.example.com");
    expect(publicAddress("https://a.ts.net:8443/solum/")).toBe("https://a.ts.net:8443/solum");
    expect(publicAddress("https://작업함.example.com")).toBe("https://xn--5h5bx6az1x.example.com");
    expect(publicAddress("  ")).toBe("");
    for (const bad of ["http://a.example.com", "a.example.com", "https://localhost", "https://127.0.0.1", "https://[::1]", "https://mac.local", "https://me:pw@a.example.com", "https://a.example.com/?token=x", "https://a.example.com/#x", "https://a.example.com/'$(x)`", "https://mac",
      // Names that `URL` lets through. They would run in the terminal, or end the text in check.sh.
      "https://a$(id).example.com", "https://a`id`.example.com", "https://a;id.example.com", "https://a\".example.com", "https://a'&b.example.com", "https://mac.local."]) {
      expect(() => publicAddress(bad), bad).toThrow(TypeError);
    }
  });
});

it("says whether the tunnel programs are there and signed in, and only asks them", async () => {
  const bin = join(dir, "bin"), ran = join(dir, "ran");
  const install = (name: string, then: string) => { writeFileSync(join(bin, name), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" ") + "\\n");${then}`); runnable(join(bin, name)); };
  mkdirSync(bin);
  vi.stubEnv("PATH", bin); TAILSCALE_APP.path = join(dir, "none");
  expect(await checkTunnels()).toEqual([{ program: "tailscale", state: "missing" }, { program: "cloudflared", state: "missing" }]);
  // Only Windows would take it for a program, and the small programs that keep a port could not start it.
  writeFileSync(join(bin, "tailscale.cmd"), "@exit\r\n"); expect((await checkTunnels())[0]!.state).toBe("missing");
  const says = (status: object) => `console.log(${JSON.stringify(JSON.stringify(status))})`;
  install("tailscale", says({ BackendState: "Running", Self: { DNSName: "my-mac.tail1234.ts.net." }, Peer: { x: { DNSName: "secret-host.ts.net." } } }));
  install("cloudflared", "console.log('[]')");
  expect(await checkTunnels()).toEqual([{ program: "tailscale", state: "ready", address: "https://my-mac.tail1234.ts.net" }, { program: "cloudflared", state: "ready" }]);
  install("tailscale", says({ BackendState: "NeedsLogin" }));
  install("cloudflared", "console.error('Cannot determine default origin certificate path'); process.exit(1)");
  expect((await checkTunnels()).map(({ state }) => state)).toEqual(["signed_out", "signed_out"]);
  install("tailscale", says({ BackendState: "Stopped" }) + ";process.exitCode = 1");
  install("cloudflared", "setTimeout(() => {}, 60000)");
  expect((await checkTunnels({ timeoutMs: 700 })).map(({ state }) => state)).toEqual(["stopped", "unclear"]);
  install("tailscale", "console.log('<html>')");
  expect((await checkTunnels({ timeoutMs: 700 }))[0]).toEqual({ program: "tailscale", state: "unclear" });
  expect([...new Set(readFileSync(ran, "utf8").trim().split("\n"))].sort()).toEqual(["status --json", "tunnel list --output json"]);
});
