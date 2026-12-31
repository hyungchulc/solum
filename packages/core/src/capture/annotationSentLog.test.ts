import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { SentLog, type SentEntry } from "../models/sentLog.js";
import { updateSettings } from "../settings/settings.js";
import { buildAnnotationContext, makeAnnotation } from "./annotation.js";
import { decideAnnotationImageSend } from "./annotationPolicy.js";
import {
  ANNOTATION_SENT_FIELDS, ANNOTATION_SENT_ID_LIMIT, readAnnotationSent, recordAnnotationSent,
  type AnnotationSentInput,
} from "./annotationSentLog.js";

let dir: string, db: OneDb, log: SentLog;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-annotation-sent-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  log = new SentLog(db);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const base: AnnotationSentInput = { textLength: 42, includesImage: true, regionAreaRatio: 0.125, destination: "local" };
const sent = (over: Partial<AnnotationSentInput> = {}): AnnotationSentInput => ({ ...base, ...over });
const entries = () => log.list().entries;
const only = (): SentEntry => {
  const [entry, ...rest] = entries();
  expect(rest).toEqual([]);
  return entry!;
};
const raw = (id: string) => db.sqlite.prepare("SELECT * FROM sent_requests WHERE id = ?").get(id) as Record<string, unknown>;

describe("readAnnotationSent", () => {
  it("reads the numbers-only summary, destination and optional ids into a fresh object", () => {
    const input = sent({ destination: "cloud", modelId: " claude-sonnet ", providerId: "Anthropic" });
    const read = readAnnotationSent(input);
    expect(read).toEqual({ textLength: 42, includesImage: true, regionAreaRatio: 0.125, destination: "cloud", modelId: "claude-sonnet", providerId: "Anthropic" });
    expect(read).not.toBe(input);
    expect(Object.keys(read).sort()).toEqual([...ANNOTATION_SENT_FIELDS].sort());
  });

  it("accepts the summary from decideAnnotationImageSend as it is, with a flag that may be false too", () => {
    const annotation = makeAnnotation({ anchor: { kind: "screen", at: 1_766_000_000_000 }, region: { x: 0.1, y: 0.2, width: 0.5, height: 0.25 } });
    const decision = decideAnnotationImageSend({
      context: buildAnnotationContext(annotation), destination: "cloud", modelSupportsVision: true, homeLocalOnly: false,
      privateMode: false, privateLocalOnly: false, offline: false, userConfirmedCrop: true,
    });
    expect(decision.allowed).toBe(true);
    expect(readAnnotationSent({ ...decision.summary, destination: "cloud" })).toEqual({
      textLength: decision.summary!.textLength, includesImage: true, regionAreaRatio: decision.summary!.regionAreaRatio, destination: "cloud",
    });
    expect(readAnnotationSent({ textLength: 0, includesImage: false, regionAreaRatio: 0, destination: "local" })).toEqual({
      textLength: 0, includesImage: false, regionAreaRatio: 0, destination: "local",
    });
  });

  it("accepts the bounds: 0 and 1 for the ratio, 0 and the largest safe whole number for the text, and a 200-character id", () => {
    expect(readAnnotationSent(sent({ textLength: 0, regionAreaRatio: 0 }))).toMatchObject({ textLength: 0, regionAreaRatio: 0 });
    expect(readAnnotationSent(sent({ textLength: Number.MAX_SAFE_INTEGER, regionAreaRatio: 1 }))).toMatchObject({ textLength: Number.MAX_SAFE_INTEGER, regionAreaRatio: 1 });
    const id = "m".repeat(ANNOTATION_SENT_ID_LIMIT);
    expect(readAnnotationSent(sent({ modelId: id, providerId: id }))).toMatchObject({ modelId: id, providerId: id });
  });

  it("ignores every other field, so OCR text, the question, a title, coordinates and image bytes are never read or returned", () => {
    const body = {
      ...sent({ destination: "cloud", modelId: "claude", providerId: "Anthropic" }),
      question: "SECRET-QUESTION", text: "SECRET-OCR", ocrText: "SECRET-OCR-2", title: "SECRET-TITLE", app: "SECRET-APP",
      region: { x: 0.125, y: 0.25, width: 0.5, height: 0.5 }, coordinates: [1, 2, 3], image: "SECRET-IMAGE-BASE64", imageBase64: "SECRET-IMAGE-BYTES", bytes: [137, 80, 78, 71],
      prompt: "SECRET-PROMPT", recordId: "SECRET-RECORD",
    };
    const read = readAnnotationSent(body);
    expect(read).toEqual({ textLength: 42, includesImage: true, regionAreaRatio: 0.125, destination: "cloud", modelId: "claude", providerId: "Anthropic" });
    expect(JSON.stringify(read)).not.toContain("SECRET");
    expect(Object.keys(read).sort()).toEqual([...ANNOTATION_SENT_FIELDS].sort());
  });

  it("reads only own fields, so a polluted or inherited prototype supplies nothing", () => {
    expect(() => readAnnotationSent(Object.create({ ...sent() }))).toThrow(/must be an object|textLength is required/);
    const polluted = JSON.parse(`{"__proto__":{"textLength":999,"destination":"cloud"},"textLength":7,"includesImage":true,"regionAreaRatio":0.5,"destination":"local"}`) as unknown;
    expect(readAnnotationSent(polluted)).toEqual({ textLength: 7, includesImage: true, regionAreaRatio: 0.5, destination: "local" });
    expect(({} as Record<string, unknown>).textLength).toBeUndefined();
    expect(({} as Record<string, unknown>).destination).toBeUndefined();
  });

  it("leaves its input untouched, even when frozen", () => {
    const input = Object.freeze(sent({ modelId: " claude " }));
    expect(readAnnotationSent(input)).toEqual({ textLength: 42, includesImage: true, regionAreaRatio: 0.125, destination: "local", modelId: "claude" });
  });

  it("refuses a bad value with a message that names the field and a bound and never echoes the value", () => {
    const cases: [string, unknown, RegExp][] = [
      ["not an object", "SECRET-BODY", /must be an object/],
      ["an array", ["SECRET-BODY"], /must be an object/],
      ["null", null, /must be an object/],
      ["missing textLength", { ...sent(), textLength: undefined }, /textLength is required/],
      ["negative textLength", sent({ textLength: -1 }), /textLength must be a non-negative whole number/],
      ["fractional textLength", sent({ textLength: 1.5 }), /textLength must be a non-negative whole number/],
      ["unsafe textLength", sent({ textLength: Number.MAX_SAFE_INTEGER + 1 }), /textLength must be a non-negative whole number/],
      ["infinite textLength", sent({ textLength: Infinity }), /textLength must be a non-negative whole number/],
      ["text textLength", sent({ textLength: "SECRET-LENGTH" as unknown as number }), /textLength must be a non-negative whole number/],
      ["null textLength", sent({ textLength: null as unknown as number }), /textLength must be a non-negative whole number/],
      ["missing includesImage", { ...sent(), includesImage: undefined }, /includesImage is required/],
      ["string includesImage", sent({ includesImage: "SECRET-IMAGE" as unknown as boolean }), /includesImage must be a boolean/],
      ["number includesImage", sent({ includesImage: 1 as unknown as boolean }), /includesImage must be a boolean/],
      ["null includesImage", sent({ includesImage: null as unknown as boolean }), /includesImage must be a boolean/],
      ["missing regionAreaRatio", { ...sent(), regionAreaRatio: undefined }, /regionAreaRatio is required/],
      ["negative regionAreaRatio", sent({ regionAreaRatio: -0.01 }), /regionAreaRatio must be a number from 0 to 1/],
      ["regionAreaRatio over 1", sent({ regionAreaRatio: 1.01 }), /regionAreaRatio must be a number from 0 to 1/],
      ["NaN regionAreaRatio", sent({ regionAreaRatio: Number.NaN }), /regionAreaRatio must be a number from 0 to 1/],
      ["infinite regionAreaRatio", sent({ regionAreaRatio: Infinity }), /regionAreaRatio must be a number from 0 to 1/],
      ["text regionAreaRatio", sent({ regionAreaRatio: "SECRET-RATIO" as unknown as number }), /regionAreaRatio must be a number from 0 to 1/],
      ["null regionAreaRatio", sent({ regionAreaRatio: null as unknown as number }), /regionAreaRatio must be a number from 0 to 1/],
      ["missing destination", { ...sent(), destination: undefined }, /destination is required/],
      ["unknown destination", sent({ destination: "SECRET-DEST" as unknown as "local" }), /destination must be one of: local, cloud/],
      ["destination in capitals", sent({ destination: "LOCAL" as unknown as "local" }), /destination must be one of: local, cloud/],
      ["number destination", sent({ destination: 1 as unknown as "local" }), /destination must be one of: local, cloud/],
      ["null destination", sent({ destination: null as unknown as "local" }), /destination must be one of: local, cloud/],
      ["empty modelId", sent({ modelId: "   " }), /modelId must be a non-empty text/],
      ["number modelId", sent({ modelId: 1 as unknown as string }), /modelId must be a non-empty text/],
      ["null modelId", sent({ modelId: null as unknown as string }), /modelId must be a non-empty text/],
      ["long modelId", sent({ modelId: "SECRET" + "m".repeat(ANNOTATION_SENT_ID_LIMIT) }), /modelId must be at most 200 characters/],
      ["modelId with a newline", sent({ modelId: "SECRET\nID" }), /modelId must not have control characters/],
      ["empty providerId", sent({ providerId: "" }), /providerId must be a non-empty text/],
      ["long providerId", sent({ providerId: "SECRET" + "p".repeat(ANNOTATION_SENT_ID_LIMIT) }), /providerId must be at most 200 characters/],
      ["providerId with a control character", sent({ providerId: "SECRET\tID" }), /providerId must not have control characters/],
    ];
    for (const [name, input, expected] of cases) {
      let thrown: unknown;
      try { readAnnotationSent(input); } catch (error) { thrown = error; }
      expect(thrown, name).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message, name).toMatch(expected);
      expect((thrown as TypeError).message, name).not.toContain("SECRET");
    }
  });
});

