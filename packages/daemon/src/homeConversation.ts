import { createHash,randomUUID } from "node:crypto";
import { AnswerFeedbackStore,Conversations,getSettings,dropAllChatFiles,installHomeConversationSchema,isIncognito,type AttachmentMeta,type QueuedMessage,type ToolCall,type ToolStep,type OneDb,type HomeConversationState,type HomeDraft,type HomeActive,type Effort } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";

type Row=Record<string,unknown>;
const conflict=(reason:string)=>new HttpError(409,reason);
const list=(raw:unknown):string[]=>JSON.parse(typeof raw==="string"?raw:"[]") as string[];
const activeBusy=(row:Row)=>typeof row.active_id==="string"&&row.active_phase!=="interrupted";
const clearActive="active_id=NULL,active_message=NULL,active_private=NULL,active_files=NULL,active_model=NULL,active_effort=NULL,active_phase=NULL,active_started=NULL,active_call=NULL,active_owner=NULL,active_workspace=NULL,active_clear_revision=NULL,active_turn_count=NULL,active_private_mode=NULL";
function alive(pid:unknown) {
 if(typeof pid!=="number"||pid<=0)return false;
 try{process.kill(pid,0);return true}catch(error){return (error as NodeJS.ErrnoException).code!=="ESRCH";}
}
export class HomeConversationStore {
 private readonly conversations:Conversations;
 private readonly ratings:AnswerFeedbackStore;
 constructor(private readonly db:OneDb,readonly workspaceKey:string){
  this.conversations=new Conversations(db);this.ratings=new AnswerFeedbackStore(db);installHomeConversationSchema(db);
  this.db.transaction(()=>{
   const row=this.row();
   // Adopt at most one former ordinary conversation, never import/copy or silently delete old chats.
   if(!row.initialized){
    const latest=db.sqlite.prepare("SELECT id FROM conversations WHERE imported_from IS NULL ORDER BY updated_at DESC,rowid DESC LIMIT 1").get()?.id as string|undefined;
    const legacy=!!db.sqlite.prepare("SELECT 1 FROM conversations LIMIT 1").get();
    db.sqlite.prepare("UPDATE home_conversation SET initialized=1,legacy_history=?,conversation_id=? WHERE singleton=1").run(Number(legacy),latest??null);
   }
   // After a crash, or restoring a different workspace generation, never replay an accepted send.
   // A live PID's claim in the same generation is not stolen (even another local context).
   if(activeBusy(row)&&(row.active_workspace!==workspaceKey||!alive(row.active_owner))) {
    const turns=this.turnCount(row.conversation_id as string|null);
    if(turns>Number(row.active_turn_count??0)) db.sqlite.exec("UPDATE home_conversation SET "+clearActive+" WHERE singleton=1");
    else this.interrupt(row);
   }
  });
 }
 private row():Row{return this.db.sqlite.prepare("SELECT * FROM home_conversation WHERE singleton=1").get()!}
 private turnCount(id:string|null):number{return id?Number(this.db.sqlite.prepare("SELECT count(*) AS n FROM conversation_turns WHERE conversation_id=?").get(id)!.n):0}
 private rawDraft(row=this.row()):Omit<HomeDraft,"attachments">{
  return {value:String(row.draft),onDevice:row.draft_private===1,attachmentIds:list(row.draft_files),revision:Number(row.revision),...(typeof row.draft_model==="string"&&{modelId:row.draft_model}),...(typeof row.draft_effort==="string"&&{effort:row.draft_effort as Effort}),...(row.draft_private_mode===1&&{privateMode:true as const})};
 }
 /** Private mode for all of the conversation. It counts for the message that is being answered too. */
 private(row=this.row()):boolean{return row.private_mode===1}
 setPrivate(on:boolean):void{this.db.sqlite.prepare("UPDATE home_conversation SET private_mode=? WHERE singleton=1").run(Number(on));}
 draft(row=this.row()):HomeDraft{
  const raw=this.rawDraft(row),byId=new Map((raw.attachmentIds.length?this.db.listAttachments():[]).map(item=>[item.id,item]));
  return {...raw,attachments:raw.attachmentIds.map(id=>byId.get(id)).filter((item):item is AttachmentMeta=>!!item)};
 }
 private turns(conversationId:string):HomeConversationState["turns"]{
  const rated=new Map(this.ratings.list({conversationId}).map(({turnId,id,rating,reason})=>[turnId,{id,rating,...(reason&&{reason})}]));
  return this.conversations.turns(conversationId).map(turn=>({...turn,...(rated.has(turn.id!)&&{rated:rated.get(turn.id!)!})}));
 }
 state(queue:(id:string)=>QueuedMessage[],waiting?:ToolCall,tools?:ToolStep[]):HomeConversationState{
  const row=this.row(), id=row.conversation_id as string|null,conversation=id?this.conversations.get(id):null;
  const active=typeof row.active_id==="string"?{id:row.active_id,message:String(row.active_message),onDevice:row.active_private===1,
   phase:row.active_phase as HomeActive["phase"],startedAt:String(row.active_started),...(typeof row.active_model==="string"&&{modelId:row.active_model}),...(typeof row.active_effort==="string"&&{effort:row.active_effort as Effort}),...(waiting&&waiting.id===row.active_call&&{waiting}),...(tools?.length&&{tools}),...(row.active_private_mode===1&&{privateMode:true as const})}:undefined;
  const covered=getSettings(this.db).privacy.privateMode?"settings" as const:this.private(row)?"conversation" as const:undefined;
  return{...(covered&&{privateMode:covered}),workspaceKey:this.workspaceKey,legacyHistory:row.legacy_history===1,conversation,turns:conversation?this.turns(conversation.id):[],queue:conversation?queue(conversation.id):[],draft:this.draft(row),active};
 }
 saveDraft(value:string,onDevice:boolean,files:string[],expected:number,selection?:{modelId?:string;effort?:Effort},privateMode?:boolean):HomeDraft{
  if(value.length>200_000||files.length>100||new Set(files).size!==files.length)throw new HttpError(400,"The home draft is too large or invalid.");
  const known=new Set((files.length?this.db.listAttachments():[]).map(x=>x.id));
  if(files.some(id=>!known.has(id)))throw conflict("A draft attachment is no longer available.");
  return this.db.transaction(()=>{
   const row=this.row();if(row.revision!==expected)throw conflict("Another window changed the draft. Refresh it.");
   const old=this.rawDraft(row),modelId=selection&&(Object.hasOwn(selection,"modelId")||!Object.hasOwn(selection,"effort"))?selection.modelId:old.modelId,effort=selection&&Object.hasOwn(selection,"effort")?selection.effort:old.effort;
   // Selecting another provider must not silently publish a draft that was marked local-only.
   if(old.onDevice && (old.value.trim()||old.attachmentIds.length) && (value.trim()||files.length))onDevice=true;
   // Whoever does not speak of it, such as another window, leaves it as it is.
   const covered=privateMode??!!old.privateMode;
   if(old.value===value&&covered===!!old.privateMode&&old.onDevice===onDevice&&old.modelId===modelId&&old.effort===effort&&JSON.stringify(old.attachmentIds)===JSON.stringify(files))return this.draft(row);
   this.db.sqlite.prepare("UPDATE home_conversation SET draft=?,draft_private=?,draft_files=?,draft_model=?,draft_effort=?,draft_private_mode=?,revision=revision+1 WHERE singleton=1").run(value,Number(onDevice),JSON.stringify(files),modelId??null,effort??null,Number(covered));
   return this.draft();
  });
 }
 claim(message:string,onDevice:boolean,files:string[],expected:number,modelId?:string,chosen?:string,effort?:Effort,privateMode=false):{id:string;conversationId:string;privateMode:boolean}{
  return this.db.transaction(()=>{
   const row=this.row(),draft=this.rawDraft(row);
   if(activeBusy(row))throw conflict("The shared conversation already has an active turn.");
   if(draft.revision!==expected||draft.value.trim()!==message.trim()||!message.trim()||draft.onDevice!==onDevice||draft.modelId!==modelId||draft.effort!==effort||
     JSON.stringify(draft.attachmentIds)!==JSON.stringify(files))throw conflict("The shared draft changed. Refresh it before sending.");
   let conversationId=row.conversation_id as string|null;
   if(conversationId && Number(this.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue WHERE conversation_id=?").get(conversationId)!.n)>0)
     throw conflict("A message of the shared conversation still waits. Resolve it before sending another.");
   if(!conversationId)conversationId=this.conversations.touch(undefined,message,modelId,onDevice);
   if(!conversationId)throw conflict("The shared conversation is unavailable.");
   const id=randomUUID(),covered=privateMode||!!draft.privateMode||this.private(row);
   this.db.sqlite.prepare(`UPDATE home_conversation SET conversation_id=?,active_private_mode=?,draft_private_mode=0,draft='',draft_private=0,draft_files='[]',revision=revision+1,
    active_id=?,active_message=?,active_private=?,active_files=?,active_model=?,active_effort=?,active_phase='running',active_started=?,active_call=NULL,
    active_owner=?,active_workspace=?,active_clear_revision=?,active_turn_count=? WHERE singleton=1`)
    .run(conversationId,Number(covered),id,message,Number(onDevice),JSON.stringify(files),chosen??modelId??null,effort??null,new Date().toISOString(),process.pid,this.workspaceKey,expected+1,this.turnCount(conversationId));
   return{id,conversationId,privateMode:covered};
  });
 }
 /** Binds one direct user turn including message and canonical session, and excludes a duplicate receipt. */
 canPlan(id:string,conversationId:string,message:string):boolean{
  const row=this.row();
  return this.canCommit(id)&&row.conversation_id===conversationId&&row.active_message===message&&
    this.turnCount(conversationId)===Number(row.active_turn_count??0)&&row.active_private!==1;
 }
 canCommit(id:string,conversationId?:string):boolean{
  const row=this.row();return row.active_id===id&&row.active_phase==="running"&&row.active_workspace===this.workspaceKey&&(conversationId===undefined||row.conversation_id===conversationId);
 }
 waiting(id:string,call:string):void {
  if(!this.db.sqlite.prepare("UPDATE home_conversation SET active_phase='waiting',active_call=? WHERE singleton=1 AND active_id=? AND active_phase='running'").run(call,id).changes)throw conflict("The shared turn is no longer active.");
 }
 resume(id:string,call:string):void {
  if(!this.db.sqlite.prepare("UPDATE home_conversation SET active_phase='running',active_call=NULL WHERE singleton=1 AND active_id=? AND active_phase='waiting' AND active_call=?").run(id,call).changes)throw conflict("This question is no longer open.");
 }
 cancelling(id:string):void{
  if(!this.db.sqlite.prepare("UPDATE home_conversation SET active_phase='cancelling' WHERE singleton=1 AND active_id=? AND active_phase IN ('running','waiting')").run(id).changes)throw conflict("The shared turn is no longer active.");
 }
 private interrupt(row:Row):void {
  // Restore only the draft this claim cleared. Never overwrite edits from another window.
  if(row.revision===row.active_clear_revision&&row.draft===""){
   this.db.sqlite.prepare("UPDATE home_conversation SET draft=?,draft_private=?,draft_private_mode=?,draft_files=?,revision=revision+1 WHERE singleton=1")
    .run(String(row.active_message??""),Number(row.active_private??0),Number(row.active_private_mode??0),String(row.active_files??"[]"));
  }
  this.db.sqlite.exec("UPDATE home_conversation SET active_phase='interrupted',active_call=NULL,active_owner=NULL WHERE singleton=1");
 }
 finish(id:string,success:boolean):void{
  this.db.transaction(()=>{
   // While Solum is incognito, nothing of the shared conversation is written. What the session stopped is settled when it is left.
   if(isIncognito(this.db))return;
   const row=this.row();if(row.active_id!==id)return;
   // If persistence completed just before disconnect/crash, do not restore the already-answered message.
   if(success||this.turnCount(row.conversation_id as string|null)>Number(row.active_turn_count??0))
    this.db.sqlite.exec("UPDATE home_conversation SET "+clearActive+" WHERE singleton=1");
   else this.interrupt(row);
  });
 }
 /** Digest of chat-only scope and generation; no chat text or IDs returned publicly. */
 resetPreview(){
  const row=this.row();
  if(activeBusy(row))throw conflict("Stop the active turn before clearing chat history.");
  const chat=this.db.sqlite.prepare("SELECT id,updated_at,imported_from FROM conversations ORDER BY id").all();
  const turns=this.db.sqlite.prepare("SELECT conversation_id,count(*) AS n,max(id) AS last FROM conversation_turns GROUP BY conversation_id ORDER BY conversation_id").all();
  const queue=this.db.sqlite.prepare("SELECT id,conversation_id,state FROM chat_queue ORDER BY id").all();
  if(queue.some(x=>x.state==="sending"))throw conflict("Wait for the queued chat attempt to finish before clearing history.");
  const files=this.db.sqlite.prepare("SELECT id FROM attachments WHERE record_id IS NULL ORDER BY id").all();
  const digest=createHash("sha256").update(JSON.stringify([this.workspaceKey,row.revision,chat,turns,queue,files])).digest("hex");
  return{digest,conversations:chat.length,imported:chat.filter(x=>x.imported_from!==null).length,turns:turns.reduce((n,x)=>n+Number(x.n),0),queued:queue.length,files:files.length};
 }
 reset(expectedDigest:string):void{
  this.db.transaction(()=>{
   if(this.resetPreview().digest!==expectedDigest)throw conflict("Chat history changed. Review the clear count again.");
   // Only chat tables cascade. Records with their files, captures, memory and other workspace data are untouched.
   this.db.sqlite.exec("DELETE FROM chat_queue; DELETE FROM conversation_turns; DELETE FROM conversations;");
   // What was put into a chat has no other place where anybody could find or remove it.
   dropAllChatFiles(this.db);
   this.db.sqlite.exec("UPDATE home_conversation SET initialized=1,legacy_history=0,conversation_id=NULL,draft='',draft_private=0,draft_files='[]',draft_model=NULL,draft_effort=NULL,draft_private_mode=0,revision=revision+1,"+clearActive+" WHERE singleton=1");
   this.db.markScrubNeeded();
  });
  this.db.removeDeletedFiles({scrub:false});
  this.db.flushScrub();
 }
}

/** Active controller belongs to this daemon, independent of HTTP client/window lifetime. */
export class HomeConversationController {
 readonly store:HomeConversationStore;
 attempt?:{id:string;controller:AbortController;/** It was sent in private mode. */privateMode?:boolean;waiting?:ToolCall;tools?:ToolStep[]};
 private preview?:{token:string;digest:string;until:number};
 constructor(private readonly ctx:SolumContext){this.store=new HomeConversationStore(ctx.db,ctx.workspaceKey);}
 state(){return this.store.state(id=>this.ctx.chatQueue.of(id),this.attempt?.waiting,this.attempt?.tools);}
 resetPreview(){
  if(this.ctx.toolRuns.size||this.ctx.live.current().some(x=>x.kind==="chat"))throw conflict("Stop active chat work before clearing history.");
  const {digest,...counts}=this.store.resetPreview(),token=randomUUID();
  this.preview={token,digest,until:Date.now()+5*60_000};return{token,...counts};
 }
 reset(token:string){
  const preview=this.preview;this.preview=undefined;
  if(!preview||token!==preview.token||preview.until<Date.now())throw conflict("Review the chat-only clear preview again.");
  if(this.ctx.toolRuns.size||this.ctx.live.current().some(x=>x.kind==="chat"))throw conflict("Stop active chat work before clearing history.");
  this.store.reset(preview.digest);
 }
}
const controllers=new WeakMap<SolumContext,HomeConversationController>();
export function homeConversation(ctx:SolumContext):HomeConversationController{
 if((ctx as SolumContext&{recoveryOnly?:boolean}).recoveryOnly)throw new HttpError(503,"The workspace is waiting for database recovery.");
 let owner=controllers.get(ctx);if(!owner){owner=new HomeConversationController(ctx);controllers.set(ctx,owner);}return owner;
}
export function existingHomeConversation(ctx:SolumContext):HomeConversationController|undefined{return controllers.get(ctx);}

/** In the transaction that adds a turn which answers no message, such as the results of a Task. A message that is being answered now is
 * known by the number of turns before it, so it must not take this one for its answer: it would be lost after a crash. */
export function countTurnOfSolum(db:OneDb,id:string):void {
 if(db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='home_conversation'").get())
  db.sqlite.prepare("UPDATE home_conversation SET active_turn_count=active_turn_count+1 WHERE singleton=1 AND active_id IS NOT NULL AND conversation_id=?").run(id);
}

/** The conversation that Home shows, so that the list of older chats can leave it out. Undefined before Home was opened. */
export function sharedHomeId(db:OneDb):string|undefined {
 if(!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='home_conversation'").get())return undefined;
 return (db.sqlite.prepare("SELECT conversation_id AS id FROM home_conversation WHERE singleton=1").get()?.id??undefined) as string|undefined;
}
/** Private mode of the conversation, without opening it. */
export function homeIsPrivate(db:OneDb):boolean {
 return !!db.sqlite.prepare("SELECT 1 FROM pragma_table_info('home_conversation') WHERE name='private_mode'").get()&&
  !!db.sqlite.prepare("SELECT 1 FROM home_conversation WHERE private_mode=1").get();
}
/** Check the durable owner without initializing/adopting a conversation. Legacy callers may
 * still read old chats, but cannot create a second composer or delete the shared session. */
export function sharedHomeOwns(db:OneDb,id:string|undefined,call=false):boolean {
 if(!id||!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='home_conversation'").get())return false;
 return !!db.sqlite.prepare("SELECT 1 FROM home_conversation WHERE singleton=1 AND "+(call?"active_call":"conversation_id")+"=?").get(id);
}
