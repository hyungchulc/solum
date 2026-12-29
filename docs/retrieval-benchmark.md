# Offline retrieval benchmark (#167)

This developer CLI evaluates Solum's built-in Markdown Memory Forest adapter on fixed, locally supplied datasets. It does not measure a live Agent Memory Forest installation or the user's workspace.

## Run

Build the workspace, then run from the repository root:

```sh
pnpm build
node packages/core/dist/benchmarks/runRetrievalBenchmark.js longmemeval /path/to/longmemeval_s_cleaned.json --limit=10
node packages/core/dist/benchmarks/runRetrievalBenchmark.js longmemeval /path/to/longmemeval_s_cleaned.json --mode=keyword
```

`longmemeval` accepts the documented JSON-array format from [LongMemEval](https://github.com/xiaowu0162/LongMemEval). The [cleaned dataset card](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned) identifies its license as MIT. Use the S variant; the CLI bounds input at 512 MiB (M is larger). Oracle contains only the evidence sessions and must not be compared to S as though retrieval had the same distractors. No dataset is downloaded or committed.

`locomo` accepts the text conversation and QA structure of [LoCoMo](https://github.com/snap-research/locomo). Its [license](https://github.com/snap-research/locomo/blob/main/LICENSE.txt) is CC BY-NC 4.0; do not download or use the upstream data for commercial/product evaluation without appropriate permission. The repository's tests use original synthetic examples of both formats, not excerpts of either dataset. Images, image URLs, generated observations, captions and summaries are intentionally unused.

## Record a manual report in Solum (optional)

The command normally prints JSON and creates no records in any Solum workspace. To save its aggregate retrieval scores to an **existing** workspace, explicitly add its absolute path:

```sh
node packages/core/dist/benchmarks/runRetrievalBenchmark.js longmemeval /path/to/longmemeval_s_cleaned.json --limit=10 --record-workspace=/path/to/existing/solum-workspace
```

This writes one manual `benchmark_eval` row in the existing `scheduler_runs` table, using the workspace's restore lock and refusing a pending restore. It neither creates a workspace nor registers a scheduled job. Only fixed aggregate metrics, dataset hash/format, available/evaluated counts and retrieval configuration are retained; no source filename, source text, answer, question or arbitrary category label is stored. Full JSON with per-category aggregates remains on stdout. The Scheduler page's separate Offline retrieval benchmark section shows reports among the most recent 50 scheduler runs after refresh; missing evidence scores show a dash, not 0%. Compare only matching hashes, retrieval settings and evaluated counts. It never contributes to personal-memory evaluation scores.

## How to interpret

- Each eligible question creates a new disposable directory and one dated Markdown page per session. The same built-in Memory Forest search implementation runs on those pages. The query is the original question. Repeated session IDs in LongMemEval are retained as separate dated occurrences, but count only once as recovered evidence. Session identifiers and gold answer/evidence labels are never included in page text or filenames. LoCoMo annotations map dialog IDs to their containing session, with duplicate evidence sessions counted once.
- The fixed default is hybrid with Solum's default weighting and reranking, but no embedding callback. This measures the deterministic local keyword/hierarchy fallback, not semantic-vector performance. Keyword is also available. There is no model invocation, answer generation, network request, or use of the actual workspace. Temporary files are removed on normal completion and caught errors; forced termination can leave scratch data under the system temporary folder.
- JSON output has a versioned schema, SHA-256 of the exact dataset bytes, evaluated and available question counts, explicit configuration, and per-category metrics. Hit@1/3/5 means at least one annotated evidence session was recovered, recall@5 is the mean fraction of annotated sessions retrieved, allEvidence@5 requires every evidence session to be retrieved, and MRR@5 is mean reciprocal rank of the first evidence session. Values are proportions, not percentages. Only questions with annotated evidence, excluding abstention questions, enter retrieval denominators. Abstention/unannotated counts are reported separately; their answer accuracy is **not** measured. Empty denominators are null. Search latency p50 excludes page construction and is not deterministic.
- This is a retrieval-only prerequisite. Opt-in answer scoring, automatic scheduling, full-corpus evaluation, longer history browsing and apples-to-apples baselines are separate work. Do not present a synthetic smoke run, a small prefix (`--limit`), or an oracle run as the published benchmark result.
