import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  asksOnlyHere, assertUsed, AUTO_MODEL, chosenNow, detectAvailableModels, isDefaultProfile, isOpen, memoryUnder, normalizeProfileFolder, profileInUse, profileToFile, profileVersion, profileViews, ProjectProfileStore,
  readProfileFile, staysHere, validateProfileOverrides, type Conversation, type ProfileImport, type ProfileInUse, type ProfileOverrides, type ProfilePlace, type ProjectProfile,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import { asObject, optString, reqString, type Input } from "./validate.js";

/** Writes for the log what the user changes. Called right before it is done. */
type Allow = (what: string) => void;

const placeOf = async ({ memoryHub }: SolumContext): Promise<ProfilePlace> => ({ models: await detectAvailableModels(), memories: memoryHub.kinds });

export async function listProfiles(ctx: SolumContext) {
  return { profiles: profileViews(ctx.db, await placeOf(ctx)) };
}

/** By what the folder really is, so that a link to it is the same folder. */
async function realFolder(folder: string): Promise<string> {
  if (!path.isAbsolute(folder.trim())) throw refuse(400, "Give the whole path of the folder.");
  const real = await realpath(folder.trim()).catch(() => undefined);
  if (!real || !(await stat(real).catch(() => null))?.isDirectory()) throw refuse(400, "There is no folder {folder} on this computer.", { folder });
  try { return normalizeProfileFolder(real); } catch { throw refuse(400, "A profile cannot be bound to a folder with this name: {folder}", { folder: real }); }
}

export function knownProfile({ db }: SolumContext, id: string): ProjectProfile {
  const profile = new ProjectProfileStore(db).get(id);
  if (!profile) throw new HttpError(404, "Profile not found.");
  return profile;
}

/** The profile as the user saw it. Another window can have changed or deleted it since. */
function seen(ctx: SolumContext, id: string, version: string): ProjectProfile {
  const profile = knownProfile(ctx, id);
  if (isDefaultProfile(id)) throw refuse(400, "The default profile is what Settings says, so it is changed there.");
  if (profileVersion(profile) !== version) throw refuse(409, "The profile \"{name}\" was changed somewhere else meanwhile, so nothing was changed from here. Look at it as it is now.", { name: profile.name });
  return profile;
}

export async function createProfile(ctx: SolumContext, body: Input, allow: Allow) {
  const name = reqString(body, "name"), copy = optString(body, "copy"), store = new ProjectProfileStore(ctx.db);
  if (copy !== undefined) knownProfile(ctx, copy);
  allow(`make the project profile ${name.trim()}`);
  const { id } = copy === undefined ? store.createProfile({ name }) : store.duplicateProfile(copy, name);
  return { id, ...await listProfiles(ctx) };
}

/** `overrides` is all that the profile sets, as the user has it on the screen. */
export async function changeProfile(ctx: SolumContext, id: string, body: Input, allow: Allow) {
  const version = reqString(body, "version"), store = new ProjectProfileStore(ctx.db), name = optString(body, "name"), parent = optString(body, "extends");
  let overrides: ProfileOverrides | undefined;
  if (body.overrides !== undefined) {
    assertUsed(overrides = validateProfileOverrides(body.overrides));
    const { memoryScope: scope } = overrides;
    // Said at once, and not only when a chat needs it.
    if (scope?.kind === "folder" && JSON.stringify(scope) !== JSON.stringify(knownProfile(ctx, id).overrides.memoryScope)) {
      scope.folder = await realFolder(scope.folder);
      const kind = memoryUnder(overrides)?.kind ?? ctx.memoryHub.activeKind;
      if (ctx.memoryHub.kinds.includes(kind)) await ctx.memoryHub.folderIn(kind, scope.folder);
    }
  }
  if (parent !== undefined) knownProfile(ctx, parent);
  // Nothing waits between this look and the change.
  const before = seen(ctx, id, version);
  allow(`change the project profile ${before.name}`);
  store.updateProfile(id, { name, extends: parent, overrides });
  // A call under it may be under way.
  ctx.mcpServers.recheck();
  return listProfiles(ctx);
}

/** Its chats stay as they are. One of them goes on only after the user has chosen another profile for it. */
export async function deleteProfile(ctx: SolumContext, id: string, query: Input, allow: Allow) {
  const { name } = seen(ctx, id, reqString(query, "version"));
  allow(`delete the project profile ${name}`);
  new ProjectProfileStore(ctx.db).deleteProfile(id);
  ctx.mcpServers.recheck();
  return listProfiles(ctx);
}

