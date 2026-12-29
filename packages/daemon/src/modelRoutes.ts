import { assertExecutionAllowed, getSettings, parseModelName, readLocalModels, removeOllamaModel, told, usesOfModel, type OllamaModelName, type ProtectedActionType } from "@solum/core";
import type { SolumContext } from "./app.js";
import { refuse } from "./refuse.js";
import { InputError, optCount, optString, reqString, type Input } from "./validate.js";

interface ModelCall {
  ctx: SolumContext;
  params: string[];
  body: Input;
}

const UI_ACTOR = "desktop_ui";

function authorize({ db }: SolumContext, action: ProtectedActionType, target: string) {
  assertExecutionAllowed({ action, target, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR }));
}

export async function localModels(ctx: SolumContext, signal: AbortSignal) {
  return { local: await readLocalModels({ signal }), downloads: ctx.modelDownloads.list() };
}

function nameOf(text: string): OllamaModelName {
  const name = parseModelName(text);
  if (name === "address") throw told(InputError, "Give only the name of the model, such as gemma3:4b, and no web address.");
  if (name === "host") throw told(InputError, "The first part of this name would be another server, and it is not the public name of one. Solum gets nothing from there.");
  if (name === "name") throw told(InputError, "This is not a name that Ollama knows, such as gemma3:4b.");
  return name;
}

/** `host` is the other server that the user has allowed for this one model. */
export async function askForDownload({ ctx, body }: ModelCall) {
  const name = nameOf(reqString(body, "model"));
  if (name.otherHost && optString(body, "host") !== name.host) {
    throw refuse(400, "This name leads to another server than Ollama's: {host}. Nothing was downloaded. Allow that server first.", { host: name.host });
  }
  authorize(ctx, "http_post", `let Ollama get the model ${name.name} from ${name.host}`);
  return { download: await ctx.modelDownloads.start(name) };
}

export async function goOnWithDownload({ ctx, params, body }: ModelCall) {
  const job = ctx.modelDownloads.list().find(({ id }) => id === params[0]);
  const bytes = body.bytes === null ? null : optCount(body, "bytes");
  if (job) authorize(ctx, "http_post", `let Ollama go on with the model ${job.model} from ${job.host}${bytes ? `, ${bytes} bytes` : ""}`);
  return { download: await ctx.modelDownloads.goOn(params[0]!, bytes) };
}

export const stopDownload = async ({ ctx, params }: ModelCall) => ({ download: await ctx.modelDownloads.stop(params[0]!) });

export function forgetDownload({ ctx, params }: ModelCall) {
  ctx.modelDownloads.forget(params[0]!);
  return { downloads: ctx.modelDownloads.list() };
}

/** With the address, the digest and the size that the user has seen, so that the yes is for this very model. */
export async function removeModel({ ctx, body }: ModelCall) {
  const address = reqString(body, "address"), model = reqString(body, "model"), digest = optString(body, "digest") ?? null, sizeBytes = optCount(body, "sizeBytes") ?? null;
  const check = () => {
    // Read again here, because the settings or a download can be newer than the question.
    if (usesOfModel(getSettings(ctx.db), model).length) throw refuse(409, "The settings of this workspace use this model. Choose another one there first, then delete it.");
    if (ctx.modelDownloads.isGetting(model)) throw refuse(409, "This model is being downloaded. Stop that first.");
  };
  check();
  await removeOllamaModel({ address, model, digest, sizeBytes }, () => {
    check();
    authorize(ctx, "delete_record", `the model ${model} in Ollama${sizeBytes === null ? "" : `, ${sizeBytes} bytes`}`);
  }, new AbortController().signal);
  return { local: await readLocalModels() };
}
