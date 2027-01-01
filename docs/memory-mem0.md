# Mem0 as the memory

[`examples/memory-plugin-mem0`](../examples/memory-plugin-mem0) is a [memory plugin](memory-plugins.md) that keeps the pages of Solum on a [Mem0](https://docs.mem0.ai/open-source/overview) server that you run yourself. Every page is one memory there. What other agents have saved in the same Mem0 shows up in Solum as pages that it only reads.

**Nobody has tried it with a real server yet.** It was built from Mem0's public documentation and source, and tested against a stand-in that behaves as those describe. [What that means](#what-is-known-and-what-is-not) is below. Try it with a server and pages that you can do without.

## What leaves this computer

Mem0 sends every text it stores, and every search, to an embedding model. **The default of its server is a model of OpenAI, so your pages and the words of your searches leave this computer, even when the server runs on it.** They stay here only when both the server and its embedding model run here. Which one it uses is a setting of the server, and Solum cannot see it.

A server on another computer gets the pages too, and whoever runs it can read them. That is even more so with the hosted Mem0 Platform, where Mem0 runs the server, the database and the models. This plugin does not work with the Platform.

The plugin itself never asks Mem0 to turn a page into facts, so the server's language model does not get it for that.

## Connect from Solum

1. Run a [self-hosted Mem0 server](https://docs.mem0.ai/open-source/setup). Check its embedding model, costs and retention settings. For the first test, use a disposable user ID and sample pages.
2. In **Connections → Memory**, choose **Connect** beside **Mem0**. Setup and Settings → Memory also have this option. Enter the address, Mem0 user ID and server API key if required. Remote servers require HTTPS. HTTP works only on the same computer.
3. Review what is sent and check the consent box. Choose **Connect Mem0**. If a memory is already connected, review the change, check the box and choose **Replace memory**. In Setup, finish the wizard to apply your choice.
4. Solum checks the server API and lists pages under the supplied user ID. Mem0 becomes the only connected memory. Existing notes and pending changes stay in the previous memory. Home search has its own permission in Settings → Memory.

Solum keeps the server details and key together in its workspace credential store. The plugin registry has only an opaque identifier. You do not need to download a plugin or edit a configuration file. To change servers, switch to another memory first. In Connections open **Manage** beside Mem0, disconnect it, then connect again. Disconnecting removes the local credential and leaves server data in place. Reconnecting starts a separate local approval history so an earlier proposal cannot be applied on a different server.

## Optional setup for a separate plugin copy

You can still run a copy of the [example plugin](../examples/memory-plugin-mem0) to develop or check it. A separate copy and the included adapter use the same plugin ID, so disconnect one before adding the other.

1. Run a Mem0 server ([setup](https://docs.mem0.ai/open-source/setup)) and make a key for Solum in its dashboard.
2. Copy the folder `examples/memory-plugin-mem0` to a place of your own.
3. In the copy, make the file `server.json` for you alone:

   ```sh
   cd /path/to/your/copy
   (umask 077; touch server.json)
   ```

   Then put this into it with an editor, so that the key is not in the history of your shell:

   ```json
   { "address": "http://localhost:8888", "key": "m0sk_...", "user": "solum" }
   ```

4. [Check](memory-plugins.md#check-it) the copy. The check writes and deletes pages, so give it a `user` of its own in `server.json`, one that has no memories, and set the real one afterwards.
5. [Add it and confirm the connection](memory-plugins.md#use-it). Its kind is `custom:mem0`.

| In `server.json` | What it is |
|---|---|
| `address` | Must begin with `https://`. `http://` is fine only for `localhost` and other addresses of this computer |
| `key` | Sent in the header `X-API-Key`. Leave it out for a server that runs without sign-in |
| `user` | The `user_id` in Mem0, `solum` if it is left out. To see what your other agents save, use the one that they use |

The plugin refuses a `server.json` that others on this computer can open (`chmod 600 server.json`; not checked on Windows). Neither the key nor the address is in its error messages, and Solum does not store them. The plugin follows no redirect, so the key does not go to another server. After you change the file, add the plugin again and restart the agents that are connected.

## How pages are kept

- **Exactly as written.** A page is stored with `infer: false`, which is Mem0's way to keep a text verbatim. After every write the plugin reads the page back. If the server has cut or changed it, the write fails, and what was there before is put back.
- **The path** is in the metadata as `solum_path`, with a digest of the text (`solum_sha256`) and a mark of the write (`solum_write`). Each path also has a `run_id` of its own, because the server can list the memories of a run but not those with a certain path. So the Mem0 dashboard shows a run for each page.
- **Memories without a path** are pages named `mem0/<id>.md`. Solum shows and finds them, and refuses to change or remove them. Those that have expired in Mem0 are left out.
- **A page that another agent changes in Mem0** reads as what it says now. A proposal in Solum that was written against the old text goes stale, as with any other memory.
- **Two memories with the same path** can be there after a crash or when another program copies one. The oldest is the page, and the others show up under `mem0/`. Solum changes and removes none of them until you have deleted the extra ones in Mem0.
- **An empty page** is stored as `(This page is empty.)`, because OpenAI's models refuse an empty text. It reads as empty in Solum.
- **Search** is Mem0's own, by meaning, and replaces the search settings of Solum.

## Limits

- **Long pages.** The server embeds a page as a whole. OpenAI's models take 8192 tokens at most, and other models can take less. A page that is too long is refused, Solum says so, and the old text stays. The plugin does not split pages.
- **Fewer than 1000 memories for each user**, those of other agents included. The server lists no more than 1000 and has no next page. Solum adds no page beyond 999. When other agents fill it up further, listing fails with that reason instead of showing only some of the pages.
- **A connection that breaks in the middle of a write.** The plugin waits up to 4 minutes for the answer, and then looks whether the page is there. If it cannot tell, it says that it is not known. The server may still store the page after that, so look at it before you write it again.
- **Two programs at the same moment.** Mem0 has no way to change a memory only if it is still the same. The plugin notices most of these cases, fails and leaves the other text alone, but a change in the moment between its last look and its write is overwritten. Mem0 keeps a history of each memory.
- **Mem0 has to run when the plugin is loaded**, so also when Solum starts. Otherwise Solum says that this memory is not available, writes nothing, and tries again every half minute while it is used.
- **Slow with many pages.** Each page is a request, and the server checks a key made in its dashboard with bcrypt, which is slow on purpose. A list or a search is one request, but the timeline of the memory and an export read every page.

## What is known, and what is not

Read on 29 December 2026. The source is that of the `main` branch as the web showed it then, in copies from October to December 2026, and it can have changed since.

| What | From |
|---|---|
| The endpoints without `/v1`, `X-API-Key`, open `/openapi.json`, port 8888 | [REST API](https://docs.mem0.ai/open-source/features/rest-api), [setup](https://docs.mem0.ai/open-source/setup) |
| `infer: false` stores the text exactly as given, and duplicates are possible | [Memory operations](https://docs.mem0.ai/core-concepts/memory-operations) |
| `infer` and `metadata` in `POST /memories`, `text` and `metadata` in `PUT`, `top_k` up to 1000, no paging, the default OpenAI embedding model | [`server/main.py`](https://github.com/mem0ai/mem0/blob/main/server/main.py) |
| A list has 20 memories unless asked for more and leaves out expired ones. An update merges the metadata and keeps `run_id`. A missing memory reads as `null` | [`mem0/memory/main.py`](https://github.com/mem0ai/mem0/blob/main/mem0/memory/main.py) |
| Errors of the model behind it are a 502 with a `code` | [`server/errors.py`](https://github.com/mem0ai/mem0/blob/main/server/errors.py) |
| Keys are checked with bcrypt | [`server/auth.py`](https://github.com/mem0ai/mem0/blob/main/server/auth.py) |
| Text and metadata change together, and a list has no order | [`pgvector.py`](https://github.com/mem0ai/mem0/blob/main/mem0/vector_stores/pgvector.py), the default store of the server |
| 8192 tokens at most, and no empty text | [OpenAI embeddings](https://developers.openai.com/api/reference/resources/embeddings/methods/create) |

Not tried by anyone: all of the above against a running server, any vector store other than the default, any embedding model, what a local model does with a text that is too long, how long a write takes, and how good the search is. The plugin asks the server for its `/openapi.json` first and refuses one that does not know the fields it needs, since an older server would ignore them without a word.

**The hosted Mem0 Platform is another API.** It lists with `POST /v3/memories/` in pages of up to 200, takes the key as `Authorization: Token`, and changes a memory with `PUT /v1/memories/{id}/` ([list](https://docs.mem0.ai/api-reference/memory/get-memories), [add](https://docs.mem0.ai/api-reference/memory/add-memories), [update](https://docs.mem0.ai/api-reference/memory/update-memory), read on 29 December 2026). It also has `infer: false`. Its documentation does not say whether an update keeps the rest of the metadata, on which this plugin depends. An adapter for it would be one of its own.

## Why not Honcho or Zep

Both keep conversations and what they learn from them. A page of Solum has to be replaced and then read back exactly, under the same path. From their public documentation, read on 29 December 2026:

- **Honcho** stores messages in sessions. Its [update of a message](https://honcho.dev/docs/v3/api-reference/endpoint/messages/update-message) takes only metadata, and its [list of endpoints](https://honcho.dev/docs/llms.txt) has none that deletes a single message, only a whole session. So a page could be neither replaced nor removed.
- **Zep** stores episodes and builds a graph of facts from them. An episode is [kept verbatim](https://help.getzep.com/episodes) and can be read by id, and [deleted](https://help.getzep.com/v4/sdk-reference/graph/episode/delete) some time after the request, but its [update](https://help.getzep.com/v4/sdk-reference/graph/episode/update) takes only metadata, and one holds [10,000 characters](https://help.getzep.com/adding-data-to-the-graph) at most. A replaced page would have to be a new episode, and these pages do not say what becomes of the facts from the old one. The self-hosted Community Edition is [no longer supported](https://help.getzep.com/ce-deprecation-notice), so pages would go to Zep's cloud.

Both would fit better as a source that Solum only searches. The plugin contract has no such thing today: every store must be able to write. That is the gap, and it stays open until someone needs it.
