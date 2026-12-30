import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { reasonOf, told } from "../texts.js";
import type { ModelProviderInfo } from "../types.js";
import { askApi, listApiModels } from "./apiProviders.js";
import { API_BILLING_TERMS, API_VENDOR_IDS, API_VENDORS, apiChoice, isApiVendor, type ApiKeyInfo, type ApiModel, type ApiVendorId } from "./apiVendors.js";
import { ModelError, type AskOptions, type ModelAnswer, type ModelRequest } from "./providers.js";

/** The keys of the model companies are in this folder of `Credentials`: the keychain or keyring where there is one. */
export const API_KEYS_FOLDER = "credentials-models";

const TABLE = `
CREATE TABLE IF NOT EXISTS model_api_keys (
  vendor TEXT PRIMARY KEY,
  /* The name of the key in the keychain, never the key. Another key gets another name, so whatever belongs to a row was made with its key. */
  secret_file TEXT NOT NULL,
  /* Which words about the bill the user has agreed to. */
  agreed TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  /* What the company has listed for this key. NULL until the user has checked it. */
  models TEXT,
  checked_at TEXT,
  chosen TEXT NOT NULL DEFAULT '[]'
) WITHOUT ROWID;`;

interface Row { vendor: ApiVendorId; file: string; agreed: string; savedAt: string; models: ApiModel[]; checkedAt?: string; chosen: string[] }

/** What each company begins its keys with. Another one's key is never tried at the wrong place, because that place would then have it. */
const PREFIXES: readonly [RegExp, ApiVendorId][] = [[/^sk-ant-/, "anthropic-api"], [/^sk-/, "openai-api"], [/^xai-/, "xai-api"], [/^AIza/, "gemini-api"]];

/** What asks a company now, so that it ends with its key. */
const running = new WeakMap<OneDb, Map<AbortController, ApiVendorId>>();

