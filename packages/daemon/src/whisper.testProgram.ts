import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

/**
 * A made-up `whisper-cli` with the options, the JSON and the exit codes of the real one, by its source (examples/cli/cli.cpp, read on 31
 * December 2026). It hears nothing: `control` says what it does, and `calls` has a line for each sound, and `starts` one for each start of any kind. The real one was never run here.
 */
export const WHISPER_HELP = `
usage: whisper-cli [options] file0 file1 ...
supported audio formats: flac, mp3, ogg, wav

options:
  -h,        --help              [default] show this help message and exit
  -t N,      --threads N         [4      ] number of threads to use during computation
  -oj,       --output-json       [false  ] output result in a JSON file
  -ojf,      --output-json-full  [false  ] include more information in the JSON file
  -of FNAME, --output-file FNAME [       ] output file path (without file extension)
  -np,       --no-prints         [false  ] do not print anything other than the results
  -l LANG,   --language LANG     [en     ] spoken language ('auto' for auto-detect)
  -m FNAME,  --model FNAME       [models/ggml-base.en.bin] model path
  -f FNAME,  --file FNAME        [       ] input audio file path
  -ng,       --no-gpu            [false  ] disable GPU
  -sns,      --suppress-nst      [false  ] suppress non-speech tokens
`;
export interface WhisperCall { args: string[]; cwd: string; env: string[]; pid: number; bytes: number }

export function fakeWhisper(folder: string, name = "whisper-cli", help = WHISPER_HELP) {
  mkdirSync(folder, { recursive: true });
  const control = join(folder, "control"), calls = join(folder, "calls"), starts = join(folder, "starts");
  writeFileSync(control, "speak"); writeFileSync(calls, ""); writeFileSync(starts, "");
  const program = runnable(join(folder, name), `#!${process.execPath}
// --output-json ggml-base.en.bin
const fs = require("node:fs"), args = process.argv.slice(2);
const has = (short) => args.includes(short), of = (short) => args[args.indexOf(short) + 1];
fs.appendFileSync(${JSON.stringify(starts)}, args.join(" ") + "\\n");
if (has("-h")) { process.stderr.write(${JSON.stringify(help)}); process.exit(0); }
// The real one shows its help for an option that it does not know, and ends with 0.
for (let i = 0; i < args.length; i++) { if (["-m", "-f", "-l", "-of"].includes(args[i])) i++; else if (!["-oj", "-np", "-sns", "-ng"].includes(args[i])) process.exit(0); }
if (!fs.existsSync(of("-m"))) { console.error("error: model file not found"); process.exit(3); }
const sound = fs.readFileSync(of("-f"));
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, cwd: process.cwd(), env: Object.keys(process.env), pid: process.pid, bytes: sound.length }) + "\\n");
const say = fs.readFileSync(${JSON.stringify(control)}, "utf8"), stamp = (ms) => new Date(ms).toISOString().slice(11, 23).replace(".", ",");
const part = (from, to, text) => '{"timestamps": {"from": "' + stamp(from) + '","to": "' + stamp(to) + '"},"offsets": {"from": ' + from + ',"to": ' + to + '},"text": "' + text + '"}';
const write = (parts) => fs.writeFileSync(of("-of") + ".json", Buffer.concat([Buffer.from('{\\n\\t"systeminfo": "AVX = 1",\\n\\t"model": {"type": "large"},\\n\\t"params": {"language": "' + of("-l") + '"},\\n\\t"result": {"language": "ko"},\\n\\t"transcription": ['), ...parts.map((text, i) => Buffer.concat([Buffer.from(i ? "," : ""), Buffer.isBuffer(text) ? text : Buffer.from(text)])), Buffer.from("]\\n}\\n")]));
const sounds = fs.readFileSync(${JSON.stringify(calls)}, "utf8").trim().split("\\n").length;
if (say === "hold" || say === "hold-second" && sounds > 1) setInterval(() => {}, 1000);
else if (say === "crash" || say === "crash-gpu" && !has("-ng")) process.kill(process.pid, "SIGKILL");
else if (say === "refuse") process.exit(10);
else if (say === "no-memory") process.exit(3);
else if (say === "nothing") process.exit(0);
else if (say === "garbage") fs.writeFileSync(of("-of") + ".json", "{\\"transcription\\": [{");
else if (say === "music") write([part(0, 4000, " [BLANK_AUDIO]"), part(4000, 9000, " (음악) ♪")]);
else if (say === "cut") write([part(0, 5000, " 우리는\\n이걸 내기로 했어요."), Buffer.concat([Buffer.from('{"offsets": {"from": 5000, "to": 9000}, "text": " 다음 회의는 금요'), Buffer.from("일").subarray(0, 2), Buffer.from('"}')])]);
else setTimeout(() => write([part(0, 5200, " 우리는 이 견본을 내기로 했어요."), part(5200, 6100, " 네."), part(9000, 40000, " We decided to ship it.")]), say === "slow" ? 700 : 0);
`);
  return { program, control, calls, starts: () => readFileSync(starts, "utf8").split("\n").filter(Boolean) };
}
