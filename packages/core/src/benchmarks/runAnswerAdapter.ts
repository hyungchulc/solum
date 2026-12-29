import { runAnswerAdapter } from "./answerAdapter.js";

const USAGE = "Usage: node packages/core/dist/benchmarks/runAnswerAdapter.js <requests.json> <private-checkpoint-directory> --allow-exec --adapter=/absolute/path --model=<model and settings label> [--timeout-ms=N]";
async function main() {
  const [bundle, checkpoint, ...args] = process.argv.slice(2);
  if (!bundle || !checkpoint || bundle.startsWith("--") || checkpoint.startsWith("--")) throw new Error(USAGE);
  const flags = new Map<string, string>();
  for (const arg of args) {
    const at = arg.indexOf("=");
    const key = at < 0 ? arg : arg.slice(0, at), value = at < 0 ? "" : arg.slice(at + 1);
    if (flags.has(key) || !["--allow-exec", "--adapter", "--model", "--timeout-ms"].includes(key) ||
        (key === "--allow-exec" ? at !== -1 : !value)) throw new Error(USAGE);
    flags.set(key, value);
  }
  const timeout = flags.get("--timeout-ms") ?? "120000";
  if (!flags.has("--allow-exec") || !flags.has("--adapter") || !flags.has("--model") || !/^[1-9][0-9]*$/.test(timeout)) throw new Error(USAGE);
  const result = await runAnswerAdapter(bundle, checkpoint, {adapter: flags.get("--adapter")!, model: flags.get("--model")!, timeoutMs: Number(timeout)});
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : "Answer adapter failed.") + "\n");
  process.exitCode = 1;
});