/** The user's own keys for the official APIs of model companies, and which models of each the user wants to have here. */
export class ApiKeys {
  private readonly credentials: Credentials;

  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
    this.credentials = new Credentials(db.workspaceDir, API_KEYS_FOLDER);
  }

  private rows(): Row[] {
    return this.db.sqlite.prepare("SELECT * FROM model_api_keys").all().flatMap((row) => isApiVendor(row.vendor as string) ? [{
      vendor: row.vendor as ApiVendorId, file: row.secret_file as string, agreed: row.agreed as string, savedAt: row.saved_at as string,
      models: JSON.parse((row.models as string | null) ?? "[]") as ApiModel[], ...(row.checked_at !== null && { checkedAt: row.checked_at as string }), chosen: JSON.parse(row.chosen as string) as string[],
    }] : []);
  }
  private row(vendor: ApiVendorId) { return this.rows().find((row) => row.vendor === vendor); }

  /** For the settings. It asks neither the keychain nor a company. */
  list(): ApiKeyInfo[] {
    const rows = this.rows();
    return API_VENDOR_IDS.map((vendor) => {
      const row = rows.find((one) => one.vendor === vendor);
      return row ? { vendor, hasKey: true, ready: row.agreed === API_BILLING_TERMS, savedAt: row.savedAt, ...(row.checkedAt && { checkedAt: row.checkedAt }), models: row.models, chosen: row.chosen }
        : { vendor, hasKey: false, ready: false, models: [], chosen: [] };
    });
  }

  /** The chosen models, as the rest of Solum sees models. One that the company no longer lists for this key says so. */
  models(): ModelProviderInfo[] {
    return this.rows().flatMap(({ vendor, agreed, models, chosen }) => agreed !== API_BILLING_TERMS ? [] : chosen.map((id): ModelProviderInfo => {
      const { name } = API_VENDORS[vendor], found = models.find((model) => model.id === id);
      return {
        id: `${vendor}/${id}`, name: `${found?.name ?? id} (${name})`, kind: "api", model: id, available: !!found,
        note: found ? "Uses your own API key. The company bills you for each use, apart from any subscription. It receives your message and matching notes." : "Its company does not list it for your key any more.",
        ...(found?.efforts && { efforts: found.efforts }),
      };
    }));
  }

  /** Keeps a key for one company in place of the one before. Nothing is asked with it yet. `agreed` names the words about the bill that the user saw. */
  save(vendor: ApiVendorId, typed: string, agreed: string): void {
    const { name } = API_VENDORS[vendor], key = typed.trim(), owner = PREFIXES.find(([begins]) => begins.test(key))?.[1];
    if (agreed !== API_BILLING_TERMS) throw told(TypeError, "Agree first that {name} bills you for each use.", { name });
    // The header of a request takes nothing else either.
    if (!/^[\x21-\x7e]{16,512}$/.test(key)) throw told(TypeError, "This is not an API key. Copy it again from the page of {name}.", { name });
    if (/^sk-ant-o/.test(key)) throw told(TypeError, "This is the sign-in of a program and not an API key. Solum does not use those.");
    if (owner && owner !== vendor) throw told(TypeError, "This looks like a key for {other}, so {name} does not get it.", { other: API_VENDORS[owner].name, name });
    const file = `model-${randomUUID()}`, before = this.row(vendor)?.file;
    this.tidy();
    this.credentials.add(file, key);
    try {
      this.db.sqlite.prepare("INSERT OR REPLACE INTO model_api_keys (vendor, secret_file, agreed, saved_at) VALUES (?, ?, ?, ?)").run(vendor, file, agreed, this.now().toISOString());
    } catch (error) {
      this.credentials.delete(file);
      throw error;
    }
    this.stop(vendor);
    if (before) this.credentials.delete(before);
  }

  /** From here on nobody is asked with it, also not by what runs already. The row goes first, so a keychain that is locked keeps no key in use. */
  remove(vendor: ApiVendorId): boolean {
    const row = this.row(vendor);
    if (!row) return false;
    this.db.sqlite.prepare("DELETE FROM model_api_keys WHERE vendor = ?").run(vendor);
    this.stop(vendor);
    this.credentials.delete(row.file);
    return true;
  }

  /** Takes away keys that no company has any more, such as after a restore. `removeUnused` leaves the newest ones alone. */
  tidy(): void {
    this.credentials.removeUnused(this.rows().map((row) => row.file));
  }

  private stop(vendor: ApiVendorId) {
    for (const [controller, of] of running.get(this.db) ?? []) {
      if (of === vendor) controller.abort(told(ModelError, "The key for {name} was changed or removed, so this was stopped. What went out before may still be billed there.", { name: API_VENDORS[vendor].name }, "stopped"));
    }
  }

  /** Asks the company which models this key has. It asks no model, so it costs nothing. */
  async check(vendor: ApiVendorId, signal?: AbortSignal): Promise<ApiModel[]> {
    const row = this.use(vendor);
    const models = await this.during(vendor, signal, (stopped) => listApiModels({ vendor, key: row.key, signal: stopped, timeoutMs: 20_000 }));
    // A list that was made with another key says nothing about this one.
    const { changes } = this.db.sqlite.prepare("UPDATE model_api_keys SET models = ?, checked_at = ? WHERE vendor = ? AND secret_file = ?").run(JSON.stringify(models), this.now().toISOString(), vendor, row.file);
    if (!changes) throw told(Error, "Stale choice: this key was changed elsewhere. Look at it again.");
    return models;
  }

  /** Only what the company has listed, and what was chosen before. */
  choose(vendor: ApiVendorId, chosen: string[]): void {
    const row = this.row(vendor), unknown = chosen.find((id) => !row?.models.some((model) => model.id === id) && !row?.chosen.includes(id));
    if (!row || unknown !== undefined) throw told(Error, "Stale choice: this key was changed elsewhere. Look at it again.");
    this.db.sqlite.prepare("UPDATE model_api_keys SET chosen = ? WHERE vendor = ? AND secret_file = ?").run(JSON.stringify([...new Set(chosen)]), vendor, row.file);
  }

  /** The row and its key, as they are at this moment. */
  private use(vendor: ApiVendorId): Row & { key: string } {
    const { name } = API_VENDORS[vendor], row = this.row(vendor), unsent = <E extends Error>(error: E) => Object.assign(error, { unsent: true as const });
    if (!row) throw unsent(told(ModelError, "There is no key for {name}. Add one under Models in the settings.", { name }));
    if (row.agreed !== API_BILLING_TERMS) throw unsent(told(ModelError, "What Solum says about the bill of {name} has changed. Read it under Models in the settings and save your key again.", { name }));
    let key: string | undefined;
    try { key = this.credentials.get(row.file); } catch (error) { throw unsent(told(ModelError, "{name}: {reason}", { name, reason: reasonOf(error as Error) })); }
    if (!key) throw unsent(told(ModelError, "The key for {name} is not on this computer any more. Add it again under Models in the settings.", { name }));
    return { ...row, key };
  }

  private async during<T>(vendor: ApiVendorId, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController(), all = running.get(this.db) ?? new Map<AbortController, ApiVendorId>();
    running.set(this.db, all.set(controller, vendor));
    try {
      return await run(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
    } finally {
      all.delete(controller);
    }
  }

  /** Asks one chosen model once, see `askModel`. */
  async ask(modelId: string, { web, tools, serviceTier, ...request }: ModelRequest, { signal, timeoutMs = 300_000, check, localOnly, live }: AskOptions = {}): Promise<ModelAnswer> {
    const choice = apiChoice(modelId), refuse = (error: ModelError) => Object.assign(error, { unsent: true as const });
    if (!choice) throw refuse(told(ModelError, "Solum cannot run the model \"{model}\".", { model: modelId }));
    if (localOnly) throw refuse(told(ModelError, "It does not run on this computer."));
    if (web || tools || serviceTier) throw new TypeError("This model can neither search the web nor use tools here.");
    const { vendor } = choice, { key, models, chosen } = this.use(vendor), model = models.find(({ id }) => id === choice.model);
    if (!model || !chosen.includes(model.id)) throw refuse(told(ModelError, "You have not chosen the model “{model}” of {name} in the settings, or it is not offered for your key any more.", { model: choice.model, name: API_VENDORS[vendor].name }));
    // A level that the company does not name for this model is left to the model, as for one that has none.
    const effort = model.efforts?.find((level) => level === request.effort);
    return this.during(vendor, signal, (stopped) => askApi({ vendor, key, signal: stopped, timeoutMs }, model, { ...request, effort }, () => check?.(), live));
  }
}

/** A yes to a bill counts only where it was given, and no key is in a backup. So after a restore the user adds the keys again. */
export function clearRestoredApiKeys(sqlite: DatabaseSync): void {
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'model_api_keys'").get()) sqlite.exec("DELETE FROM model_api_keys");
}
