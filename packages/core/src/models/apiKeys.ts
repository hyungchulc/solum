import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { reasonOf, told } from "../texts.js";
import type { ModelProviderInfo } from "../types.js";
import { askApi, listApiModels } from "./apiProviders.js";
import { API_BILLING_TERMS, API_VENDOR_IDS, API_KEY_NAME_MAX, API_VENDORS, apiChoice, apiKeyLabel, vendorOf, type ApiKeyInfo, type ApiModel, type ApiVendorId } from "./apiVendors.js";
import { ModelError, type AskOptions, type ModelAnswer, type ModelRequest } from "./providers.js";

/** The keys of the model companies are in this folder of `Credentials`: the keychain or keyring where there is one. */
export const API_KEYS_FOLDER = "credentials-models";

const TABLE = `
CREATE TABLE IF NOT EXISTS model_api_keys (
  /* The company for its first key, and "company@1a2b3c4d" for each one that was added, see \`vendorOf\`. */
  vendor TEXT PRIMARY KEY,
  /* The name of the key in the keychain, never the key. Another key gets another name, so whatever belongs to a row was made with its key. */
  secret_file TEXT NOT NULL,
  /* Which words about the bill the user has agreed to. */
  agreed TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  /* What the company has listed for this key. NULL until the user has checked it. */
  models TEXT,
  checked_at TEXT,
  chosen TEXT NOT NULL DEFAULT '[]',
  name TEXT
) WITHOUT ROWID;`;

interface Row { slot: string; vendor: ApiVendorId; name?: string; file: string; agreed: string; savedAt: string; models: ApiModel[]; checkedAt?: string; chosen: string[] }

/** What each company begins its keys with. Another one's key is never tried at the wrong place, because that place would then have it. */
const PREFIXES: readonly [RegExp, ApiVendorId][] = [[/^sk-ant-/, "anthropic-api"], [/^sk-/, "openai-api"], [/^xai-/, "xai-api"], [/^AIza/, "gemini-api"]];

/** What asks a company now, so that it ends with its key. */
const running = new WeakMap<OneDb, Map<AbortController, string>>();

