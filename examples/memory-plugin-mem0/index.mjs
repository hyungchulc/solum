// Solum supplies the server details to its bundled adapter. A standalone copy reads server.json instead.
// See docs/memory-mem0.md for setup and what leaves the computer.
import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** The most that the server lists at once. It has no next page, so a list of this length may not be all there is. */
const LIMIT = 1000;
/** Memories without a page path of ours, such as those of other agents, are pages in this folder that Solum cannot change. */
const FOREIGN = /^mem0\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.md$/;
/** Many embedding models refuse an empty text. The digest in the metadata says that this one stands for it. */
const EMPTY = "(This page is empty.)";
const READ_MS = 9_000; // Solum gives up on a read after 10 seconds, and would not say why.
const CHECK_MS = 60_000; // Reads that belong to a write. Solum waits for those.
const WRITE_MS = 240_000; // The server embeds the page before it answers, which can take a small computer long.

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
/** Mem0 can list the memories of one run, but not those with a certain metadata. So each path is a run of its own. */
const runOf = (path) => `solum-${sha256(path).slice(0, 32)}`;

/** What went wrong, in words of ours: neither the address nor the key nor anything that the server sent gets into them. */
class ServerError extends Error {
  /** `over`: the server is certainly done with the request, so nothing of it can still be stored later. */
  constructor(message, over) {
    super(message);
    this.over = over;
  }
}

const NO_ANSWER = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH"]);
const MODEL_ERRORS = {
  provider_auth_failed: "The model behind the Mem0 server refused its key.",
  provider_rate_limited: "The model behind the Mem0 server has had too many requests. Try again later.",
  provider_timeout: "The model behind the Mem0 server took too long.",
  provider_unavailable: "The model behind the Mem0 server cannot be reached.",
  provider_bad_request: "The model behind the Mem0 server refused the text. The usual reason is a text that is too long for it.",
  datastore_unavailable: "The Mem0 server cannot reach its database.",
  vector_store_unavailable: "The Mem0 server cannot reach its vector store.",
  unknown: "The Mem0 server failed and gave no reason.",
};

async function settings() {
  let file;
  try {
    file = await open(join(fileURLToPath(new URL(".", import.meta.url)), "server.json"), "r");
  } catch (error) {
    throw new Error(error?.code === "ENOENT" ? "There is no server.json in the plugin's folder. The guide says what goes into it." : "server.json cannot be read.");
  }
  let text;
  try {
    // Windows has no such mode. The rules of the folder count there.
    if (process.platform !== "win32" && (await file.stat()).mode & 0o077) {
      throw new Error("Other users of this computer can open server.json, and the key is in it. Run: chmod 600 server.json");
    }
    text = await file.readFile("utf8");
  } finally {
    await file.close();
  }
  let read;
  try {
    read = JSON.parse(text);
  } catch {
    throw new TypeError("server.json is not valid JSON."); // The error of JSON.parse quotes the text, and so the key.
  }
  return read;
}

function checked(read) {
  const { address, key = "", user = "solum" } = read ?? {};
  // A header with other signs is refused with a message that quotes it.
  if (typeof key !== "string" || !/^[\x21-\x7e]*$/.test(key)) throw new TypeError('server.json: "key" has a sign in it that no key has.');
  if (typeof user !== "string" || !/^\S+$/.test(user)) throw new TypeError('server.json: "user" must be a name without spaces.');
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new TypeError('server.json: "address" must look like http://localhost:8888.');
  }
  if (url.username || url.password || url.search || url.hash) throw new TypeError('server.json: "address" must be an address alone. The key goes into "key".');
  const here = url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && here)) {
    throw new TypeError('server.json: "address" must begin with https://, or with http:// for a server on this computer. Otherwise the key and the pages could be read on the way.');
  }
  if (url.hostname === "api.mem0.ai") throw new TypeError("This plugin is for a Mem0 server of your own. The hosted Mem0 has another API.");
  return { base: url.href.replace(/\/+$/, ""), key, user };
}

const isForeign = (path) => typeof path === "string" && path.startsWith("mem0/");

function isPath(path) {
  return typeof path === "string" && path.endsWith(".md") && !isForeign(path) && !path.startsWith(".solum-meta/") &&
    !path.split("/").some((part) => !part || /^\.\.?$|[\\:\x00-\x1f]|[. ]$/.test(part));
}

