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
- This is a retrieval-only prerequisite. Automatic scheduling, full-corpus evaluation, longer history browsing and apples-to-apples baselines are separate work. Do not present a synthetic smoke run, a small prefix (`--limit`), or an oracle run as the published benchmark result.

## Paired offline answer diagnostic (LongMemEval only)

This developer protocol prepares three requests per question: actual Memory Forest top-5 excerpts (same deterministic retrieval implementation as the runner), annotated evidence-session text only (derived from the same supplied corpus, not a separate download), and no context. Every request uses the same instructions, question and `question_date`, and the same serialized context character cap. Context follows original corpus occurrence order in both conditions; use the included dates, not array positions, to interpret chronology. The oracle is diagnostic, not a retrieval score. The bundle orders requests by deterministic integrity IDs. IDs encode the question ordinal and condition in a hash; these are **not secret or cryptographic blinding** and the condition can be inferred if the caller sends the ID or related metadata. Each request separates the local `id` from its model-facing `modelInput`. The latter has only instructions, question, question date and the supplied context, not upstream IDs, `has_answer`, evidence annotations or gold references (session text can naturally contain answers). A model can still infer that context is empty or different; this is a paired diagnostic, not a formally blinded experiment.

```sh
pnpm build
node packages/core/dist/benchmarks/runAnswerDiagnostic.js prepare /path/to/longmemeval_s_cleaned.json --limit=4 > requests.json
# Manually prepare responses locally using the same fixed model/prompt/settings for every request.
node packages/core/dist/benchmarks/runAnswerDiagnostic.js grade /path/to/longmemeval_s_cleaned.json responses.json --limit=4
```

Neither command invokes a model, reads personal workspace memory, or downloads data. The first prints only the diagnostic bundle (which **contains excerpts of the dataset**); do not send the underlying dataset, gold answers or evidence labels to the answering system. For each request the local runner must pass **only `request.modelInput`** to the answering model, in a new independent conversation with no shared history, previous answers, benchmark name, conditions, request ID, dataset hash, options or other requests. Preserve that input as-is and use the same model/settings for every request. The runner attaches `request.id` to the model’s answer locally after it finishes; never ask the model to echo or infer the ID. The CLI does not enforce this outside the local bundle. The protocol records a caller-supplied model label, not independent proof of model identity. The second recomputes the deterministic requests and refuses missing/duplicate/unknown request fingerprints or a mismatched dataset byte hash/schema. Example response document (one response for every request; use the actual hash and IDs from the bundle):

```json
{
  "schemaVersion": 1,
  "datasetSha256": "<bundle hash>",
  "model": "<fixed model and settings label>",
  "responses": [
    {"id":"<request ID>","answer":"example answer","abstained":false,"citations":["S000001"]},
    {"id":"<another request ID>","answer":"","abstained":true,"citations":[]}
  ]
}
```

Both commands accept the same options: `--limit=N` (1–500, default 10), `--mode=keyword|hybrid` (default hybrid), `--max-context-chars=N` (128–100000, default 12000). The cap is the length of the serialized context array including date, source and escaping, **not** a model-token budget. The context can be truncated or omitted; the report counts affected questions. Retrieval excerpts need not contain every relevant fact even when the annotated source session ID is present.

The aggregate report separates:

- strict exact match after Unicode NFKC, whitespace and case normalization, with a string reference or explicitly supplied array of accepted aliases (not an official LLM judge or semantic paraphrase score);
- explicit abstention correctness for `_abs` questions, retained even though retrieval scoring excludes them;
- all annotated evidence **session IDs** present in the supplied context, all full evidence sessions present, all annotated sessions cited using only identifiers actually supplied, and unknown-citation counts. Session presence/citation coverage is not semantic verification that a specific claim is supported;
- paired answerable counts for oracle-correct/retrieved-wrong, both wrong, and no-context correct. A correct no-context answer is not grounded, and an excerpt can miss crucial evidence from the correct session. Use these counts to choose between retrieval, context selection, and answer-generation improvements.