/** The user's own keys for the official APIs of model companies, and which models of each the user wants to have here. */
export class ApiKeys {
  private readonly credentials: Credentials;

  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
    if (!db.sqlite.prepare("PRAGMA table_info(model_api_keys)").all().some(({ name }) => name === "name")) db.sqlite.exec("ALTER TABLE model_api_keys ADD COLUMN name TEXT");
    this.credentials = new Credentials(db.workspaceDir, API_KEYS_FOLDER);
  }

  private rows(): Row[] {
    return this.db.sqlite.prepare("SELECT * FROM model_api_keys ORDER BY name").all().flatMap((row) => { const slot = row.vendor as string, vendor = vendorOf(slot); return vendor ? [{
      slot, vendor, ...(row.name !== null && { name: row.name as string }), file: row.secret_file as string, agreed: row.agreed as string, savedAt: row.saved_at as string,
      models: JSON.parse((row.models as string | null) ?? "[]") as ApiModel[], ...(row.checked_at !== null && { checkedAt: row.checked_at as string }), chosen: JSON.parse(row.chosen as string) as string[],
    }] : []; });
  }
  private row(slot: string) { return this.rows().find((row) => row.slot === slot); }

  /** For the settings. It asks neither the keychain nor a company. */
  list(): ApiKeyInfo[] {
    const rows = this.rows();
    const info = ({ slot, vendor, name, agreed, savedAt, checkedAt, models, chosen }: Row): ApiKeyInfo =>
      ({ vendor, slot, ...(name !== undefined && { name }), hasKey: true, ready: agreed === API_BILLING_TERMS, savedAt, ...(checkedAt && { checkedAt }), models, chosen });
    return API_VENDOR_IDS.flatMap((vendor) => {
      const own = rows.filter((row) => row.vendor === vendor), first = own.find(({ slot }) => slot === vendor);
      return [first ? info(first) : { vendor, slot: vendor, hasKey: false, ready: false, models: [], chosen: [] }, ...own.filter((row) => row !== first).map(info)];
    });
  }

  /** The chosen models, as the rest of Solum sees models. One that the company no longer lists for this key says so. */
  models(): ModelProviderInfo[] {
    return this.rows().flatMap(({ slot, vendor, name: own, agreed, models, chosen }) => agreed !== API_BILLING_TERMS ? [] : chosen.map((id): ModelProviderInfo => {
      const { name } = API_VENDORS[vendor], found = models.find((model) => model.id === id);
      return {
        id: `${slot}/${id}`, name: `${found?.name ?? id} (${name}${own === undefined ? "" : `, ${own}`})`, kind: "api", model: id, available: !!found,
        note: found ? "Uses your own API key. The company bills you for each use, apart from any subscription. It receives your message and matching notes." : "Its company does not list it for your key any more.",
        ...(found?.efforts && { efforts: found.efforts }),
      };
    }));
  }

  /** One more key for a company, with a name of the user's. It has its own models, and so its own usage, limits and place in the order. */
  async add(vendor: ApiVendorId, name: string, typed: string, agreed: string): Promise<string> {
    // eslint-disable-next-line no-control-regex
    const text = name.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim(), slot = `${vendor}@${randomBytes(4).toString("hex")}`;
    if (!text || text.length > API_KEY_NAME_MAX) throw told(TypeError, "Give the key a name of at most {most} characters.", { most: API_KEY_NAME_MAX });
    if (this.rows().some((row) => row.vendor === vendor && row.name?.toLowerCase() === text.toLowerCase())) throw told(TypeError, "Another key has this name already.");
    await this.save(slot, typed, agreed, text);
    return slot;
  }

  /** Keeps a key in place of the one before. Nothing is asked with it yet. `agreed` names the words about the bill that the user saw. */
  async save(slot: string, typed: string, agreed: string, added?: string): Promise<void> {
    const vendor = vendorOf(slot)!, before = this.row(slot);
    // Only the first key of a company has no name of its own. Another one was removed meanwhile.
    if (slot !== vendor && !before && added === undefined) throw told(Error, "Stale choice: this key was changed elsewhere. Look at it again.");
    const { name } = API_VENDORS[vendor], key = typed.trim(), owner = PREFIXES.find(([begins]) => begins.test(key))?.[1];
    if (agreed !== API_BILLING_TERMS) throw told(TypeError, "Agree first that {name} bills you for each use.", { name });
    // The header of a request takes nothing else either.
    if (!/^[\x21-\x7e]{16,512}$/.test(key)) throw told(TypeError, "This is not an API key. Copy it again from the page of {name}.", { name });
    if (/^sk-ant-o/.test(key)) throw told(TypeError, "This is the sign-in of a program and not an API key. Solum does not use those.");
    if (owner && owner !== vendor) throw told(TypeError, "This looks like a key for {other}, so {name} does not get it.", { other: API_VENDORS[owner].name, name });
    // The same key twice would look like two budgets and be one.
    for (const twin of this.rows()) if (twin.vendor === vendor && twin.slot !== slot && await this.same(twin.file, key)) throw told(TypeError, "Solum has this key already, as {name}.", { name: apiKeyLabel(twin) });
    const file = `model-${randomUUID()}`;
    await this.tidy();
    await this.credentials.add(file, key);
    let old: Row | undefined;
    try {
      // Another press can have changed or removed it while the keychain was asked.
      old = this.row(slot);
      if (old?.file !== before?.file) throw told(Error, "Stale choice: this key was changed elsewhere. Look at it again.");
      if (added !== undefined && this.rows().some((row) => row.vendor === vendor && row.name?.toLowerCase() === added.toLowerCase())) throw told(TypeError, "Another key has this name already.");
      this.db.sqlite.prepare("INSERT OR REPLACE INTO model_api_keys (vendor, secret_file, agreed, saved_at, name) VALUES (?, ?, ?, ?, ?)").run(slot, file, agreed, this.now().toISOString(), added ?? before?.name ?? null);
    } catch (error) {
      await this.credentials.forget(file);
      throw error;
    }
    this.stop(slot);
    if (old) await this.credentials.forget(old.file);
  }
  /** A keychain that is locked now cannot say. */
  private async same(file: string, key: string): Promise<boolean> { try { return await this.credentials.get(file) === key; } catch { return false; } }

  /** From here on nobody is asked with it, also not by what runs already. The row goes first, so a keychain that is locked keeps no key in use. */
  async remove(slot: string): Promise<boolean> {
    const row = this.row(slot);
    if (!row) return false;
    this.db.sqlite.prepare("DELETE FROM model_api_keys WHERE vendor = ?").run(slot);
    this.stop(slot, row);
    await this.credentials.forget(row.file);
    return true;
  }

  /** Takes away keys that no company has any more, such as after a restore. `removeUnused` leaves the newest ones alone. */
  tidy(): Promise<void> {
    return this.credentials.removeUnused(this.rows().map((row) => row.file));
  }

  private stop(slot: string, named = this.row(slot)!) {
    for (const [controller, of] of running.get(this.db) ?? []) {
      if (of === slot) controller.abort(told(ModelError, "The key for {name} was changed or removed, so this was stopped. What went out before may still be billed there.", { name: apiKeyLabel(named) }, "stopped"));
    }
  }

  /** Asks the company which models this key has. It asks no model, so it costs nothing. */
  async check(slot: string, signal?: AbortSignal): Promise<ApiModel[]> {
    const { row, models } = await this.during(slot, signal, async (stopped) => {
      const row = await this.use(slot, stopped);
      return { row, models: await listApiModels({ vendor: row.vendor, key: row.key, signal: stopped, timeoutMs: 20_000 }) };
    });
    // A list that was made with another key says nothing about this one.
    const { changes } = this.db.sqlite.prepare("UPDATE model_api_keys SET models = ?, checked_at = ? WHERE vendor = ? AND secret_file = ?").run(JSON.stringify(models), this.now().toISOString(), slot, row.file);
    if (!changes) throw told(Error, "Stale choice: this key was changed elsewhere. Look at it again.");
    return models;
  }

  /** Only what the company has listed, and what was chosen before. */
  choose(slot: string, chosen: string[]): void {
    const row = this.row(slot), unknown = chosen.find((id) => !row?.models.some((model) => model.id === id) && !row?.chosen.includes(id));
    if (!row || unknown !== undefined) throw told(Error, "Stale choice: this key was changed elsewhere. Look at it again.");
    this.db.sqlite.prepare("UPDATE model_api_keys SET chosen = ? WHERE vendor = ? AND secret_file = ?").run(JSON.stringify([...new Set(chosen)]), slot, row.file);
  }

  /**
   * The key for a request that is not one of the models of this key, such as the search by meaning with OpenAI's embeddings.
   * The first key of OpenAI is used, and another one when only that one is ready. Missing when there is none.
   */
  openAiKeySlot(): string | undefined {
    const ready = this.rows().filter((row) => row.vendor === "openai-api" && row.agreed === API_BILLING_TERMS);
    return (ready.find((row) => row.slot === "openai-api") ?? ready[0])?.slot;
  }

  /** Runs `work` with the key of `slot` while it stays the same: a key that is changed or removed stops the request with it. */
  async withKey<T>(slot: string, work: (key: string, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!vendorOf(slot)) throw told(ModelError, "There is no key for {name}. Add one under Models in the settings.", { name: slot });
    return this.during(slot, signal, async (stopped) => {
      const { key } = await this.use(slot, stopped);
      return work(key, stopped);
    });
  }

  /** The row and its key, as they are at this moment. Ask for it only within `during`, so that a key which goes meanwhile is not used. */
  private async use(slot: string, signal: AbortSignal): Promise<Row & { key: string }> {
    const row = this.row(slot), name = apiKeyLabel(row ?? { vendor: vendorOf(slot)! }), unsent = <E extends Error>(error: E) => Object.assign(error, { unsent: true as const });
    if (!row) throw unsent(told(ModelError, "There is no key for {name}. Add one under Models in the settings.", { name }));
    if (row.agreed !== API_BILLING_TERMS) throw unsent(told(ModelError, "What Solum says about the bill of {name} has changed. Read it under Models in the settings and save your key again.", { name }));
    let key: string | undefined;
    const stopped = () => unsent(signal.reason instanceof ModelError ? signal.reason : told(ModelError, "{name} was stopped.", { name }, "stopped"));
    try { key = await this.credentials.get(row.file, signal); } catch (error) { throw signal.aborted ? stopped() : unsent(told(ModelError, "{name}: {reason}", { name, reason: reasonOf(error as Error) })); }
    if (signal.aborted) throw stopped();
    if (!key) throw unsent(told(ModelError, "The key for {name} is not on this computer any more. Add it again under Models in the settings.", { name }));
    return { ...row, key };
  }

  private async during<T>(slot: string, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController(), all = running.get(this.db) ?? new Map<AbortController, string>();
    running.set(this.db, all.set(controller, slot));
    try {
      return await run(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
    } finally {
      all.delete(controller);
    }
  }

  /** Asks one chosen model once, see `askModel`. */
  async ask(modelId: string, { web, tools, serviceTier, ...request }: ModelRequest, { signal, timeoutMs = 300_000, check, localOnly, live, pictureCheck }: AskOptions = {}): Promise<ModelAnswer> {
    const choice = apiChoice(modelId), refuse = (error: ModelError) => Object.assign(error, { unsent: true as const });
    if (!choice) throw refuse(told(ModelError, "Solum cannot run the model \"{model}\".", { model: modelId }));
    if (localOnly) throw refuse(told(ModelError, "It does not run on this computer."));
    if (web || tools || serviceTier) throw new TypeError("This model can neither search the web nor use tools here.");
    const { vendor, slot } = choice;
    // A picture goes only to a model whose company's own list says it takes images (#520); anything else is refused before its key is asked for.
    if (request.images?.length && this.row(slot)?.models.find(({ id }) => id === choice.model)?.seesPictures !== true)
      throw refuse(told(ModelError, "The picture of the marked part cannot be used."));
    return this.during(slot, signal, async (stopped) => {
      const { key, models, chosen, name } = await this.use(slot, stopped), model = models.find(({ id }) => id === choice.model);
      if (!model || !chosen.includes(model.id)) throw refuse(told(ModelError, "You have not chosen the model “{model}” of {name} in the settings, or it is not offered for your key any more.", { model: choice.model, name: apiKeyLabel({ vendor, name }) }));
      // Checked again on the row that this request runs with, in case the list changed meanwhile.
      if (request.images?.length && model.seesPictures !== true) throw refuse(told(ModelError, "The picture of the marked part cannot be used."));
      // A level that the company does not name for this model is left to the model, as for one that has none.
      const effort = model.efforts?.find((level) => level === request.effort);
      // Right before the body leaves: the routing check, and for a picture of the marked part the user's choice and
      // private mode as they are now (#520). A model of a company's API runs outside this computer.
      return askApi({ vendor, key, signal: stopped, timeoutMs }, model, { ...request, effort }, () => {
        check?.();
        if (request.images?.length) pictureCheck?.({ seesPictures: model.seesPictures === true, onThisComputer: false });
      }, live);
    });
  }
}

/** A yes to a bill counts only where it was given, and no key is in a backup. So after a restore the user adds the keys again. */
export function clearRestoredApiKeys(sqlite: DatabaseSync): void {
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'model_api_keys'").get()) sqlite.exec("DELETE FROM model_api_keys");
}
