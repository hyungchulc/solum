import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import {
  cleanPickerApiKey, cleanPickerAppId, DRIVE_PICKER_CONFIG, DrivePickerConfigStore, pickerConfigInputOf,
} from "./pickerConfig.js";

const APP_ID = "123456789012";
const API_KEY = "AIzaSyFake-Picker-Key_1234567890-abcde";
const OTHER_KEY = "AIzaSyOther-Picker-Key_9876543210-zyxwv";

let dir: string, db: OneDb, store: DrivePickerConfigStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-picker-config-"));
  db = new OneDb({ workspaceDir: dir });
  store = new DrivePickerConfigStore(db);
});

afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(dir, { recursive: true, force: true });
});

const credentialsDir = () => join(dir, "credentials-connectors");
const keyPath = () => join(credentialsDir(), DRIVE_PICKER_CONFIG.apiKeyName);
const appIdPath = () => join(credentialsDir(), DRIVE_PICKER_CONFIG.appIdName);
const dbBytes = () => [db.dbPath, `${db.dbPath}-wal`].filter((file) => existsSync(file)).map((file) => readFileSync(file).toString("latin1")).join("");

describe("the Google Drive Picker configuration core (#521, slice 4a)", () => {
  it("validates the app ID (Cloud project number) and the API key strictly without echoing the value", () => {
    // The app ID is the Cloud project number: digits only, no leading zero, at most 20 characters, blanks trimmed.
    expect(cleanPickerAppId(APP_ID)).toBe(APP_ID);
    expect(cleanPickerAppId(` ${APP_ID} `)).toBe(APP_ID);
    expect(cleanPickerAppId("1")).toBe("1");
    expect(cleanPickerAppId("9".repeat(DRIVE_PICKER_CONFIG.appIdMax))).toHaveLength(DRIVE_PICKER_CONFIG.appIdMax);
    const leak = "SECRET-appid-value-9x";
    for (const bad of ["", "   ", "0", "0123456789", "12-34", "has space", "한글", "١٢٣", `12${leak}`, "1".repeat(DRIVE_PICKER_CONFIG.appIdMax + 1), 42, null, undefined, {}, true]) {
      let thrown: unknown;
      try { cleanPickerAppId(bad); } catch (error) { thrown = error; }
      expect(thrown, JSON.stringify(bad)).toBeInstanceOf(TypeError);
      expect((thrown as Error).message).toMatch(/Picker app ID/);
      expect((thrown as Error).message).not.toContain(leak);
      expect((thrown as Error).message).not.toContain("has space");
    }

    // The API key is 20 to 256 characters of letters, digits, '-' or '_'; surrounding blanks are trimmed.
    expect(cleanPickerApiKey(API_KEY)).toBe(API_KEY);
    expect(cleanPickerApiKey(` ${API_KEY} `)).toBe(API_KEY);
    expect(cleanPickerApiKey("A".repeat(DRIVE_PICKER_CONFIG.apiKeyMin))).toHaveLength(DRIVE_PICKER_CONFIG.apiKeyMin);
    expect(cleanPickerApiKey("A".repeat(DRIVE_PICKER_CONFIG.apiKeyMax))).toHaveLength(DRIVE_PICKER_CONFIG.apiKeyMax);
    const keyLeak = "LeakSecretKeyValue-7Q";
    for (const bad of ["", "   ", "short", "has space", `AIza${keyLeak} $`, `AIza${keyLeak}\nX`, "AIza$pecial-Characters-000000000", "키-".repeat(20), "A".repeat(DRIVE_PICKER_CONFIG.apiKeyMin - 1), "A".repeat(DRIVE_PICKER_CONFIG.apiKeyMax + 1), 42, null, undefined, {}, true]) {
      let thrown: unknown;
      try { cleanPickerApiKey(bad); } catch (error) { thrown = error; }
      expect(thrown, JSON.stringify(bad)).toBeInstanceOf(TypeError);
      expect((thrown as Error).message).toMatch(/Picker API key/);
      expect((thrown as Error).message).not.toContain(keyLeak);
      expect((thrown as Error).message).not.toContain("has space");
    }

    // Only appId and apiKey are read; a token, an account or anything else on the input is ignored.
    expect(pickerConfigInputOf({ appId: ` ${APP_ID} `, apiKey: ` ${API_KEY} `, token: "ya29.secret", account: "owner@example.com" }))
      .toEqual({ appId: APP_ID, apiKey: API_KEY });
    expect(pickerConfigInputOf({ appId: APP_ID, apiKey: null, token: "ya29.secret" })).toEqual({ appId: APP_ID });
    expect(pickerConfigInputOf({ apiKey: API_KEY })).toEqual({ apiKey: API_KEY });
    // At least one field is needed, and one bad field refuses the whole input.
    for (const bad of [null, undefined, [], "text", 7, {}, { appId: null, apiKey: null }, { appId: APP_ID, apiKey: "bad" }, { appId: "bad", apiKey: API_KEY }]) {
      expect(() => pickerConfigInputOf(bad), JSON.stringify(bad)).toThrow(TypeError);
    }
  });

  it("keeps the app ID and API key in Credentials only, answers configured/appId without the key, and clears both", async () => {
    expect(await store.view()).toEqual({ configured: false, appId: null });
    expect(store.hasStored()).toBe(false);
    // Clearing nothing creates nothing.
    await store.clear();
    expect(existsSync(credentialsDir())).toBe(false);

    // The key alone does not configure the Picker: it needs the project number too.
    expect(await store.save({ apiKey: API_KEY })).toEqual({ configured: false, appId: null });
    expect(store.hasStored()).toBe(true);
    expect(readFileSync(keyPath(), "utf8")).toBe(API_KEY);
    expect(existsSync(appIdPath())).toBe(false);

    // Adding the app ID configures it; the view carries the app ID and never the key.
    const configured = await store.save({ appId: APP_ID });
    expect(configured).toEqual({ configured: true, appId: APP_ID });
    expect(JSON.stringify(configured)).not.toContain(API_KEY);
    expect(readFileSync(appIdPath(), "utf8")).toBe(APP_ID);
    expect(readFileSync(keyPath(), "utf8")).toBe(API_KEY);
    // The configuration is in the connector credentials folder of this workspace, nowhere in the database.
    expect(dbBytes().includes(API_KEY)).toBe(false);
    expect(dbBytes().includes(APP_ID)).toBe(false);
    expect(dbBytes().includes(OTHER_KEY)).toBe(false);

    // Changing one value keeps the other: only the key changes here.
    expect(await store.save({ apiKey: OTHER_KEY })).toEqual({ configured: true, appId: APP_ID });
    expect(readFileSync(keyPath(), "utf8")).toBe(OTHER_KEY);
    expect(readFileSync(appIdPath(), "utf8")).toBe(APP_ID);

    // Clearing removes both and the view is unconfigured again.
    await store.clear();
    expect(existsSync(keyPath())).toBe(false);
    expect(existsSync(appIdPath())).toBe(false);
    expect(store.hasStored()).toBe(false);
    expect(await store.view()).toEqual({ configured: false, appId: null });
  });

  it("treats a stored value that is not a valid app ID or key as not stored", async () => {
    await store.save({ appId: APP_ID, apiKey: API_KEY });
    // A damaged API key file no longer counts as a configured Picker, while the valid app ID is still reported.
    writeFileSync(keyPath(), "not-a-key");
    expect(await store.view()).toEqual({ configured: false, appId: APP_ID });
    // A damaged app ID file is not reported, and a later save of a good key still does not configure it.
    mkdirSync(credentialsDir(), { recursive: true });
    writeFileSync(appIdPath(), "not-a-number");
    expect(await store.view()).toEqual({ configured: false, appId: null });
    expect(await store.save({ apiKey: API_KEY })).toEqual({ configured: false, appId: null });
    // Saving a valid app ID again brings the configuration back.
    expect(await store.save({ appId: APP_ID })).toEqual({ configured: true, appId: APP_ID });
    // Clearing still removes both files, even the damaged one.
    await store.clear();
    expect(existsSync(appIdPath())).toBe(false);
    expect(existsSync(keyPath())).toBe(false);
  });
});
