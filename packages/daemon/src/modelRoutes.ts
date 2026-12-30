import {randomUUID} from "node:crypto";
import { assertExecutionAllowed, ollamaHere, parseModelName, readLocalModels, removeOllamaModel, told, type OllamaModelName, type ProtectedActionType, type LocalModels, workspaceKey } from "@solum/core";
import type { SolumContext } from "./app.js";
import { assertNoModelReferences, referencesForDeletion } from "./modelDeletionGuard.js";
import { refuse } from "./refuse.js";
import { InputError, optCount, optString, reqString, type Input } from "./validate.js";

interface ModelCall {
  ctx: SolumContext;
  params: string[];
  body: Input;
  workspaceSeen?:string;
  signal:AbortSignal;
}

const UI_ACTOR = "desktop_ui";

function authorize({ db }: SolumContext, action: ProtectedActionType, target: string) {
  assertExecutionAllowed({ action, target, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR }));
}

// A generation is a short-lived view of the configured literal local endpoint.
 // It is not model dispatch authority. Each workspace/daemon owns its own view.
const previews=new WeakMap<SolumContext,{generation:string;expires:number;local:LocalModels}>();
function requireScope(call:ModelCall) {
  if(call.ctx.recoveryOnly||call.workspaceSeen!==call.ctx.workspaceKey||workspaceKey(call.ctx.db)!==call.ctx.workspaceKey)throw refuse(409,"Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  call.signal.throwIfAborted();
}
function previewOf(call:ModelCall){
  requireScope(call);
  const endpoint=reqString(call.body,"endpoint"),generation=reqString(call.body,"generation"),preview=previews.get(call.ctx);
  if(!preview||preview.expires<Date.now()||preview.generation!==generation||preview.local.endpoint!==endpoint)throw refuse(409,"Stale request: this download has changed meanwhile. Look at it again.");
  ollamaHere(endpoint);
  return preview;
}
export async function localModels(ctx: SolumContext, signal: AbortSignal,workspaceSeen?:string) {
  const local=await readLocalModels({signal});
  // Read-only clients without the matching workspace receive no mutation receipt
  // and cannot invalidate another client's already-issued receipt.
  if(workspaceSeen!==ctx.workspaceKey||ctx.recoveryOnly||workspaceKey(ctx.db)!==ctx.workspaceKey)return {local,downloads:ctx.modelDownloads.list()};
  if(local.endpoint&&local.state==="ready"){
    try{
      ollamaHere(local.endpoint);local.generation=randomUUID();
      local.deletionAvailable=typeof ctx.modelDeletionGuard?.withExclusiveDelete==="function";
      previews.set(ctx,{generation:local.generation,expires:Date.now()+120_000,local:structuredClone(local)});
    }catch{previews.delete(ctx)}
  }else previews.delete(ctx);
  return {local,downloads:ctx.modelDownloads.list()};
}

function nameOf(text: string): OllamaModelName {
  const name = parseModelName(text);
  if (name === "address") throw told(InputError, "Give only the name of the model, such as gemma3:4b, and no web address.");
  if (name === "host") throw told(InputError, "The first part of this name would be another server, and it is not the public name of one. Solum gets nothing from there.");
  if (name === "name") throw told(InputError, "This is not a name that Ollama knows, such as gemma3:4b.");
  return name;
}

/** `host` is the other server that the user has allowed for this one model. */
export async function askForDownload(call:ModelCall) {
  const {ctx,body}=call,preview=previewOf(call);
  if(body.allowInitialPull!==true)throw refuse(400,"A size check can start downloading before Ollama reports the size. Allow this initial pull first.");
  const name = nameOf(reqString(body, "model"));
  if (name.otherHost && optString(body, "host") !== name.host) {
    throw refuse(400, "This name leads to another server than Ollama's: {host}. Nothing was downloaded. Allow that server first.", { host: name.host });
  }
  authorize(ctx, "http_post", `let Ollama get the model ${name.name} from ${name.host}`);
  return { download: await ctx.modelDownloads.start(name,preview.local.endpoint) };
}

export async function goOnWithDownload(call:ModelCall) {
  requireScope(call);const {ctx,params,body}=call;
  const job = ctx.modelDownloads.list().find(({ id }) => id === params[0]);
  const bytes = body.bytes === null ? null : optCount(body, "bytes");
  if (job) authorize(ctx, "http_post", `let Ollama go on with the model ${job.model} from ${job.host}${bytes ? `, ${bytes} bytes` : ""}`);
  return { download: await ctx.modelDownloads.goOn(params[0]!, bytes,reqString(body,"revision"),()=>requireScope(call)) };
}

export async function stopDownload(call:ModelCall){requireScope(call);return {download:await call.ctx.modelDownloads.stop(call.params[0]!,reqString(call.body,"revision"))}}

export function forgetDownload(call:ModelCall) {
  requireScope(call);const {ctx,params,body}=call;ctx.modelDownloads.forget(params[0]!,reqString(body,"revision"));
  return { downloads: ctx.modelDownloads.list() };
}

/** Safe reference labels and counts for one local model, without chat or Task text. */
export function localModelReferences(call: ModelCall) {
  if (call.ctx.recoveryOnly || workspaceKey(call.ctx.db) !== call.ctx.workspaceKey) {
    throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  }
  call.signal.throwIfAborted();
  const model = nameOf(call.params[0] ?? "");
  return { references: referencesForDeletion(call.ctx, model.name) };
}

/** With the digest and the size that the user has seen, so that the yes is for this very model. */
export async function removeModel(call:ModelCall) {
  const {ctx,body}=call,preview=previewOf(call);
  const guard=ctx.modelDeletionGuard;
  if(!guard)throw refuse(409,"Deleting Ollama models is unavailable until Solum can verify active conversation and Task model use.");
  const model = reqString(body, "model"), digest = optString(body, "digest") ?? null, sizeBytes = optCount(body, "sizeBytes") ?? null;
  if(!preview.local.models.some(row=>row.name===model&&row.digest===digest&&row.sizeBytes===sizeBytes&&row.loaded===null)||!preview.local.loadedKnown)throw refuse(409,"Stale list: this model has changed or is gone since you looked. Nothing was deleted.");
  return guard.withExclusiveDelete(model,async verify=>{
  if(previewOf(call)!==preview)throw refuse(409,"Stale request: this download has changed meanwhile. Look at it again.");
  const check = () => {
    requireScope(call);ollamaHere(preview.local.endpoint);verify();
    // Read again here, because settings, saved chats, Tasks or a download can be newer than the question.
    assertNoModelReferences(referencesForDeletion(ctx, model));
    if (ctx.modelDownloads.isGetting(model)) throw refuse(409, "This model is being downloaded. Stop that first.");
  };
  check();
  previews.delete(ctx); // The exact confirmation is single-use, including a failed delete.
  await removeOllamaModel({ model, digest, sizeBytes,address:preview.local.address,endpoint:preview.local.endpoint }, () => {
    check();
    authorize(ctx, "delete_record", `the model ${model} in Ollama${sizeBytes === null ? "" : `, ${sizeBytes} bytes`}`);
  }, call.signal);
  return { local:(await localModels(ctx,call.signal,call.workspaceSeen)).local };
  });
}
