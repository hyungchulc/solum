import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, chownSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { askWhisper, findWhisper, fromHelp, heardParts, isOwnGroup, linesOf, openPlace, readsLikeWhisper, whisperArguments, whisperEnvironment, whisperFolder, whisperLanguage, whisperPlaces, type WhereWhisper } from "./whisper.js";
import { fakeWhisper, WHISPER_HELP } from "./whisper.testProgram.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string;
beforeEach(() => { dir = realpathSync.native(mkdtempSync(join(tmpdir(), "solum-whisper-test-"))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });
const here = (): WhereWhisper => ({ platform: process.platform, home: dir, env: process.env });
const WINDOWS: WhereWhisper = { platform: "win32", home: "C:\\Users\\홍 길동", env: { LOCALAPPDATA: "C:\\Users\\홍 길동\\AppData\\Local", ProgramFiles: "C:\\Program Files", PATH: "\"D:\\My Tools\";C:\\Windows\\system32;relative;", SystemRoot: "C:\\Windows", HTTPS_PROXY: "http://proxy", SECRET_KEY: "x" } };

describe("where whisper.cpp is", () => {
  it("is looked for on the PATH first and then in the usual places of each system", () => {
    const windows = whisperPlaces(WINDOWS), linux = whisperPlaces({ platform: "linux", home: "/home/me", env: { PATH: "/opt/x:/usr/bin:bin" } });
    expect(windows.slice(0, 4)).toEqual(["D:\\My Tools\\whisper-cli.exe", "C:\\Windows\\system32\\whisper-cli.exe", "C:\\Users\\홍 길동\\AppData\\Local\\Programs\\whisper.cpp\\whisper-cli.exe", "C:\\Users\\홍 길동\\AppData\\Local\\Programs\\whisper.cpp\\Release\\whisper-cli.exe"]);
    expect(windows).toContain("C:\\Program Files\\whisper.cpp\\build\\bin\\Release\\main.exe");
    expect(linux.slice(0, 3)).toEqual(["/opt/x/whisper-cli", "/usr/bin/whisper-cli", "/home/me/.local/bin/whisper-cli"]);
    expect(linux).toContain("/home/me/.local/share/whisper.cpp/build/bin/whisper-cli");
    // The old name only after the new one was nowhere, and nothing from the folder that solumd happens to be in.
    for (const all of [windows, linux]) {
      expect(all.findIndex((path) => /main(\.exe)?$/.test(path))).toBe(all.length / 2);
      expect(all.some((path) => /^(relative|bin)/.test(path))).toBe(false);
    }
  });
  it("is found in the folder that an archive brings along", () => {
    expect(whisperPlaces(WINDOWS, ["whisper-bin-x64"])).toContain("C:\\Users\\홍 길동\\AppData\\Local\\Programs\\whisper.cpp\\whisper-bin-x64\\Release\\whisper-cli.exe");
    expect(whisperPlaces({ platform: "linux", home: "/home/me", env: {} }, ["whisper.cpp-1.9.5"])).toContain("/home/me/.local/share/whisper.cpp/whisper.cpp-1.9.5/build/bin/whisper-cli");
  });
  it("has a folder for one that somebody puts there, also without the variables of Windows", () => {
    expect(whisperFolder({ ...WINDOWS, env: {} })).toBe("C:\\Users\\홍 길동\\AppData\\Local\\Programs\\whisper.cpp");
    expect(whisperFolder({ platform: "linux", home: "/home/me", env: {} })).toBe("/home/me/.local/share/whisper.cpp");
  });
  it("gets nothing of the user or of a network", () => {
    expect(whisperEnvironment(WINDOWS)).toEqual({ SystemRoot: "C:\\Windows", PATH: WINDOWS.env.PATH });
    expect(whisperEnvironment({ platform: "linux", env: { HOME: "/home/me", PATH: "/usr/bin", https_proxy: "x", ANTHROPIC_API_KEY: "x" } })).toEqual({ PATH: "/usr/bin" });
  });
  it("counts only when its help has every option that Solum uses", () => {
    expect(fromHelp(WHISPER_HELP)).toEqual({ quiet: true, noGpu: true });
    expect(fromHelp(WHISPER_HELP.replace(/.*suppress-nst.*\n/, ""))).toEqual({ quiet: false, noGpu: true });
    expect(fromHelp(WHISPER_HELP.replace(/ {2}-oj, .*\n/, ""))).toBeUndefined();
    expect(fromHelp("")).toBeUndefined();
  });
  it("is found by its file alone, and started only when somebody asks it", async () => {
    const { program, starts } = fakeWhisper(join(dir, "with space 도구")), path = realpathSync.native(program), first = await findWhisper(here(), [join(dir, "nowhere"), program]);
    expect(first).toEqual({ found: { path, key: expect.any(String), digest: createHash("sha256").update(readFileSync(path)).digest("hex") } });
    // The same file is not read a second time.
    expect((await findWhisper(here(), [program], { known: first.found })).found).toBe(first.found);
    expect(starts()).toEqual([]);
    expect(await askWhisper(first.found!, here(), dir)).toEqual({ ...first.found, quiet: true, noGpu: true });
    expect(starts()).toEqual(["-h"]);
  });
  it("is no news under its old name until the file itself reads like it", async () => {
    mkdirSync(join(dir, "other"));
    const other = runnable(join(dir, "other", "main"), `#!${process.execPath}\n`);
    expect(await findWhisper(here(), [other])).toEqual({});
    if (process.platform === "win32") return; // There the file is the small .exe of the tests, which has no such words.
    const old = fakeWhisper(join(dir, "old"), "main");
    expect((await findWhisper(here(), [other, old.program])).found?.path).toBe(old.program); expect(old.starts()).toEqual([]);
  });
  it("is passed over once it was no use, as long as it is that file", async () => {
    const { program } = fakeWhisper(join(dir, "too old"), "whisper-cli", "usage: whisper-cli [options]\n  -m FNAME, --model FNAME\n"), { found } = await findWhisper(here(), [program]), useless = new Map([[found!.path, found!.key]]);
    expect(await askWhisper(found!, here(), dir)).toBeUndefined();
    expect(await findWhisper(here(), [program], { useless })).toEqual({ unusable: found!.path });
    const good = fakeWhisper(join(dir, "good")); expect((await findWhisper(here(), [program, good.program], { useless })).found?.path).toBe(realpathSync.native(good.program));
  });
  it("is not started when it has become another file", async () => {
    const { program, starts } = fakeWhisper(join(dir, "tool")), { found } = await findWhisper(here(), [program]);
    await new Promise((resolve) => setTimeout(resolve, 20)); appendFileSync(found!.path, "\n// more");
    expect(await askWhisper(found!, here(), dir)).toBeUndefined(); expect(starts()).toEqual([]);
  });
  it.skipIf(process.platform === "win32")("is refused where somebody else could change the file or a folder on its way", async () => {
    const { program, starts } = fakeWhisper(join(dir, "a", "b")), look = () => findWhisper(here(), [program]), refused = async (open: string) => { expect(await look()).toEqual({ refused: { path: program, open } }); };
    chmodSync(program, 0o757); await refused(program); chmodSync(program, 0o755);
    chmodSync(join(dir, "a", "b"), 0o777); await refused(join(dir, "a", "b"));
    // Everybody could put another library beside it there, also in a folder like /tmp.
    chmodSync(join(dir, "a", "b"), 0o1777); await refused(join(dir, "a", "b")); chmodSync(join(dir, "a", "b"), 0o755);
    chmodSync(join(dir, "a"), 0o707); await refused(join(dir, "a"));
    chmodSync(join(dir, "a"), 0o1777); expect(await look()).toHaveProperty("found"); chmodSync(join(dir, "a"), 0o755);
    // Another one that is fine comes before it, wherever it is in the list.
    const good = fakeWhisper(join(dir, "good")); chmodSync(program, 0o757);
    expect((await findWhisper(here(), [program, good.program])).found?.path).toBe(good.program);
    // It was fine when it was found.
    chmodSync(program, 0o755); const { found } = await look(); chmodSync(join(dir, "a"), 0o777); expect(await askWhisper(found!, here(), dir)).toBeUndefined();
    chmodSync(join(dir, "a"), 0o755);
    // For everybody but the owner and the system, the owner is somebody else.
    const { uid } = statSync(program); if (uid) expect(openPlace(program, here(), uid + 1)?.open).toBe(program);
    expect(starts()).toEqual([]);
  });
  it.skipIf(process.platform !== "linux" || process.getuid?.() !== 0)("is refused when it is somebody else's", async () => {
    const { program } = fakeWhisper(join(dir, "theirs")); chownSync(program, 12345, 0);
    expect(await findWhisper(here(), [program])).toEqual({ refused: { path: program, open: program } });
  });
  it("may be in a folder that a group can write to only when nobody else is in that group", () => {
    const me = { uid: 1000, name: "me" }, groups = "root:x:0:\nme:x:1000:\nshared:x:1001:me,you\nyou:x:1002:me\n", users = "root:x:0:0::/root:/bin/sh\nme:x:1000:1000::/home/me:/bin/sh\nyou:x:1002:1002::/home/you:/bin/sh\n";
    expect([1000, 1001, 1002, 0, 7].map((gid) => isOwnGroup(gid, me, groups, users))).toEqual([true, false, false, false, false]);
    expect(isOwnGroup(1000, me, groups.replace("me:x:1000:", "me:x:1000:you"), users)).toBe(false);
    expect(isOwnGroup(1000, me, groups, users + "guest:x:1003:1000::/:/bin/sh\n")).toBe(false);
  });
  it("is refused on Windows outside of the folders of which it is known who can write there", () => {
    const at = (path: string) => openPlace(path, WINDOWS);
    for (const fine of ["C:\\Users\\홍 길동\\AppData\\Local\\Programs\\whisper.cpp\\whisper-cli.exe", "c:\\users\\홍 길동\\whisper.cpp\\whisper-cli.exe", "C:\\Program Files\\whisper.cpp\\whisper-cli.exe"]) expect(at(fine)).toBeUndefined();
    for (const open of ["C:\\whisper", "D:\\My Tools", "C:\\Users\\Public", "C:\\Users\\홍 길동2", "C:\\ProgramData\\x", "\\\\server\\share"]) expect(at(`${open}\\whisper-cli.exe`)).toEqual({ open: open.startsWith("\\") ? `${open}\\` : open, unsure: true });
  });
  it("finds the words of whisper.cpp also across two reads", () => {
    const file = join(dir, "program"), mark = Buffer.from("--output-json"), big = Buffer.alloc(3 * 1024 * 1024);
    mark.copy(big, 1024 * 1024 - 5); Buffer.from("ggml-base.en.bin").copy(big, 2 * 1024 * 1024 + 7);
    writeFileSync(file, big); expect(readsLikeWhisper(file)).toBe(true);
    big.fill(0, 1024 * 1024 - 5, 1024 * 1024); writeFileSync(file, big); expect(readsLikeWhisper(file)).toBe(false);
  });
});

describe("what whisper.cpp is told", () => {
  const program = { quiet: true, noGpu: true }, root = "C:\\Users\\홍 길동\\.solum";
  it("has no letter on Windows that its arguments could lose, also under a name in Hangul", () => {
    expect(whisperArguments({ platform: "win32", cwd: `${root}\\.solum-speech-0a1b2c`, sound: `${root}\\.solum-speech-0a1b2c\\piece.wav`, model: `${root}\\speech-models\\ggml-small-q5_1.bin`, language: "ko", program }))
      .toEqual(["-m", "..\\speech-models\\ggml-small-q5_1.bin", "-f", "piece.wav", "-l", "ko", "-oj", "-of", "words", "-np", "-sns"]);
    expect(whisperArguments({ platform: "win32", cwd: "C:\\a", sound: "C:\\a\\piece.wav", model: "D:\\모델\\x.bin", language: "ko", program })).toBeUndefined();
  });
  it("leaves out what the version does not know, and the graphics card only the second time", () => {
    const of = { platform: "linux" as const, cwd: "/w/.solum-speech-0a1b2c", sound: "/w/.solum-speech-0a1b2c/recording.wav", model: posix.join("/w", "speech-models/x.bin"), language: "auto" };
    expect(whisperArguments({ ...of, program: { quiet: false, noGpu: false }, slow: true })!.slice(-4)).toEqual(["-oj", "-of", "words", "-np"]);
    expect(whisperArguments({ ...of, program, slow: true })!.at(-1)).toBe("-ng");
  });
  it("knows the languages of Solum by the names of whisper.cpp", () => {
    expect(["ko-KR", "en-US", "ja-JP", "zh-TW", "pt-BR", "nb-NO", "sv-SE", "auto", "xx-XX"].map(whisperLanguage)).toEqual(["ko", "en", "ja", "zh", "pt", "no", "sv", "auto", undefined]);
  });
});

describe("what whisper.cpp heard", () => {
  const json = (...parts: string[]) => Buffer.from(`{"transcription": [${parts.join(",")}]}`), part = (from: unknown, text: string) => `{"offsets": {"from": ${from}, "to": 1}, "text": "${text}"}`;
  it("is read with line breaks in it, with half a letter, and without the marks for what is no speech", () => {
    const half = Buffer.concat([Buffer.from('{"transcription": [{"offsets": {"from": 0}, "text": " 금요'), Buffer.from("일").subarray(0, 2), Buffer.from('"}]}')]);
    expect(heardParts(half)).toEqual([{ from: 0, text: "금요" }]);
    expect(heardParts(json(part(0, " a\n b\t"), part(10, "[BLANK_AUDIO]"), part(20, " (음악) ♪"), part(30, "[웃음] 네"), part(40, " \\\"quoted\\\"")))).toEqual([{ from: 0, text: "a b" }, { from: 30, text: "[웃음] 네" }, { from: 40, text: '"quoted"' }]);
    expect(heardParts(json())).toEqual([]);
  });
  it("counts for nothing when it is not that JSON", () => {
    for (const raw of ["", "{", "null", "[]", '{"transcription": {}}', '{"transcription": [null]}', '{"transcription": [{"text": "a"}]}']) expect(heardParts(Buffer.from(raw))).toBeUndefined();
    expect(heardParts(json(part(-1, "a")))).toBeUndefined(); expect(heardParts(json(part(1.5, "a")))).toBeUndefined(); expect(heardParts(json(part('"0"', "a")))).toBeUndefined();
  });
  it("gets times that only go up and stay inside the piece", () => {
    const parts = [{ from: 0, text: "a" }, { from: 500, text: "b" }, { from: 5000, text: "c" }, { from: 90_000, text: "d" }, { from: 4000, text: "e" }];
    expect(linesOf(parts, 60_000, 20_000)).toEqual([{ ms: 60_000, text: "a b" }, { ms: 65_000, text: "c" }, { ms: 79_999, text: "d e" }]);
  });
});
