import { forgetMem0Server, isSafeMode, PLUGIN_DIRS_KEY, saveMem0Server } from "@solum/core";
import type { SolumContext } from "./app.js";
import { noLongerInHome } from "./permissions.js";
import { HttpError } from "./refuse.js";
import { InputError, optString, reqString, type Input } from "./validate.js";

/** Called only after startsPrograms and the same settings authorization as adding any other plugin. */
export async function connectMem0({ db, memoryHub }: SolumContext, body: Input) {
  if (body.consent !== true) throw new HttpError(403, "Confirm what goes to your Mem0 server first.");
  if (isSafeMode(db.workspaceDir)) throw new HttpError(409, "Safe mode is on, so memory plugins do not start.");
  const address = reqString(body, "address").trim(), user = reqString(body, "user"), key = optString(body, "key") ?? "";
  if (address.length > 2048 || user.length > 128 || /\s/.test(user) || key.length > 1024 || /[^\x21-\x7e]/.test(key)) {
    throw new InputError("Check your Mem0 address, user ID and key.");
  }
  const available = () => {
    const plugins = db.getSetting<Record<string, string>>(PLUGIN_DIRS_KEY) ?? {};
    if (Object.hasOwn(plugins, "mem0")) throw new HttpError(409, "Disconnect the existing Mem0 plugin first.");
    return plugins;
  };
  available();
  const source = await saveMem0Server(db.workspaceDir, { address, user, key });
  try {
    // The bundled adapter checks the address, server API and user listing during init. The user
    // may have made another choice while the server was answering. Never replace their connection.
    await memoryHub.usePlugin(source, () => db.transaction(() => {
      const stored = available();
      noLongerInHome(db, "mem0");
      db.setSetting(PLUGIN_DIRS_KEY, { ...stored, mem0: source });
    }));
  } catch (error) {
    await forgetMem0Server(db.workspaceDir, source);
    if (error instanceof HttpError) throw error;
    throw new InputError("Could not connect to Mem0. Check the server address, API version, user ID and key.");
  }
  const kind = "custom:mem0" as const;
  return { kind, status: await memoryHub.getAdapter(kind).status() };
}