function checkPath(path) {
  if (isForeign(path)) {
    throw new Error("Pages under mem0/ are memories that other programs keep in Mem0. Solum only shows them.");
  }
  if (!isPath(path)) throw new TypeError(`Not a page path: ${String(path)}`);
}

/** Only a memory in the run of its path counts, because that is where a read looks for it. */
const pathOf = (memory) => (isPath(memory.metadata?.solum_path) && memory.run_id === runOf(memory.metadata.solum_path) ? memory.metadata.solum_path : null);
const textOf = (memory) => (memory.memory === EMPTY && memory.metadata?.solum_sha256 === sha256("") ? "" : memory.memory);
const expired = (memory) => typeof memory.expiration_date === "string" && memory.expiration_date.slice(0, 10) < new Date().toISOString().slice(0, 10);
const byAge = (a, b) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0) || (a.id < b.id ? -1 : 1);

function asMemory(value) {
  if (typeof value?.id !== "string" || !FOREIGN.test(`mem0/${value.id}.md`) || typeof value.memory !== "string") {
    throw new ServerError("The Mem0 server sent a memory that this plugin does not understand.", true);
  }
  return value;
}

/** `theirs`: what is there now is not of this write, although our metadata is still on it. */
const theirs = (path) => Object.assign(new Error(`Another program changed ${path} at the same moment. Its text was left as it is.`), { theirs: true });

/** Whether `kept` is what is left of `sent` after a server cut it or tidied its spaces and letters. */
function isRestOf(sent, kept) {
  const bare = (text) => text.normalize("NFC").replace(/\s+/g, "");
  return typeof kept === "string" && bare(sent).startsWith(bare(kept));
}