The reference answers and evidence mapping remain local to the grading closure, not in the bundle. Output includes aggregate counts by category and condition (no answer text or per-case gold IDs). This initial protocol does not score LoCoMo answers, invoke providers, record results in Scheduler, or claim official benchmark accuracy.

### Explicit local adapter runner (developer use, POSIX)

Instead of manually attaching response IDs, one may opt in to running a **trusted, local executable adapter**. This runner is not installed as an app or scheduler job, does not load the dataset directly, does not select a provider and never calls a model API itself.

```sh
# Keep redirected responses private as well.
umask 077
# Requires a prepared requests.json and an independently supplied executable adapter.
# This explicit flag allows executing the adapter, not proof that it is offline.
node packages/core/dist/benchmarks/runAnswerAdapter.js requests.json /path/to/new-private-checkpoint \
  --allow-exec --adapter=/absolute/path/to/adapter \
  --model='model version, settings, fixed seed if supported' --timeout-ms=120000 > responses.json
node packages/core/dist/benchmarks/runAnswerDiagnostic.js grade /path/to/longmemeval_s_cleaned.json responses.json --limit=4
```

The adapter must be a regular executable file (up to 16 MiB, no symlink). It is copied from a bounded local snapshot into a new private temporary directory **for each request**. Use a self-contained executable or a wrapper with an absolute interpreter/dependency path; it runs without command arguments or shell interpolation, inherited environment, or user HOME/PATH. Stdin is the JSON `modelInput` object from precisely one request, with no ID, dataset hash, options, gold reference, or surrounding bundle. The adapter must write exactly one UTF-8 JSON object to stdout, with `answer`, `abstained`, and `citations` as above, **without** any request ID. Its stderr is not copied into the report. The runner attaches the original local ID. POSIX (macOS/Linux) only in this slice.

**A process is not a sandbox.** Use only an adapter you wrote or trust and whose local/offline configuration you have independently verified. It may still access other files, call a service, spawn children, or ignore conversation-isolation rules. The runner neither grants API credentials nor enforces network denial or data access restrictions. Do not use a provider requiring paid or remote execution unless separately authorized and the benchmark license permits it; no provider was used or configured by this feature. The model/settings label and adapter byte hash are local provenance, not proof of which model or model configuration the executable actually used. Any model adapter must create an independent conversation per invocation.

The checkpoint is a dedicated private directory (0700) bound to the exact prepared bundle bytes, dataset hash, adapter bytes, model/settings label and timeout. Each request has a durable pending marker written before execution and a separate validated completed response. A completed request is skipped on restart. An attempt without a valid completed response (including timeout, invalid response or failed exit) is **uncertain** and stops the run before another attempt; no automatic retry, fallback or replay. A lock prevents concurrent runs. A forced stop can leave that lock behind; remove it manually only after verifying the old runner and its adapter processes are no longer active. An interrupted pending attempt will still refuse to resume; use a fresh explicitly chosen run if you need to repeat it, rather than deleting markers. Completed responses are validated against the request and manifest before reuse. This preserves the process-crash boundary, not a claim of atomicity under OS/power failure or protection against a malicious adapter or another process with the same user's rights.

The checkpoint contains locally generated responses and IDs but no copied source dataset or prompts. Keep it private. A successful run emits a complete grade-compatible response file (up to the existing 8 MiB grading limit); choose a smaller bundle if needed. Adapter output is bounded (1 MiB per request) and times out after 120 seconds by default (maximum 300 seconds). Re-running the identical completed checkpoint does not invoke the adapter, and it emits the same response document. To compare independent repetitions, supply a **new** checkpoint and the same fixed adapter/model/settings. This does not claim a real model is deterministic.

Only synthetic local adapters and disposable fixture data are used in the tests.