describe("recordAnnotationSent", () => {
  it("records a crop sent to a model on this computer with only the numbers-only summary", () => {
    const at = new Date("2026-12-30T05:00:00.000Z");
    const result = recordAnnotationSent(db, sent({ modelId: "ollama/llava" }), { now: () => at });
    expect(result).toEqual({ ok: true, id: expect.any(String) });
    const entry = only();
    expect(entry).toMatchObject({
      id: result.id, at: at.toISOString(), usedFor: "annotation", name: "ollama/llava", place: { at: "here" }, characters: 42,
      web: false, status: "ok", hasText: false, parts: [{ kind: "crop", includesImage: true, regionAreaRatio: 0.125, destination: "local" }],
    });
    expect(entry.task).toBeUndefined(); expect(entry.reason).toBeUndefined(); expect(entry.tokens).toBeUndefined(); expect(entry.searched).toBeUndefined();
    expect(entry.parts).toHaveLength(1);
  });

  it("records a crop sent elsewhere with its provider and model, and a model ID alone names the provider", () => {
    recordAnnotationSent(db, sent({ destination: "cloud", modelId: "claude-sonnet-4.5", providerId: "Anthropic" }));
    recordAnnotationSent(db, sent({ destination: "cloud", modelId: "gpt-5" }));
    recordAnnotationSent(db, sent({ destination: "cloud", providerId: "Google" }));
    recordAnnotationSent(db, sent({ destination: "cloud" }));
    expect(entries().map(({ name, place }) => [name, place])).toEqual([
      ["unknown", { at: "unknown" }],
      ["Google", { at: "provider", name: "Google" }],
      ["gpt-5", { at: "provider", name: "gpt-5" }],
      ["claude-sonnet-4.5", { at: "provider", name: "Anthropic" }],
    ]);
    for (const entry of entries()) expect(entry.parts).toEqual([{ kind: "crop", includesImage: true, regionAreaRatio: 0.125, destination: "cloud" }]);
  });

  it("keeps a crop for a model on this computer here even when a provider ID came along", () => {
    recordAnnotationSent(db, sent({ destination: "local", modelId: "llama3", providerId: "Ollama" }));
    expect(only()).toMatchObject({ name: "llama3", place: { at: "here" } });
  });

  it("counts a cloud crop as having left and a local crop as stayed, for the left filter", () => {
    recordAnnotationSent(db, sent({ destination: "local" }));
    recordAnnotationSent(db, sent({ destination: "cloud", providerId: "Anthropic" }));
    expect(log.list({ left: true }).entries.map(({ place }) => place)).toEqual([{ at: "provider", name: "Anthropic" }]);
    expect(log.list({ usedFor: "annotation" }).entries).toHaveLength(2);
    expect(log.list({ usedFor: "chat" }).entries).toEqual([]);
  });

  it("keeps no exact text in any column, even when the user keeps the exact words of requests", () => {
    updateSettings(db, { privacy: { keepSentText: true } });
    const result = recordAnnotationSent(db, sent({ destination: "cloud", modelId: "claude", providerId: "Anthropic" }));
    expect(log.text(result.id)).toBeNull();
    expect(raw(result.id).text).toBeNull();
    expect(only().hasText).toBe(false);
    const row = JSON.stringify(raw(result.id));
    expect(row).not.toContain("prompt"); expect(row).not.toContain("system");
    // Only the summary, the ids and the entry's own fields are there.
    expect(Object.keys(raw(result.id)).sort()).toEqual([
      "allowed", "at", "characters", "effort", "id", "name", "parts", "place", "reason", "searched", "status", "task", "text", "usage_id", "used_for", "web",
    ]);
    expect(raw(result.id)).toMatchObject({
      used_for: "annotation", name: "claude", place: JSON.stringify({ at: "provider", name: "Anthropic" }), characters: 42, web: 0, status: "ok",
      parts: JSON.stringify([{ kind: "crop", includesImage: true, regionAreaRatio: 0.125, destination: "cloud" }]),
    });
  });

  it("stores nothing of OCR text, question, title, coordinates or image bytes that came along, and returns nothing of them either", () => {
    const body = {
      ...sent({ destination: "cloud" }),
      question: "SECRET-QUESTION", text: "SECRET-OCR", title: "SECRET-TITLE", app: "SECRET-APP", coordinates: { x: 0.1, y: 0.2 },
      region: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 }, imageBase64: "SECRET-IMAGE-BASE64", image: [1, 2, 3],
    };
    const result = recordAnnotationSent(db, body as AnnotationSentInput);
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect(JSON.stringify(raw(result.id))).not.toContain("SECRET");
    expect(JSON.stringify(log.export("json"))).not.toContain("SECRET");
    expect(JSON.stringify(log.export("csv"))).not.toContain("SECRET");
  });

  it("records what decideAnnotationImageSend allows, with the context's own length and the rounded area", () => {
    const annotation = makeAnnotation({ anchor: { kind: "screen", at: 1_766_000_000_000 }, region: { x: 0.125, y: 0.25, width: 0.125, height: 0.125 }, question: "SECRET-QUESTION" });
    const context = buildAnnotationContext(annotation);
    const decision = decideAnnotationImageSend({
      context, destination: "cloud", modelSupportsVision: true, homeLocalOnly: false, privateMode: false, privateLocalOnly: false,
      offline: false, userConfirmedCrop: true,
    });
    expect(decision.allowed).toBe(true);
    recordAnnotationSent(db, { ...decision.summary!, destination: "cloud", modelId: "claude", providerId: "Anthropic" });
    expect(only()).toMatchObject({
      usedFor: "annotation", characters: context.characters, status: "ok",
      parts: [{ kind: "crop", includesImage: true, regionAreaRatio: 0.0156, destination: "cloud" }],
    });
    expect(JSON.stringify(raw(only().id))).not.toContain("SECRET");
  });

  it("records a crop that went without the picture and a zero-length context", () => {
    recordAnnotationSent(db, { textLength: 0, includesImage: false, regionAreaRatio: 0, destination: "local" });
    expect(only()).toMatchObject({ characters: 0, parts: [{ kind: "crop", includesImage: false, regionAreaRatio: 0, destination: "local" }] });
  });

  it("writes nothing when the record is refused, and nothing for a failed insert", () => {
    const bad = [
      sent({ textLength: -1 }), sent({ includesImage: "yes" as unknown as boolean }), sent({ regionAreaRatio: 2 }),
      sent({ destination: "elsewhere" as unknown as "local" }), sent({ modelId: "" }), "SECRET" as unknown as AnnotationSentInput,
    ];
    for (const input of bad) {
      let message = "";
      try { recordAnnotationSent(db, input); } catch (error) { expect(error).toBeInstanceOf(TypeError); message = (error as TypeError).message; }
      expect(message).not.toBe("");
      expect(message).not.toContain("SECRET");
    }
    expect(entries()).toEqual([]);
    db.sqlite.exec("CREATE TRIGGER full BEFORE INSERT ON sent_requests BEGIN SELECT RAISE(FAIL, 'disk is full'); END");
    expect(() => recordAnnotationSent(db, sent())).toThrow("disk is full");
    expect(entries()).toEqual([]);
  });

  it("gives each crop its own id and exports the summary as numbers with no exact text", () => {
    const one = recordAnnotationSent(db, sent({ destination: "cloud", providerId: "Anthropic", regionAreaRatio: 0.0156 }));
    const two = recordAnnotationSent(db, sent({ modelId: "llava" }));
    expect(one.id).not.toBe(two.id);
    const exported = JSON.parse(log.export("json")) as Record<string, unknown>[];
    expect(exported).toHaveLength(2);
    expect(exported[0]).toMatchObject({
      usedFor: "annotation", place: { at: "provider", name: "Anthropic" }, characters: 42,
      parts: [{ kind: "crop", includesImage: true, regionAreaRatio: 0.0156, destination: "cloud" }],
    });
    expect(exported[0]).not.toHaveProperty("text");
    expect(log.export("csv")).toContain("annotation");
    expect(log.export("csv")).toContain("crop");
  });
});