/** @type {import("@solum/core").CreateMemoryStore} */
export default async function createStore({ server } = {}) {
  const { base, key, user } = checked(server ?? await settings());
  let current = false; // the server is known to be recent enough
  const failed = new Map(); // by path, the write that failed last and what it met
  let count; // about how many memories there are, only to know when to look

  async function request(method, path, { query, body, ms = READ_MS } = {}) {
    let status, answer;
    try {
      const response = await fetch(`${base}${path}${query ? `?${new URLSearchParams(query)}` : ""}`, {
        method,
        redirect: "manual", // the key and the page are for this address alone
        headers: { ...(key && { "X-API-Key": key }), ...(body && { "Content-Type": "application/json" }) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(ms),
      });
      status = response.status;
      const text = await response.text();
      try {
        answer = JSON.parse(text);
      } catch {
        // What to make of it depends on the status.
      }
    } catch (error) {
      if (error?.name === "TimeoutError") throw new ServerError(`The Mem0 server gave no answer for ${ms / 1000} seconds.`, false);
      const code = /^[A-Z_\d]+$/.test(error?.cause?.code) ? error.cause.code : "no reason given";
      if (NO_ANSWER.has(code)) throw new ServerError(`The Mem0 server cannot be reached (${code}).`, true);
      throw new ServerError(`The connection to the Mem0 server broke off (${code}).`, false);
    }
    if (status >= 200 && status < 300) {
      if (answer === undefined) throw new ServerError("What answers at this address is not a Mem0 server.", false);
      return answer;
    }
    if (status >= 300 && status < 400) throw new ServerError("The Mem0 server sends requests on to another address. This plugin does not follow, because the key is for this server alone. Put the final address into server.json.", true);
    if (status === 401 || status === 403) throw new ServerError("The Mem0 server refused the key in server.json.", true);
    // A 5xx without such a code is from something in front of the server, which may still be at work.
    const known = Object.hasOwn(MODEL_ERRORS, answer?.code) && MODEL_ERRORS[answer.code];
    throw Object.assign(new ServerError(known || `The Mem0 server answered with an error (${status}).`, !!known || status < 500), { status });
  }

  /** An older server ignores what it does not know: it would list only some memories, or store what a model makes of a page. */
  async function ready() {
    if (current) return;
    const api = await request("GET", "/openapi.json");
    const listed = api?.paths?.["/memories"]?.get?.parameters?.map?.((one) => one?.name) ?? [];
    const takes = (path, method, ...names) => {
      const ref = api?.paths?.[path]?.[method]?.requestBody?.content?.["application/json"]?.schema?.$ref;
      const fields = api?.components?.schemas?.[String(ref).split("/").at(-1)]?.properties ?? {};
      return names.every((name) => Object.hasOwn(fields, name));
    };
    if (!["user_id", "run_id", "top_k", "show_expired"].every((name) => listed.includes(name)) ||
      !takes("/memories", "post", "infer", "metadata") || !takes("/memories/{memory_id}", "put", "text", "metadata")) {
      throw new ServerError("This Mem0 server is too old for this plugin, or does not say what it can do. Update it.", true);
    }
    current = true;
  }

  async function memories(run, ms) {
    await ready();
    // Mem0 leaves expired memories out before it counts, so a list without them could be short without a word.
    const query = { user_id: user, ...(run && { run_id: run }), top_k: LIMIT, show_expired: true };
    const results = (await request("GET", "/memories", { query, ms }))?.results;
    if (!Array.isArray(results)) throw new ServerError("The Mem0 server sent a list that this plugin does not understand.", true);
    if (results.length >= LIMIT) {
      throw new ServerError(`Mem0 holds ${LIMIT} memories or more for this user, and its server lists no more than that. Some would be missing, so Solum shows none.`, true);
    }
    return results.map(asMemory);
  }

  /** The memories that carry this path, oldest first. More than one is a mistake: the oldest is the page. */
  const holders = async (path, ms) => (await memories(runOf(path), ms)).filter((memory) => pathOf(memory) === path).sort(byAge);

  async function byId(id, ms) {
    await ready();
    const memory = await request("GET", `/memories/${id}`, { ms }).catch((error) => {
      if (error.status === 404) return null;
      throw error;
    });
    return memory === null ? null : asMemory(memory);
  }

  async function find(path) {
    const id = typeof path === "string" && FOREIGN.exec(path)?.[1];
    if (!id) return isPath(path) ? (await holders(path))[0] ?? null : null;
    const memory = await byId(id);
    if (!memory || memory.user_id !== user) return null;
    const own = pathOf(memory);
    if (own) return (await holders(own))[0]?.id === id ? null : memory;
    return expired(memory) ? null : memory;
  }

  async function onlyHolder(path) {
    const found = await holders(path, CHECK_MS);
    if (found.length > 1) {
      throw new Error(`Several memories in Mem0 have the path ${path}. The first is the page, the others are under mem0/. Delete those that you do not want in Mem0, then try again: ${found.map(({ id }) => id).join(", ")}`);
    }
    return found[0];
  }

  /**
   * The memory that a change of this path is about. After a write that failed, Solum puts back the text from before it. That
   * must not go over what another program has stored there meanwhile, which may be why the write failed.
   */
  async function target(path, wanted) {
    const found = await onlyHolder(path), last = failed.get(path);
    failed.delete(path);
    if (last && found && textOf(found) !== wanted && (!last.mark || found.metadata.solum_write !== last.mark) && !(found.id === last.old?.id && found.memory === last.old.memory)) {
      throw theirs(path);
    }
    return found;
  }

  /** Runs a request that changes something. An error is returned, because what was stored has to be looked at either way. */
  const attempt = (...call) => request(...call).then(() => undefined, (error) => error);

  /** The memory that this very write has left, or none. */
  async function leftBy(mark, path, failure) {
    for (const wait of failure?.over ? [0] : [0, 1_000, 2_000]) {
      await sleep(wait);
      let all;
      try {
        all = await holders(path, CHECK_MS);
      } catch (error) {
        throw new Error(`It is not known whether Mem0 stored ${path}. Look at the page before you write it again. ${(failure ?? error).message}`);
      }
      const mine = all.filter((memory) => memory.metadata.solum_write === mark);
      if (mine.length) return { mine, others: all.length - mine.length };
    }
    if (failure && !failure.over) throw new Error(`It is not known whether Mem0 still stores ${path}. Look at the page before you write it again. ${failure.message}`);
    throw new Error(`Mem0 did not store ${path}. ${failure?.message ?? "It said that it did, but the page is not there, or another program has changed it at the same moment."}`);
  }

  async function create(path, content, body) {
    // One more must still leave a list that is known to be complete.
    if (count === undefined || count > LIMIT - 100) count = (await memories(undefined, CHECK_MS)).length;
    if (count + 1 >= LIMIT) throw new Error(`Mem0 holds ${count} memories for this user, and Solum could not list more. ${path} was not stored.`);
    const failure = await attempt("POST", "/memories", {
      ms: WRITE_MS,
      body: { messages: [{ role: "user", content: body.text }], user_id: user, run_id: runOf(path), metadata: body.metadata, infer: false },
    });
    const { mine, others } = await leftBy(body.metadata.solum_write, path, failure);
    if (mine.length === 1 && !others && textOf(mine[0]) === content) {
      count++;
      return;
    }
    // Not the page, so it goes again. Two that create the same page at once both give way, and neither says that it was stored.
    for (const { id } of mine) await attempt("DELETE", `/memories/${id}`, { ms: WRITE_MS });
    const why = others ? "Another program stored a page there at the same moment." : "The server did not keep the text exactly as it was.";
    const gone = await holders(path, CHECK_MS).then((all) => !all.some(({ id }) => mine.some((one) => one.id === id)), () => false);
    throw new Error(gone ? `Mem0 did not store ${path}. ${why}` : `${why} What it kept for ${path} could not be deleted again. Delete it in Mem0: ${mine.map(({ id }) => id).join(", ")}`);
  }

  async function replace(path, content, body, old) {
    const failure = await attempt("PUT", `/memories/${old.id}`, { ms: WRITE_MS, body });
    const { mine: [memory] } = await leftBy(body.metadata.solum_write, path, failure);
    if (textOf(memory) === content) return;
    // Another agent that changes the text leaves our metadata as it is. What it wrote is not ours to undo.
    if (!isRestOf(body.text, memory.memory)) throw theirs(path);
    const metadata = { solum_path: path, solum_sha256: old.metadata.solum_sha256 ?? sha256(old.memory), solum_write: body.metadata.solum_write };
    await attempt("PUT", `/memories/${old.id}`, { ms: WRITE_MS, body: { text: old.memory, metadata } });
    const back = await byId(old.id, CHECK_MS).then((now) => now?.memory === old.memory, () => false);
    throw new Error(`The Mem0 server did not keep the text of ${path} exactly as it was. ${back ? "The page is as it was before." : "The page could not be put back either, so what is in Mem0 now is damaged."}`);
  }

  return {
    async list() {
      const seen = new Set();
      const all = (await memories()).sort(byAge);
      count = all.length;
      return all.flatMap((memory) => {
        const path = pathOf(memory);
        if (path && !seen.has(path)) return seen.add(path) && path;
        // One of ours that expired is still a page. Another agent's is not, as in Mem0 itself.
        return path || !expired(memory) ? `mem0/${memory.id}.md` : [];
      });
    },
    async read(path) {
      const memory = await find(path);
      return memory && textOf(memory);
    },
    async write(path, content) {
      if (isForeign(path) && (await this.read(path)) === content) return; // Solum puts it back after it was refused a change
      checkPath(path);
      const old = await target(path, content);
      if (old && textOf(old) === content) return;
      const metadata = { solum_path: path, solum_sha256: sha256(content), solum_write: randomUUID() };
      const body = { text: content || EMPTY, metadata };
      try {
        await (old ? replace(path, content, body, old) : create(path, content, body));
      } catch (error) {
        failed.set(path, { mark: error.theirs ? undefined : metadata.solum_write, old });
        throw error;
      }
    },
    async remove(path) {
      if (isForeign(path) && !(await find(path))) return;
      checkPath(path);
      const old = await target(path);
      if (!old) return;
      const failure = await attempt("DELETE", `/memories/${old.id}`, { ms: WRITE_MS });
      const left = await byId(old.id, CHECK_MS).catch(() => undefined);
      if (left === null) return;
      if (left && (!failure || failure.over)) throw new Error(`Mem0 did not delete ${path}. ${failure?.message ?? ""}`.trim());
      throw new Error(`It is not known whether Mem0 deleted ${path}. ${failure?.message ?? ""}`.trim());
    },
    /** By meaning, with Mem0's own search. So the words of the search go to its embedding model too. */
    async search(query, { limit }) {
      if (!query.trim()) return [];
      await ready();
      const results = (await request("POST", "/search", { body: { query, filters: { user_id: user }, top_k: limit } }))?.results;
      if (!Array.isArray(results)) throw new ServerError("The Mem0 server sent a list that this plugin does not understand.", true);
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = new Map();
      for (const memory of results.map(asMemory)) {
        const path = pathOf(memory) ?? `mem0/${memory.id}.md`;
        const line = textOf(memory).split(/\r?\n/).findIndex((text) => words.some((word) => text.toLowerCase().includes(word))) + 1 || 1;
        if (!hits.has(path)) hits.set(path, { path, score: Number(memory.score) || 0, line });
      }
      return [...hits.values()].slice(0, limit);
    },
    async updatedAt(path) {
      const memory = await find(path);
      return memory?.updated_at ?? memory?.created_at ?? undefined;
    },
  };
}
