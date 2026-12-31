import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findWhisper, fromHelp, heardParts, linesOf, readsLikeWhisper, whisperArguments, whisperEnvironment, whisperFolder, whisperLanguage, whisperPlaces, type WhereWhisper } from "./whisper.js";
import { fakeWhisper, WHISPER_HELP } from "./whisper.testProgram.js";

let dir: string;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-whisper-test-"))); });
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
  it("is found, and again without a second start as long as it is the same file", async () => {
    const { program } = fakeWhisper(join(dir, "with space 도구")), first = await findWhisper(here(), dir, [join(dir, "nowhere"), program]);
    expect(first).toEqual({ program: { path: realpathSync.native(program), key: expect.any(String), quiet: true, noGpu: true }, some: false });
    expect((await findWhisper(here(), dir, [program], first.program)).program).toBe(first.program);
  });
  it("is not started under its old name until the file itself reads like it", async () => {
    const other = fakeWhisper(join(dir, "other"), "main"), trace = join(dir, "started"), script = other.program.replace(/\.exe$/i, "");
    writeFileSync(script, `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(trace)}, "");\n`); chmodSync(script, 0o755);
    expect(await findWhisper(here(), dir, [other.program])).toEqual({ some: false });
    expect(existsSync(trace)).toBe(false);
    if (process.platform === "win32") return; // There the file is the small .exe of the tests, which has no such words.
    const old = fakeWhisper(join(dir, "old"), "main");
    expect((await findWhisper(here(), dir, [other.program, old.program])).program?.path).toBe(old.program);
  });
  it("says that something with its name is no use", async () => {
    const { program } = fakeWhisper(join(dir, "too old"), "whisper-cli", "usage: whisper-cli [options]\n  -m FNAME, --model FNAME\n");
    expect(await findWhisper(here(), dir, [program])).toEqual({ some: true });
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
