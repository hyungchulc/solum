import { runRetrievalBenchmark, type BenchmarkFormat, type BenchmarkMode } from "./retrievalBenchmark.js";

async function main() {
  const [format, file, ...rest] = process.argv.slice(2);
  if ((format !== "longmemeval" && format !== "locomo") || !file) throw new Error("Usage: node packages/core/dist/benchmarks/runRetrievalBenchmark.js longmemeval|locomo <local.json> [--mode=keyword|hybrid] [--limit=N]");
  let mode: BenchmarkMode | undefined, limit: number | undefined;
  for (const arg of rest) {
    if (arg === "--mode=keyword" || arg === "--mode=hybrid") {
      if (mode !== undefined) throw new Error("Duplicate mode.");
      mode = arg.slice(7) as BenchmarkMode;
    } else if (/^--limit=[1-9]\d*$/.test(arg)) {
      if (limit !== undefined) throw new Error("Duplicate limit.");
      limit = Number(arg.slice(8));
    } else throw new Error("Unknown option.");
  }
  const result = await runRetrievalBenchmark(file, format as BenchmarkFormat, { mode, limit });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
main().catch((error: unknown) => {
  // Do not print the input document or stack. Parser errors identify only fields/rows.
  process.stderr.write((error instanceof Error ? error.message : "Benchmark failed.") + "\n");
  process.exitCode = 1;
});
