import { randomUUID } from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { openDatabaseSync } from "expo-sqlite";
import { Keep } from "../phone/keep";
import { Phone, type Secrets } from "../phone/phone";
import type { Fetch } from "../phone/requests";
import { files } from "./files";
import { home } from "./home";

const db = openDatabaseSync("solum.db");
/** Not in a backup and not on a new phone, or two phones would be one device. In the background it is needed while the phone is locked. */
const HERE = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const secrets: Secrets = {
  get: (name) => SecureStore.getItemAsync(name, HERE),
  set: (name, value) => SecureStore.setItemAsync(name, value, HERE),
  delete: (name) => SecureStore.deleteItemAsync(name, HERE),
};

/** The one phone of this app, for the screens and for the work in the background. */
export const phone = new Phone({
  keep: new Keep({ exec: (sql) => db.execSync(sql), run: (sql, ...values) => { db.runSync(sql, ...values); }, all: (sql, ...values) => db.getAllSync(sql, ...values) }),
  secrets, files, home, fetch: fetch as unknown as Fetch, now: () => Date.now(), key: () => randomUUID(),
});
export const ready = phone.begin();
