# Official APIs for a key of the user's own

What Solum relies on when it asks OpenAI, Anthropic, xAI or Google with a key of the user's own (#516). Read on 2026-12-30 in the public documentation of each company. **No request was sent to any of them for it**, so what stands here is what they write, and the tests use a server of this computer in their place. The row on images was read on 2026-12-31 in the same list pages and in the vision page of Anthropic and the image understanding page of xAI.

| | OpenAI | Anthropic | xAI | Google (Gemini) |
| --- | --- | --- | --- | --- |
| **Address** | `https://api.openai.com` | `https://api.anthropic.com` | `https://api.grok.com` [1] | `https://generativelanguage.googleapis.com` |
| **Key in** | `Authorization: Bearer` | `x-api-key`, with `anthropic-version: 2026-10-21` [2] | `Authorization: Bearer` | `x-goog-api-key` |
| **List of models** | `GET /v1/models`: ids only | `GET /v1/models`, in pages: name, longest answer, levels [3] | `GET /v1/language-models`: levels, what goes in and out [4] | `GET /v1beta/models`, in pages: name, what it can do, whether it thinks [5] |
| **A question** | `POST /v1/responses`, `stream: true` [6] | `POST /v1/messages`, `stream: true` [7] | `POST /v1/responses`, `stream: true` [8] | `POST /v1beta/models/<model>:streamGenerateContent?alt=sse` [9] |
| **It ends with** | `response.completed`, `.incomplete` or `.failed` | `stop_reason` in `message_delta` | As OpenAI | `finishReason` |
| **Level of thinking** | `reasoning.effort` | `output_config.effort` [10] | `reasoning.effort` [11] | `generationConfig.thinkingConfig.thinkingLevel` [12] |
| **Tokens** | `usage` | `usage`, the later numbers are of the whole message | `usage` | `usageMetadata`; what it thinks is counted apart |
| **Cost** | Not reported | Not reported | `cost_in_usd_ticks`, 10^10 to the dollar [13] | Not reported |
| **When to try again** | `retry-after-ms`, `retry-after` [14] | `retry-after`, not on every 429 [15] | `retry-after` when it is there | `retryDelay` in the error |
| **Not to store it** | `store: false` | No switch | `store: false` | `store: false`, which switches off logs of the project |
| **An image** | Not said in the list | The list's `capabilities.image_input.supported === true`; `image` block (base64 JPEG) before the text [16] | The list's `input_modalities` includes `image`; `input_image` with a `data:image/jpeg;base64,…` URL [17] | Not said in the list |

## What follows from it

- **Levels** go out only where the company names them for that model. Anthropic and xAI do so in the list. OpenAI and Google do so only on their pages, so their models stand in a list in `apiProviders.ts` (`OPENAI_LEVELS`, `GEMINI_LEVELS`), only with low, medium and high. Any other model of theirs decides itself, also Gemini 2.5, which has a budget in tokens instead.
- **What writes no text** is left out by its name at OpenAI (`NO_TEXT`), because that list says nothing else. One that is missed is refused by the company.
- **An image** (#520) goes only to a model whose company's own list says it takes one: Anthropic's `capabilities.image_input.supported === true` and xAI's `input_modalities` including `image`. OpenAI's and Google's lists do not say it, so their models are not given a picture. Claude's Messages API takes an `image` content block with a base64 source, and Claude works best with the image before the text; xAI's Responses API takes an `input_image` with an `image_url` data URL.
- **A used-up credit** is told apart from a rate limit by the codes of [the page of OpenAI](https://developers.openai.com/api/docs/guides/error-codes) and by the words of the others. It has no time at which it ends.
- **An answer without its last event** counts as broken off, also when the connection was closed in good order.

## Not certain

- [1] `docs.x.ai` leads to `docs.grok.com`, and every example there uses `api.grok.com`. Older texts elsewhere name `api.x.ai`. The notes of xAI do not mention the change.
- xAI documents `store` and the names of its events only as those of the Responses API in general. It has not been tried.
- Google calls `generateContent` "legacy" next to its new Interactions API, without a date for its end.
- That the tokens of thinking are not in `candidatesTokenCount` follows from how Google describes the total, and is not said outright.

[1]: https://docs.grok.com/developers/quickstart
[2]: https://platform.claude.com/docs/en/api/versioning
[3]: https://platform.claude.com/docs/en/api/models/list
[4]: https://docs.grok.com/developers/rest-api-reference/inference/models
[5]: https://ai.google.dev/api/models
[6]: https://developers.openai.com/api/reference/resources/responses/streaming-events/
[7]: https://platform.claude.com/docs/en/build-with-claude/streaming
[8]: https://docs.grok.com/developers/rest-api-reference/inference/responses
[9]: https://ai.google.dev/api/generate-content
[10]: https://platform.claude.com/docs/en/build-with-claude/effort
[11]: https://docs.grok.com/developers/model-capabilities/text/reasoning
[12]: https://ai.google.dev/gemini-api/docs/generate-content/thinking
[13]: https://docs.grok.com/developers/cost-tracking
[14]: https://developers.openai.com/api/docs/guides/rate-limits
[15]: https://platform.claude.com/docs/en/api/rate-limits
[16]: https://platform.claude.com/docs/en/build-with-claude/vision
[17]: https://docs.grok.com/developers/model-capabilities/images/understanding

## Embeddings, for the search by meaning (#951)

OpenAI's own embeddings endpoint, read on 2026-12-30 from `https://developers.openai.com/api/reference/resources/embeddings` (not called by any test: the tests use a server of this computer in its place):

- `POST /v1/embeddings`, `Authorization: Bearer <key>`, body `{ model, input: string[] | string, encoding_format: "float" }`.
- Answer: `{ object: "list", data: [{ object: "embedding", index, embedding: number[] }], model, usage: { prompt_tokens, total_tokens } }`. The `index` says which text each vector belongs to; they can come in another order.
- The price list Solum shows in the estimate (and keeps with its date, `EMBEDDING_PRICE_DATE`): `text-embedding-3-small` $0.02 and `text-embedding-3-large` $0.13 per million tokens. A new price gets a new date and a new agreement.
- The address is fixed in `meaningSearch.ts` like the chat APIs; neither a setting nor an environment variable leads the key elsewhere. The same key store as #516 is used (first ready OpenAI key, or the named one when only that is ready), and the key never appears in a body or an address.