export async function bindFolder(ctx: SolumContext, id: string, body: Input, allow: Allow) {
  const folder = await realFolder(reqString(body, "folder")), { name } = knownProfile(ctx, id), store = new ProjectProfileStore(ctx.db);
  if (isDefaultProfile(id)) throw refuse(400, "The default profile is what Settings says, so it is changed there.");
  const other = store.bindings().find((binding) => binding.folder === folder && binding.profileId !== id);
  if (other) throw refuse(409, "This folder belongs to the profile \"{name}\". Take it away there first.", { name: store.get(other.profileId)?.name ?? other.profileId });
  allow(`use the project profile ${name} for ${folder}`);
  store.bindFolder(folder, id);
  return listProfiles(ctx);
}

/** By its name as it is stored, because the folder itself can be gone. */
export async function unbindFolder(ctx: SolumContext, id: string, query: Input, allow: Allow) {
  const folder = reqString(query, "folder"), { name } = knownProfile(ctx, id), store = new ProjectProfileStore(ctx.db);
  if (!store.bindings().some((binding) => binding.folder === folder && binding.profileId === id)) throw new HttpError(404, "Folder not found.");
  allow(`use the project profile ${name} no more for ${folder}`);
  store.unbindFolder(folder);
  return listProfiles(ctx);
}

export async function profileOfFolder(ctx: SolumContext, folder: string) {
  const { id, name } = knownProfile(ctx, new ProjectProfileStore(ctx.db).profileForFolder(await realFolder(folder)));
  return { profile: { id, name } };
}

export const exportProfile = (ctx: SolumContext, id: string) => ({ name: knownProfile(ctx, id).name, content: profileToFile(ctx.db, id) });

export async function previewImport(ctx: SolumContext, body: Input): Promise<{ preview: ProfileImport }> {
  return { preview: readProfileFile(ctx.db, reqString(body, "content"), await placeOf(ctx)) };
}

/** Makes the profile and nothing else. No chat goes under it until the user chooses it. */
export async function importProfile(ctx: SolumContext, body: Input, allow: Allow) {
  const { name, overrides, digest } = (await previewImport(ctx, body)).preview;
  if (digest !== reqString(body, "digest")) throw refuse(409, "The file or what is here has changed since you saw what the import makes, so nothing was imported. Look at it again.");
  allow(`import the project profile ${name}`);
  const { id } = new ProjectProfileStore(ctx.db).createProfile({ name, overrides });
  return { id, ...await listProfiles(ctx) };
}

/**
 * The profile that a message goes under: the one that the app shows, else the one that the chat had last, else the one that its
 * folder is bound to. A chat never goes on under another one without the user's choice, also when its own was deleted.
 */
export async function profileOfChat(ctx: SolumContext, body: Input, chat: Conversation | undefined): Promise<ProfileInUse | undefined> {
  const named = body.profile === undefined ? undefined : asObject(body.profile, "profile"), folder = optString(body, "folder");
  const id = named ? reqString(named, "id") : chat ? chat.profile?.id : folder === undefined ? undefined : (await profileOfFolder(ctx, folder)).profile.id;
  if (id === undefined) return undefined;
  const store = new ProjectProfileStore(ctx.db), profile = store.get(id);
  if (!profile) {
    throw refuse(409, "The profile \"{name}\" of this chat was deleted, so nothing was sent. Choose another profile to go on.", { name: chat?.profile?.id === id ? chat.profile.name : id });
  }
  const inUse = profileInUse(ctx.db, id);
  if (named && inUse && optString(named, "digest") !== inUse.digest) throw refuse(409, "The profile \"{name}\" has changed since you saw it, so nothing was sent. Look at it and send the message again.", { name: profile.name });
  return inUse;
}

/** What a profile asks by itself counts only as long as the settings let Solum ask that by itself at all. */
export async function requireOpen({ db }: SolumContext, profile: ProfileInUse | undefined, modelId: string | undefined) {
  const id = chosenNow(db, undefined, profile);
  if (modelId || !profile || (id === AUTO_MODEL && staysHere(profile))) return;
  const models = await detectAvailableModels();
  if (!isOpen(db, id, models) && asksOnlyHere(db, models)) throw refuse(409, "Settings, Models asks no service by itself now, so this profile does not either. Choose Auto or a service as the default there, pick a model for each message, or keep the profile on this computer.");
  if (!isOpen(db, id, models)) throw refuse(409, "{model} is not among your models in Settings, Models, so a chat that goes by the default of this profile is not sent.", { model: models.find((model) => model.id === id)?.name ?? id });
}
