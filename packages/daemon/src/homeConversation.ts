import { createHash,randomUUID } from "node:crypto";
import { AnswerFeedbackStore,DeviceQuestions,LOCAL_MODEL,ModelError,homeProblem,reasonOf,textOf,Conversations,getSettings,namesPrivateProject,dropAllChatFiles,installHomeConversationSchema,isIncognito,type AttachmentMeta,type QueuedMessage,type ToolCall,type ToolStep,type OneDb,type HomeConversationState,type HomeDraft,type HomeActive,type Effort,type Unfinished,type SolumText,type ConversationTurn,type ChatPart } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { TurnLive } from "./homeLive.js";
import { choicesOf,NextMessages,NEXT_HELD,policyNow,shownNext,type NewNext,type NextRow,type Waits } from "./homeNext.js";

type Row=Record<string,unknown>;
const conflict=(reason:string)=>new HttpError(409,reason);
const list=(raw:unknown):string[]=>JSON.parse(typeof raw==="string"?raw:"[]") as string[];
const activeBusy=(row:Row)=>typeof row.active_id==="string"&&row.active_phase!=="interrupted";
const clearActive="active_id=NULL,active_message=NULL,active_private=NULL,active_files=NULL,active_model=NULL,active_effort=NULL,active_phase=NULL,active_started=NULL,active_call=NULL,active_owner=NULL,active_workspace=NULL,active_clear_revision=NULL,active_turn_count=NULL,active_partial=NULL,active_end=NULL,active_restored=NULL,active_additions=NULL,active_private_mode=NULL";
/** What a turn without an answer leaves: the text that was there, and what ended it. */
interface Left {partial:string;end:Unfinished}
type Addition={id:string;message:string};
/** What the running turn answers, each by the number that it had while it waited. */
const idsOf=(row:Row)=>[String(row.active_id),...additionsOf(row).map(({id})=>id)];
const additionsOf=(row:Row)=>JSON.parse(typeof row.active_additions==="string"?row.active_additions:"[]") as Addition[];
/** The running message with all that was added to it, as it goes to a model and into the conversation. */
const saidIn=(row:Row)=>[String(row.active_message??""),...additionsOf(row).map(({message})=>message)].join("\n\n");
function alive(pid:unknown) {
 if(typeof pid!=="number"||pid<=0)return false;
 try{process.kill(pid,0);return true}catch(error){return (error as NodeJS.ErrnoException).code!=="ESRCH";}
}
export class HomeConversationStore {
 private readonly conversations:Conversations;
 private readonly ratings:AnswerFeedbackStore;
 readonly next:NextMessages;
 /** Which messages came from a paired device. */
 private readonly questions:DeviceQuestions;
 /** `sole`: this is the solumd with the lock of the workspace, so there is no other one that still answers. */
 constructor(private readonly db:OneDb,readonly workspaceKey:string,sole=false){
  this.conversations=new Conversations(db);this.ratings=new AnswerFeedbackStore(db);installHomeConversationSchema(db);this.next=new NextMessages(db);this.questions=new DeviceQuestions(db);
  this.db.transaction(()=>{
   const row=this.row();
   // Adopt at most one former ordinary conversation, never import/copy or silently delete old chats.
   if(!row.initialized){
    const latest=db.sqlite.prepare("SELECT id FROM conversations WHERE imported_from IS NULL ORDER BY updated_at DESC,rowid DESC LIMIT 1").get()?.id as string|undefined;
    const legacy=!!db.sqlite.prepare("SELECT 1 FROM conversations LIMIT 1").get();
    db.sqlite.prepare("UPDATE home_conversation SET initialized=1,legacy_history=?,conversation_id=? WHERE singleton=1").run(Number(legacy),latest??null);
   }
   // After a crash, or restoring a different workspace generation, never replay an accepted send.
   // A live PID's claim in the same generation is not stolen (even another local context). The system gives the number of a solumd that has
   // ended to another program, or to this one, so with the lock of the workspace it says nothing.
   if(activeBusy(row)&&(sole||row.active_workspace!==workspaceKey||!alive(row.active_owner))) {
    const turns=this.turnCount(row.conversation_id as string|null);
    if(turns>Number(row.active_turn_count??0)) this.answered(row);
    else{
     this.interrupt(row,{partial:String(row.active_partial??""),end:row.active_phase==="cancelling"?"stopped":"interrupted"});
     // What waits for a connection was written after it, unless it needed none.
     if(row.active_private!==1&&row.active_model!==LOCAL_MODEL)this.next.holdOffline(NEXT_HELD.closed);
    }
   }
  });
 }
 /** Another solumd that is alive makes an answer. */
 get busy():boolean{return activeBusy(this.row());}
 private row():Row{return this.db.sqlite.prepare("SELECT * FROM home_conversation WHERE singleton=1").get()!}
 private turnCount(id:string|null):number{return id?Number(this.db.sqlite.prepare("SELECT count(*) AS n FROM conversation_turns WHERE conversation_id=?").get(id)!.n):0}
 private rawDraft(row=this.row()):Omit<HomeDraft,"attachments">{
  return {value:String(row.draft),onDevice:row.draft_private===1,attachmentIds:list(row.draft_files),revision:Number(row.revision),...(typeof row.draft_model==="string"&&{modelId:row.draft_model}),...(typeof row.draft_effort==="string"&&{effort:row.draft_effort as Effort}),...(row.draft_private_mode===1&&{privateMode:true as const})};
 }
 /** Private mode for all of the conversation. It counts for the message that is being answered too. */
 private(row=this.row()):boolean{return row.private_mode===1}
 /** Whether a message goes out in private mode: by its draft, the conversation, or a private project that it names. */
 wantsPrivate(message:string):boolean{const row=this.row();return row.draft_private_mode===1||this.private(row)||namesPrivateProject(this.db,message);}
 /** Whether what is asked for the running turn is. What it began with holds until its end, and the conversation can become private meanwhile. */
 answersPrivately():()=>boolean{const began=this.row().active_private_mode===1;return ()=>began||this.private();}
 setPrivate(on:boolean):void{this.db.sqlite.prepare("UPDATE home_conversation SET private_mode=? WHERE singleton=1").run(Number(on));}
 draft(row=this.row()):HomeDraft{
  const raw=this.rawDraft(row),byId=new Map((raw.attachmentIds.length?this.db.listAttachments():[]).map(item=>[item.id,item]));
  return {...raw,attachments:raw.attachmentIds.map(id=>byId.get(id)).filter((item):item is AttachmentMeta=>!!item)};
 }
 /** Its turn is in the conversation. What Solum has added by itself meanwhile has no message. */
 private answered(row:Row):void {
  if(this.turnCount(row.conversation_id as string|null)>Number(row.active_turn_count??0))this.questions.became(idsOf(row),this.db.sqlite.prepare("SELECT max(id) AS id FROM conversation_turns WHERE conversation_id=? AND message<>''").get(row.conversation_id as string|null)?.id as number|undefined);
  this.db.sqlite.exec("UPDATE home_conversation SET "+clearActive+" WHERE singleton=1");
 }
 private turns(conversationId:string,turns:ConversationTurn[],devices:Map<number,string>):HomeConversationState["turns"]{
  const rated=new Map(this.ratings.list({conversationId}).map(({turnId,id,rating,reason})=>[turnId,{id,rating,...(reason&&{reason})}]));
  return turns.map(turn=>({...turn,...(rated.has(turn.id!)&&{rated:rated.get(turn.id!)!}),...(devices.has(turn.id!)&&{device:devices.get(turn.id!)!})}));
 }
 state(queue:(id:string)=>QueuedMessage[],waiting?:ToolCall,tools?:ToolStep[],live?:TurnLive,part?:ChatPart):HomeConversationState{
  const row=this.row(), id=row.conversation_id as string|null,conversation=id?this.conversations.get(id):null;
  const from=this.questions.from(),device=(id:string)=>from.ids.has(id)?{device:from.ids.get(id)!}:{};
  const active=typeof row.active_id==="string"?{id:row.active_id,message:String(row.active_message),onDevice:row.active_private===1,
   phase:row.active_phase as HomeActive["phase"],startedAt:String(row.active_started),...(typeof row.active_model==="string"&&{modelId:row.active_model}),...(typeof row.active_effort==="string"&&{effort:row.active_effort as Effort}),...(waiting&&waiting.id===row.active_call&&{waiting}),...(tools?.length&&{tools}),...(row.active_private_mode===1&&{privateMode:true as const}),...device(row.active_id),...(additionsOf(row).length&&{additions:additionsOf(row).map(item=>({...item,...device(item.id)}))}),
   ...(live?.turn===row.active_id?live.state():row.active_phase==="interrupted"&&typeof row.active_partial==="string"&&{partial:row.active_partial}),...(row.active_phase==="interrupted"&&row.active_end==="stopped"&&{end:"stopped" as const})}:undefined;
  const covered=getSettings(this.db).privacy.privateMode?"settings" as const:this.private(row)?"conversation" as const:undefined;
  const next=this.next.list().map(item=>({...shownNext(item),...device(item.id)}));
  const end=conversation&&part?this.conversations.end(conversation.id,part):undefined;
  return{...(covered&&{privateMode:covered}),workspaceKey:this.workspaceKey,legacyHistory:row.legacy_history===1,conversation,turns:conversation?this.turns(conversation.id,end?.turns??this.conversations.turns(conversation.id),from.turns):[],...(end?.earlier.count&&{earlier:{count:end.earlier.count,...(end.earlier.here&&{here:true as const})}}),queue:conversation?queue(conversation.id):[],draft:this.draft(row),active,...(next.length&&{next})};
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
 /** The draft, only as the window that sends it has seen it. */
 private sentDraft(row:Row,message:string,onDevice:boolean,files:string[],expected:number,modelId?:string,effort?:Effort):void {
  const draft=this.rawDraft(row);
  if(draft.revision!==expected||draft.value.trim()!==message.trim()||!message.trim()||draft.onDevice!==onDevice||draft.modelId!==modelId||draft.effort!==effort||
    JSON.stringify(draft.attachmentIds)!==JSON.stringify(files))throw conflict("The shared draft changed. Refresh it before sending.");
 }
 claim(message:string,onDevice:boolean,files:string[],expected:number,modelId?:string,chosen?:string,effort?:Effort,privateMode=false):{id:string;conversationId:string}{
  return this.db.transaction(()=>{
   const row=this.row();
   if(activeBusy(row))throw conflict("The shared conversation already has an active turn.");
   this.sentDraft(row,message,onDevice,files,expected,modelId,effort);
   const id=randomUUID(),conversationId=this.begin(row,{id,message,onDevice,files,modelId,chosen,effort,privateMode:privateMode||row.draft_private_mode===1},[],expected+1);
   this.db.sqlite.exec("UPDATE home_conversation SET draft='',draft_private=0,draft_private_mode=0,draft_files='[]',revision=revision+1 WHERE singleton=1");
   return{id,conversationId};
  });
 }
 /** Sent while an answer is being made. The draft becomes a message of its own in the same step. */
 enqueue(next:NewNext,expected:number):string{
  return this.db.transaction(()=>{
   this.sentDraft(this.row(),next.message,next.onDevice,next.files.map(({id})=>id),expected,next.modelId,next.effort);
   const id=this.next.add(next);
   this.db.sqlite.exec("UPDATE home_conversation SET draft='',draft_private=0,draft_private_mode=0,draft_files='[]',revision=revision+1 WHERE singleton=1");
   return id;
  });
 }
 /** Its turn begins, and it does not wait any more, both or neither. Undefined when it is not the same any more as when it was looked at. */
 claimNext(next:NextRow):{conversationId:string;message:string;files:string[]}|undefined{
  return this.db.transaction(()=>{
   const row=this.row(),now=this.next.get(next.id);
   if(activeBusy(row)||isIncognito(this.db)||!now||now.state==="held"||now.state!==next.state||now.revision!==next.revision)return;
   const along=this.next.along(now),files=[...new Set([now,...along].flatMap(item=>item.files.map(({id})=>id)))];
   for(const {id} of [now,...along])this.next.take(id);
   const conversationId=this.begin(row,{...now,files,privateMode:now.help.privateMode},along.map(({id,message})=>({id,message})),Number(row.revision));
   return{conversationId,message:saidIn(this.row()),files};
  });
 }
 /** It goes into the running answer, as long as that is still made. */
 join(id:string,next:NextRow):boolean{
  return this.db.transaction(()=>{
   const row=this.row(),now=this.next.get(next.id);
   if(!this.canCommit(id)||isIncognito(this.db)||this.turnCount(row.conversation_id as string|null)!==Number(row.active_turn_count??0)||now?.state!=="waiting"||now.revision!==next.revision)return false;
   // What was found to belong to this one belongs to the running message too.
   const all=[now,...this.next.along(now)];
   for(const item of all)this.next.take(item.id);
   this.db.sqlite.prepare("UPDATE home_conversation SET active_additions=?,active_files=?,active_partial=NULL WHERE singleton=1")
    .run(JSON.stringify([...additionsOf(row),...all.map(({id,message})=>({id,message}))]),JSON.stringify([...new Set([...list(row.active_files),...all.flatMap(item=>item.files.map(({id})=>id))])]));
   return true;
  });
 }
 /** What the running turn answers now. */
 running(id:string):{message:string;files:string[]}|undefined{const row=this.row();return row.active_id===id?{message:saidIn(row),files:list(row.active_files)}:undefined;}
 /** A message that went out by itself and got no answer waits again, with the reason, because nobody was there to be told. One that
  * nobody got can wait for a connection instead, with what it may do then, and what was sent after it stays behind it. */
 giveBack(id:string,{number,...next}:SentMessage,to:{reason:string|SolumText}|{waits:Waits},after=0):boolean{
  return this.db.transaction(()=>{
   const row=this.row();
   if(isIncognito(this.db)||row.active_id!==id||this.turnCount(row.conversation_id as string|null)>Number(row.active_turn_count??0))return false;
   const ids=list(row.active_files),names=new Map(ids.length?this.db.listAttachments().map(({id,name})=>[id,name]):[]);
   if(row.active_partial)this.db.markScrubNeeded();
   this.next.insert({...next,...to,help:{...next.help,...(row.active_private_mode===1&&{privateMode:true as const})},number:number??this.next.placeAfter(after),message:saidIn(row),files:ids.map(id=>({id,name:names.get(id)??""})),state:"waits" in to?"offline":"held",revision:next.revision+1});
   if("waits" in to)this.next.waitBehind();
   this.db.sqlite.exec("UPDATE home_conversation SET "+clearActive+" WHERE singleton=1");
   return true;
  });
 }
 /** Makes it the running turn. The caller holds the transaction. */
 private begin(row:Row,{id,message,onDevice,files,modelId,chosen,effort,privateMode}:{id:string;message:string;onDevice:boolean;files:string[];modelId?:string;chosen?:string;effort?:Effort;privateMode?:boolean},additions:Addition[],cleared:number):string {
   let conversationId=row.conversation_id as string|null;
   if(conversationId && Number(this.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue WHERE conversation_id=?").get(conversationId)!.n)>0)
     throw conflict("A message of the shared conversation still waits. Resolve it before sending another.");
   if(!conversationId)conversationId=this.conversations.touch(undefined,message,modelId,onDevice);
   if(!conversationId)throw conflict("The shared conversation is unavailable.");
   this.settleLeft(row,conversationId,[message,...additions.map(item=>item.message)].join("\n\n"));
   this.db.sqlite.prepare(`UPDATE home_conversation SET conversation_id=?,active_private_mode=?,active_id=?,active_message=?,active_private=?,active_files=?,active_model=?,active_effort=?,active_phase='running',active_started=?,active_call=NULL,
    active_owner=?,active_workspace=?,active_clear_revision=?,active_turn_count=?,active_partial=NULL,active_end=NULL,active_restored=NULL,active_additions=? WHERE singleton=1`)
    .run(conversationId,Number(!!privateMode||this.private(row)),id,message,Number(onDevice),JSON.stringify(files),chosen??modelId??null,effort??null,new Date().toISOString(),process.pid,this.workspaceKey,cleared,this.turnCount(conversationId),additions.length?JSON.stringify(additions):null);
   return conversationId;
 }
 /** Binds one direct user turn including message and canonical session, and excludes a duplicate receipt. `here`: also one that stays on this computer. */
 canPlan(id:string,conversationId:string,message:string,here=false):boolean{
  const row=this.row();
  return this.canCommit(id)&&row.conversation_id===conversationId&&saidIn(row)===message&&
    this.turnCount(conversationId)===Number(row.active_turn_count??0)&&(here||row.active_private!==1);
 }
 /** `message` is all that the answer is about. What was added meanwhile makes it an answer to something else. */
 canCommit(id:string,conversationId?:string,message?:string):boolean{
  const row=this.row();return row.active_id===id&&row.active_phase==="running"&&row.active_workspace===this.workspaceKey&&(conversationId===undefined||row.conversation_id===conversationId)&&(message===undefined||saidIn(row)===message);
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
 /** For the case that Solum ends in the middle. Never while it is incognito, and never for a turn that is over. */
 keepPartial(id:string,partial:string):void{
  if(!isIncognito(this.db))this.db.sqlite.prepare("UPDATE home_conversation SET active_partial=? WHERE singleton=1 AND active_id=? AND active_phase IN ('running','waiting','cancelling')").run(partial||null,id);
 }
 /** A stopped turn stands below the conversation until something else is asked. Then it takes its place in it, marked as not complete.
  * The same message again is a new try of it, and takes the place of what there was. */
 private settleLeft(row:Row,conversationId:string,next:string):void {
  if(typeof row.active_id!=="string"||row.active_phase!=="interrupted"||saidIn(row)===next)return;
  const reply=String(row.active_partial??""),ids=list(row.active_files);
  // Without a word of an answer, and with its words back in the draft, nothing is lost.
  if(!reply&&row.active_restored===1)return;
  const names=new Map(ids.length?this.db.listAttachments().map(({id,name})=>[id,name]):[]),model=typeof row.active_model==="string"?row.active_model:undefined;
  const kept=this.conversations.addInTransaction(conversationId,{message:saidIn(row),reply,modelUsed:model??"auto",modelId:model,onDevice:row.active_private===1,context:[],
   files:ids.flatMap(id=>names.has(id)?[{id,name:names.get(id)!}]:[]),unfinished:row.active_end==="stopped"?"stopped":"interrupted",...(row.active_private_mode===1&&{privateMode:true as const})});
  if(kept)this.questions.became(idsOf(row),this.conversations.lastTurn(conversationId));
 }
 private interrupt(row:Row,{partial,end}:Left):void {
  // Restore only the draft this claim cleared. Never overwrite edits from another window. What came from a phone was never in the draft here.
  const restores=row.revision===row.active_clear_revision&&row.draft===""&&!this.questions.get(String(row.active_id));
  // An answer that was thrown away takes with it what was written down of it.
  if(row.active_partial&&!partial)this.db.markScrubNeeded();
  if(restores){
   this.db.sqlite.prepare("UPDATE home_conversation SET draft=?,draft_private=?,draft_private_mode=?,draft_files=?,revision=revision+1 WHERE singleton=1")
    .run(saidIn(row),Number(row.active_private??0),Number(row.active_private_mode??0),String(row.active_files??"[]"));
  }
  this.db.sqlite.prepare("UPDATE home_conversation SET active_phase='interrupted',active_call=NULL,active_owner=NULL,active_partial=?,active_end=?,active_restored=? WHERE singleton=1").run(partial||null,end,Number(restores));
 }
 finish(id:string,success:boolean,left:Left={partial:"",end:"interrupted"}):void{
  this.db.transaction(()=>{
   // While Solum is incognito, nothing of the shared conversation is written. What the session stopped is settled when it is left.
   if(isIncognito(this.db))return;
   const row=this.row();if(row.active_id!==id)return;
   // If persistence completed just before disconnect/crash, do not restore the already-answered message.
   if(success||this.turnCount(row.conversation_id as string|null)>Number(row.active_turn_count??0))this.answered(row);
   else this.interrupt(row,left);
  });
 }
 /** Digest of chat-only scope and generation; no chat text or IDs returned publicly. */
 resetPreview(){
  const row=this.row();
  if(activeBusy(row))throw conflict("Stop the active turn before clearing chat history.");
  const chat=this.db.sqlite.prepare("SELECT id,updated_at,imported_from FROM conversations ORDER BY id").all();
  const turns=this.db.sqlite.prepare("SELECT conversation_id,count(*) AS n,max(id) AS last FROM conversation_turns GROUP BY conversation_id ORDER BY conversation_id").all();
  const queue=this.db.sqlite.prepare("SELECT id,conversation_id,state FROM chat_queue ORDER BY id").all();
  const next=this.next.list();
  if(queue.some(x=>x.state==="sending"))throw conflict("Wait for the queued chat attempt to finish before clearing history.");
  const files=this.db.sqlite.prepare("SELECT id FROM attachments WHERE record_id IS NULL ORDER BY id").all();
  const digest=createHash("sha256").update(JSON.stringify([this.workspaceKey,row.revision,chat,turns,queue,files,next.map(({id,revision,state})=>[id,revision,state])])).digest("hex");
  return{digest,conversations:chat.length,imported:chat.filter(x=>x.imported_from!==null).length,turns:turns.reduce((n,x)=>n+Number(x.n),0),queued:queue.length+next.length,files:files.length};
 }
 reset(expectedDigest:string):void{
  this.db.transaction(()=>{
   if(this.resetPreview().digest!==expectedDigest)throw conflict("Chat history changed. Review the clear count again.");
   // Only chat tables cascade. Records with their files, captures, memory and other workspace data are untouched.
   this.db.sqlite.exec("DELETE FROM chat_queue; DELETE FROM home_next; DELETE FROM conversation_turns; DELETE FROM conversations;");
   // What was put into a chat has no other place where anybody could find or remove it.
   dropAllChatFiles(this.db);
   this.db.sqlite.exec("UPDATE home_conversation SET initialized=1,legacy_history=0,conversation_id=NULL,draft='',draft_private=0,draft_files='[]',draft_model=NULL,draft_effort=NULL,draft_private_mode=0,revision=revision+1,"+clearActive+" WHERE singleton=1");
   this.db.markScrubNeeded();
  });
  this.db.removeDeletedFiles({scrub:false});
  this.db.flushScrub();
 }
}

export type SentMessage=Omit<NextRow,"number"|"state">&{number?:number};
export interface HomeAttempt {
 id:string;controller:AbortController;live:TurnLive;waiting?:ToolCall;tools?:ToolStep[];
 /** What was chosen for it. Only a message with the same choices can join it. */
 choices:string;
 /** Stops only the request that is out now, because the same turn asks again with more. */
 round?:AbortController;
 /** It has waited and went out by itself, so nobody gets its error. */
 next?:NextRow;
 /** The same of one that was sent and went out at once, and the number of the last one that was there before it. */
 sent?:SentMessage;after?:number;
 /** Its request was stopped once and asked again, so nobody can say any more that no service has got it. */
 again?:boolean;
}
/** Active controller belongs to this daemon, independent of HTTP client/window lifetime. */
export class HomeConversationController {
 readonly store:HomeConversationStore;
 attempt?:HomeAttempt;
 private failed?:{id:string;problem:SolumText};
 private preview?:{token:string;digest:string;until:number};
 constructor(private readonly ctx:SolumContext){this.store=new HomeConversationStore(ctx.db,ctx.workspaceKey,ctx.holdsWorkspace);
  // Solum has just started. The message before it may be over or not, and time has passed, so nothing goes out before the user says so.
  if(!this.store.busy)this.store.next.holdAll(NEXT_HELD.closed);
 }
 state(part?:ChatPart){
  this.settle();
  const state=this.store.state(id=>this.ctx.chatQueue.of(id),this.attempt?.waiting,this.attempt?.tools,this.attempt?.live,part);
  if(state.active?.phase==="interrupted"&&state.active.id===this.failed?.id)state.active.problem=this.failed.problem;
  return state;
 }
 begin(id:string,choices:string,next?:NextRow):HomeAttempt{
  const {db}=this.ctx,controller=new AbortController(),live=new TurnLive(id,controller.signal,partial=>void db.writing(async()=>this.store.keepPartial(id,partial)).catch((error:Error)=>console.error(`An answer that is written could not be kept yet: ${error.message}`)));
  this.failed=undefined;
  return this.attempt={id,controller,live,choices,next};
 }
 /** Only what the user has stopped, or what broke off, keeps its text. An answer that Solum does not take goes away with it. */
 end(attempt:HomeAttempt,success:boolean,error?:unknown):void{
  const stopped=attempt.controller.signal.aborted,broke=error instanceof ModelError&&(error.kind==="timeout"||!!error.uncertain);
  const partial=stopped||broke?attempt.live.partial:"";
  if(success||stopped||partial||!attempt.next||!this.store.giveBack(attempt.id,attempt.next,{reason:whyBack(error)}))this.store.finish(attempt.id,success,{partial,end:stopped?"stopped":"interrupted"});
  if(!success&&!stopped&&error instanceof ModelError)this.failed={id:attempt.id,problem:homeProblem(whyBack(error))};
  // What comes after it was most likely written with its answer in mind. When the user stops one, the next one goes on.
  if(!success&&!stopped)this.holdBehind(attempt.next??attempt.sent);
  this.over(attempt);
 }
 holdBehind(before?:{waits?:Waits}):void{
  this.store.next.holdAll(NEXT_HELD.before);
  // One that needs no connection has passed those that wait for it.
  if(before?.waits!=="here")this.store.next.holdOffline(NEXT_HELD.before);
 }
 /** Nobody got it, so it waits for a connection in its place, and the next try comes later. */
 wait(attempt:HomeAttempt,waits:Waits):boolean{
  const sent=attempt.next??attempt.sent;
  if(attempt.controller.signal.aborted||!sent||!this.store.giveBack(attempt.id,sent,{waits},attempt.after))return false;
  this.ctx.chatQueue.missed();
  this.over(attempt);
  return true;
 }
 /** Holds what waits for a connection once the choice in the settings, or one about privacy, is not the one that it was sent with. */
 settle():void{
  if(isIncognito(this.ctx.db))return;
  const policy=policyNow(this.ctx.db);
  this.store.next.settle(({waits,policy:sent})=>waits&&waits!=="here"&&this.ctx.chatQueue.ended(waits.consent)||(sent!==policy?{key:NEXT_HELD.privacy}:undefined));
 }
 private over(attempt:HomeAttempt):void{
  attempt.live.end();
  if(this.attempt===attempt)this.attempt=undefined;
  queueMicrotask(()=>this.free?.());
 }
 /** Something of the choice changed, or it is gone: what is asked about it now says nothing any more. */
 judging=new Map<string,AbortController>();
 forget(id:string):void{this.judging.get(id)?.abort();this.judging.delete(id);}
 /** Lets the next one go. Set by whoever can send. */
 free?:()=>void;
 /** One that waited is looked at right before it goes out. */
 going=false;
 /** The next look at whether one that waits for a connection can go. */
 look?:NodeJS.Timeout;
 /** Whether it goes into the running answer from here on. That is asked again, unless something outside can have been changed by it. */
 join(next:NextRow):boolean{
  const attempt=this.attempt;
  if(!attempt||!this.joinable(next)||!this.store.join(attempt.id,next))return false;
  attempt.live.text(undefined);attempt.round?.abort();return true;
 }
 joinable(next:NextRow):boolean{const {attempt}=this;return !!attempt&&attempt.choices===choicesOf(next)&&!attempt.waiting&&!attempt.live.acted&&!attempt.controller.signal.aborted&&this.store.canCommit(attempt.id);}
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
/** Why a message that went out by itself waits again. Only a certain "nobody got it" leaves out that it may have arrived. */
function whyBack(error:unknown):string|SolumText {
 if(error===undefined)return {key:"This was stopped while it was on its way, so it may have arrived. Solum does not send it again by itself."};
 if(!(error instanceof Error)||!(error instanceof ModelError||error instanceof HttpError||error instanceof TypeError||textOf(error))){console.error("A message could not be answered:",error);return {key:"Something went wrong in Solum. Its log says more."};}
 const reason=reasonOf(error);
 return error instanceof ModelError&&!error.unsent&&["offline","timeout","stopped"].includes(error.kind)?{key:NEXT_HELD.unsure,params:{reason}}:reason;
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
