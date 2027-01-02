import { createHash,randomUUID } from "node:crypto";
import { AnswerFeedbackStore,DeviceQuestions,HOME_TURN_COLUMNS,HOME_TURN_TABLES,LOCAL_MODEL,ModelError,homeProblem,needsNoAccount,programsAtOnce,reasonOf,textOf,Conversations,getSettings,isChoosing,namesPrivateProject,dropAllChatFiles,installHomeConversationSchema,isIncognito,type AttachmentMeta,type QueuedMessage,type ToolCall,type ToolStep,type OneDb,type HomeConversationState,type HomeDraft,type HomeActive,type Effort,type Unfinished,type SolumText,type ConversationTurn,type ChatPart } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { TurnLive } from "./homeLive.js";
import { choicesOf,NextMessages,NEXT_HELD,policyNow,shownNext,type NewNext,type NextRow,type Waits } from "./homeNext.js";
import { workTitle,type StoppedWork } from "./homeWorks.js";

type Row=Record<string,unknown>;
const conflict=(reason:string)=>new HttpError(409,reason);
const list=(raw:unknown):string[]=>JSON.parse(typeof raw==="string"?raw:"[]") as string[];
const activeBusy=(row:Row)=>typeof row.active_id==="string"&&row.active_phase!=="interrupted";
const clearActive=[...HOME_TURN_COLUMNS.split(","),"active_clear_revision","active_turn_count"].map(column=>column+"=NULL").join(",");
/** What a turn without an answer leaves: the text that was there, and what ended it. */
interface Left {partial:string;end:Unfinished}
type Addition={id:string;message:string};
/** Who answers a message, as it was when that was sent. */
export type Who=Pick<NextRow,"onDevice"|"chosen">;
/** What the running turn answers, each by the number that it had while it waited. */
const idsOf=(row:Row)=>[String(row.active_id),...additionsOf(row).map(({id})=>id)];
const additionsOf=(row:Row)=>JSON.parse(typeof row.active_additions==="string"?row.active_additions:"[]") as Addition[];
/** The running message with all that was added to it, as it goes to a model and into the conversation. */
const saidIn=(row:Row)=>[String(row.active_message??""),...additionsOf(row).map(({message})=>message)].join("\n\n");
/** More turns than a conversation has: none of them is the answer yet. */
const NO_ANSWER_YET=1_000_000_000;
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
 /** Why a turn got no answer, and the same once it stands in the conversation. Only as long as Solum runs. */
 private readonly failed=new Map<string,SolumText>();
 private readonly reasons=new Map<number,SolumText>();
 /** So many answers are made at one time. */
 most=programsAtOnce();
 /** Whoever is chosen by itself is a model on this computer, because there is no other one that may be asked. */
 onlyHere=false;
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
   for(const turn of this.going())if(sole||turn.active_workspace!==workspaceKey||!alive(turn.active_owner)){
    if(turn.active_answer!==null)this.answered(turn);
    else{
     this.interrupt(turn,{partial:String(turn.active_partial??""),end:turn.active_phase==="cancelling"?"stopped":"interrupted"});
     // What waits for a connection was written after it, unless it needed none.
     if(turn.active_private!==1&&turn.active_model!==LOCAL_MODEL)this.next.holdOffline(NEXT_HELD.closed);
    }
   }
  });
 }
 /** An answer is being made, here or by another solumd that is alive. */
 get busy():boolean{return this.going().length>0;}
 private row():Row{return this.db.sqlite.prepare("SELECT * FROM home_conversation WHERE singleton=1").get()!}
 /** Those that began before the newest one. */
 private asides():Row[]{return this.db.sqlite.prepare("SELECT * FROM home_aside ORDER BY active_started,rowid").all()}
 private all():Row[]{const row=this.row();return [...this.asides(),...(typeof row.active_id==="string"?[row]:[])];}
 private going():Row[]{return this.all().filter(activeBusy);}
 private turn(id:string):Row|undefined{return this.all().find(row=>row.active_id===id);}
 /** Changes the turn wherever it stands, when it is as `when` says. Whether it was comes back. */
 private change(id:string,set:string,values:(string|number|null)[]=[],when="1=1",...of:(string|number)[]):boolean{
  return HOME_TURN_TABLES.some(table=>Number(this.db.sqlite.prepare(`UPDATE ${table} SET ${set} WHERE active_id=? AND (${when})`).run(...values,id,...of).changes)>0);
 }
 private clear(id:string):void{
  this.db.sqlite.prepare("DELETE FROM home_aside WHERE active_id=?").run(id);
  this.db.sqlite.prepare("UPDATE home_conversation SET "+clearActive+" WHERE singleton=1 AND active_id=?").run(id);
 }
 /** Only a model on this computer may answer it, and there is room for one of those at a time. The search of Solum itself needs none. */
 private needsThisComputer({onDevice,chosen}:Who):boolean{return chosen!==LOCAL_MODEL&&(isChoosing(chosen)?onDevice||this.onlyHere:needsNoAccount(chosen));}
 /** Why one more cannot be answered now. Undefined: it can. */
 full(next:Who,going=this.going()):"room"|"here"|undefined{
  if(this.needsThisComputer(next)&&going.some(row=>this.needsThisComputer({onDevice:row.active_private===1,chosen:String(row.active_model)})))return "here";
  return going.length<this.most?undefined:"room";
 }
 room(next:Who):boolean{return !this.full(next);}
 private rawDraft(row=this.row()):Omit<HomeDraft,"attachments">{
  return {value:String(row.draft),onDevice:row.draft_private===1,attachmentIds:list(row.draft_files),revision:Number(row.revision),...(typeof row.draft_model==="string"&&{modelId:row.draft_model}),...(typeof row.draft_effort==="string"&&{effort:row.draft_effort as Effort}),...(row.draft_private_mode===1&&{privateMode:true as const})};
 }
 /** Private mode for all of the conversation. It counts for the message that is being answered too. */
 private(row=this.row()):boolean{return row.private_mode===1}
 /** Whether a message goes out in private mode: by its draft, the conversation, or a private project that it names. */
 wantsPrivate(message:string):boolean{const row=this.row();return row.draft_private_mode===1||this.private(row)||namesPrivateProject(this.db,message);}
 /** Whether what is asked for a running turn is. What it began with holds until its end, and the conversation can become private meanwhile. */
 answersPrivately(id:string):()=>boolean{const began=this.turn(id)?.active_private_mode===1;return ()=>began||this.private();}
 setPrivate(on:boolean):void{this.db.sqlite.prepare("UPDATE home_conversation SET private_mode=? WHERE singleton=1").run(Number(on));}
 draft(row=this.row()):HomeDraft{
  const raw=this.rawDraft(row),byId=new Map((raw.attachmentIds.length?this.db.listAttachments():[]).map(item=>[item.id,item]));
  return {...raw,attachments:raw.attachmentIds.map(id=>byId.get(id)).filter((item):item is AttachmentMeta=>!!item)};
 }
 /** In the transaction that puts its answer into the conversation: which turn of it that is. */
 kept(id:string,answer:number|undefined):void{
  if(answer===undefined)return;
  this.change(id,"active_answer=?",[answer]);
  this.db.sqlite.prepare("UPDATE home_conversation SET active_turn_count=0 WHERE singleton=1 AND active_id=?").run(id);
 }
 /** Its answer is in the conversation. */
 private answered(row:Row):void {
  if(row.active_answer!==null)this.questions.became(idsOf(row),Number(row.active_answer));
  this.clear(String(row.active_id));
 }
 private turns(conversationId:string,turns:ConversationTurn[],devices:Map<number,string>):HomeConversationState["turns"]{
  const rated=new Map(this.ratings.list({conversationId}).map(({turnId,id,rating,reason})=>[turnId,{id,rating,...(reason&&{reason})}]));
  return turns.map(turn=>({...turn,...(rated.has(turn.id!)&&{rated:rated.get(turn.id!)!}),...(devices.has(turn.id!)&&{device:devices.get(turn.id!)!}),...(turn.unfinished&&this.reasons.has(turn.id!)&&{problem:this.reasons.get(turn.id!)!})}));
 }
 because(id:string,why:SolumText):void{this.failed.set(id,why);}
 state(queue:(id:string)=>QueuedMessage[],attempt:(id:string)=>Pick<HomeAttempt,"waiting"|"tools"|"live">|undefined=()=>undefined,part?:ChatPart):HomeConversationState{
  const row=this.row(), id=row.conversation_id as string|null,conversation=id?this.conversations.get(id):null;
  const from=this.questions.from(),device=(id:string)=>from.ids.has(id)?{device:from.ids.get(id)!}:{};
  const shown=(row:Row):HomeActive=>{
   const id=String(row.active_id),{waiting,tools,live}=attempt(id)??{},interrupted=row.active_phase==="interrupted";
   return {id,message:String(row.active_message),onDevice:row.active_private===1,
    phase:row.active_phase as HomeActive["phase"],startedAt:String(row.active_started),...(typeof row.active_model==="string"&&{modelId:row.active_model}),...(typeof row.active_effort==="string"&&{effort:row.active_effort as Effort}),...(waiting&&waiting.id===row.active_call&&{waiting}),...(tools?.length&&{tools}),...(row.active_private_mode===1&&{privateMode:true as const}),...device(id),...(additionsOf(row).length&&{additions:additionsOf(row).map(item=>({...item,...device(item.id)}))}),
    ...(live?live.state():interrupted&&typeof row.active_partial==="string"&&{partial:row.active_partial}),...(interrupted&&row.active_end==="stopped"&&{end:"stopped" as const}),...(interrupted&&this.filesOf(row)),...(interrupted&&this.failed.has(id)&&{problem:this.failed.get(id)!})};
  };
  const active=typeof row.active_id==="string"?shown(row):undefined,beside=this.asides().map(shown);
  const covered=getSettings(this.db).privacy.privateMode?"settings" as const:this.private(row)?"conversation" as const:undefined;
  const going=this.going(),waitsFor=(item:NextRow)=>going.some(turn=>turn.active_id===item.addsTo)?"answer" as const:this.full(item,going);
  const next=this.next.list().map(item=>{const why=item.state==="waiting"?waitsFor(item):undefined;return {...shownNext(item),...(why&&{waitsFor:why}),...device(item.id)};});
  const end=conversation&&part?this.conversations.end(conversation.id,part):undefined;
  return{...(covered&&{privateMode:covered}),workspaceKey:this.workspaceKey,legacyHistory:row.legacy_history===1,conversation,turns:conversation?this.turns(conversation.id,end?.turns??this.conversations.turns(conversation.id),from.turns):[],...(end?.earlier.count&&{earlier:{count:end.earlier.count,...(end.earlier.here&&{here:true as const})}}),queue:conversation?queue(conversation.id):[],draft:this.draft(row),active,...(beside.length&&{beside}),...(next.length&&{next})};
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
 /** The number is the one that it has among those that wait, for the case that it has to. */
 claim(message:string,onDevice:boolean,files:string[],expected:number,modelId?:string,chosen=modelId??"auto",effort?:Effort,privateMode=false):{id:string;conversationId:string;number:number}{
  return this.db.transaction(()=>{
   const row=this.row();
   if(!this.room({onDevice,chosen}))throw conflict("Solum is answering as much as it can at one time.");
   this.sentDraft(row,message,onDevice,files,expected,modelId,effort);
   const id=randomUUID(),conversationId=this.begin({id,message,onDevice,files,modelId,chosen,effort,privateMode:privateMode||row.draft_private_mode===1},[],{asked:true});
   this.db.sqlite.prepare("UPDATE home_conversation SET draft='',draft_private=0,draft_private_mode=0,draft_files='[]',revision=revision+1,active_clear_revision=? WHERE singleton=1").run(expected+1);
   return{id,conversationId,number:this.next.reserve()};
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
 /** Its turn begins, and it does not wait any more, both or neither. Undefined when it is not the same any more as when it was looked at, or there is no room. */
 claimNext(next:NextRow):{conversationId:string;message:string;files:string[];stopped:StoppedWork[]}|undefined{
  return this.db.transaction(()=>{
   const now=this.next.get(next.id);
   if(isIncognito(this.db)||!now||now.state==="held"||now.state!==next.state||now.revision!==next.revision||!this.room(now))return;
   const along=this.next.along(now),files=[...new Set([now,...along].flatMap(item=>item.files.map(({id})=>id)))],{revision}=this.row();
   for(const {id} of [now,...along])this.next.take(id);
   const conversationId=this.begin({...now,files,privateMode:now.help.privateMode},along.map(({id,message})=>({id,message})),{writtenAt:now.createdAt});
   this.db.sqlite.prepare("UPDATE home_conversation SET active_clear_revision=? WHERE singleton=1 AND active_id=?").run(Number(revision),now.id);
   return{conversationId,message:saidIn(this.turn(now.id)!),files,stopped:[now,...along].flatMap(({help})=>help.stopped??[])};
  });
 }
 /** It goes into a running answer, as long as that is still made. */
 join(id:string,next:NextRow):boolean{
  return this.db.transaction(()=>{
   const now=this.next.get(next.id);
   if(!this.takesMore(id)||now?.state!=="waiting"||now.revision!==next.revision)return false;
   // What was found to belong to this one belongs to the running message too.
   const all=[now,...this.next.along(now)];
   for(const item of all)this.next.take(item.id);
   this.addTo(id,all.map(({id,message})=>({id,message})),all.flatMap(item=>item.files.map(({id})=>id)));
   return true;
  });
 }
 /** The same of a message that has begun as a turn of its own. The other one is then what the user has asked for last. */
 merge(id:string,to:string):boolean{
  return this.db.transaction(()=>{
   const row=this.turn(id);
   if(!row||id===to||!this.takesMore(id)||!this.takesMore(to))return false;
   this.clear(id);
   this.addTo(to,[{id,message:String(row.active_message)},...additionsOf(row)],list(row.active_files));
   this.toFront(to);
   return true;
  });
 }
 private takesMore(id:string):boolean{return !isIncognito(this.db)&&this.canCommit(id)&&this.turn(id)!.active_answer===null;}
 private addTo(id:string,additions:Addition[],files:string[]):void{
  const row=this.turn(id)!;
  this.change(id,"active_additions=?,active_files=?,active_partial=NULL",[JSON.stringify([...additionsOf(row),...additions]),JSON.stringify([...new Set([...list(row.active_files),...files])])]);
 }
 /** What a running turn answers now, and how. */
 running(id:string):{message:string;files:string[];onDevice:boolean;privateMode:boolean}|undefined{
  const row=this.turn(id);return row&&{message:saidIn(row),files:list(row.active_files),onDevice:row.active_private===1,privateMode:row.active_private_mode===1};
 }
 /** A message that went out by itself and got no answer waits again, with the reason, because nobody was there to be told. One that
  * nobody got can wait for a connection instead, with what it may do then, and what was sent after it stays behind it. One that belongs
  * to a running answer which cannot take it any more goes out when that is over. */
 giveBack(id:string,next:SentMessage,to:{reason:string|SolumText}|{waits:Waits}|{behind:string}):boolean{
  return this.db.transaction(()=>{
   const row=this.turn(id);
   if(isIncognito(this.db)||!row||row.active_answer!==null)return false;
   const behind="behind" in to?to.behind:undefined,ids=list(row.active_files),names=new Map(ids.length?this.db.listAttachments().map(({id,name})=>[id,name]):[]);
   if(row.active_partial)this.db.markScrubNeeded();
   this.next.insert({...next,..."reason" in to&&{reason:to.reason},..."waits" in to&&{waits:to.waits},help:{...next.help,...(row.active_private_mode===1&&{privateMode:true as const})},message:saidIn(row),files:ids.map(id=>({id,name:names.get(id)??""})),state:"waits" in to?"offline":behind?"waiting":"held",revision:next.revision+1});
   if("waits" in to)this.next.waitBehind();
   this.clear(id);
   if(behind){this.next.belongs(id,next.revision+1,behind);if(this.turn(behind))this.toFront(behind);}
   return true;
  });
 }
 /** Makes it a running turn, beside those that are running. The newest message is the one in front. The caller holds the transaction.
  * `asked`: the user has just sent it, so what has no answer takes its place in the conversation. What the user stopped never waits for that. */
 private begin({id,message,onDevice,files,modelId,chosen,effort,privateMode}:{id:string;message:string;onDevice:boolean;files:string[];modelId?:string;chosen:string;effort?:Effort;privateMode?:boolean},additions:Addition[],{asked,writtenAt}:{asked?:true;writtenAt?:string}):string {
   const row=this.row();
   let conversationId=row.conversation_id as string|null;
   if(conversationId && Number(this.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue WHERE conversation_id=?").get(conversationId)!.n)>0)
     throw conflict("A message of the shared conversation still waits. Resolve it before sending another.");
   if(!conversationId)conversationId=this.conversations.touch(undefined,message,modelId,onDevice);
   if(!conversationId)throw conflict("The shared conversation is unavailable.");
   this.db.sqlite.prepare("UPDATE home_conversation SET conversation_id=? WHERE singleton=1").run(conversationId);
   const said=[message,...additions.map(item=>item.message)].join("\n\n");
   for(const left of this.all())if(!activeBusy(left)){
    // The same message again is a new try of it, and takes the place of what there was.
    if(saidIn(left)===said)this.clear(String(left.active_id));
    else if(asked||left.active_end==="stopped")this.settleLeft(left,conversationId);
   }
   this.db.sqlite.prepare(`INSERT INTO home_aside(${HOME_TURN_COLUMNS}) VALUES(${HOME_TURN_COLUMNS.split(",").map(()=>"?").join(",")})`)
    .run(id,message,Number(onDevice),JSON.stringify(files),chosen,effort??null,"running",new Date().toISOString(),null,process.pid,this.workspaceKey,null,null,null,additions.length?JSON.stringify(additions):null,Number(!!privateMode||this.private(row)),null);
   if(!activeBusy(row)||!writtenAt||writtenAt>=String(row.active_started))this.toFront(id);
   return conversationId;
 }
 /** The one that the conversation shows at its end. Whatever stood there goes on beside it. */
 private toFront(id:string):void {
  const row=this.row();
  if(row.active_id===id)return;
  if(typeof row.active_id==="string")this.db.sqlite.exec(`INSERT INTO home_aside(${HOME_TURN_COLUMNS}) SELECT ${HOME_TURN_COLUMNS} FROM home_conversation WHERE singleton=1`);
  this.db.sqlite.exec("UPDATE home_conversation SET "+clearActive+" WHERE singleton=1");
  // An earlier Solum that opens the workspace after a crash takes it for answered when the conversation has more turns than this says.
  // Others are answered beside it, so the turns themselves cannot tell. `kept` does.
  this.db.sqlite.prepare(`UPDATE home_conversation SET (${HOME_TURN_COLUMNS})=(SELECT ${HOME_TURN_COLUMNS} FROM home_aside WHERE active_id=?),active_turn_count=${NO_ANSWER_YET} WHERE singleton=1`).run(id);
  this.db.sqlite.prepare("DELETE FROM home_aside WHERE active_id=?").run(id);
 }
 /** Binds one direct user turn including message and canonical session, and excludes a duplicate receipt. `here`: also one that stays on this computer. */
 canPlan(id:string,conversationId:string,message:string,here=false):boolean{
  const row=this.turn(id);
  return !!row&&this.canCommit(id,conversationId,message)&&row.active_answer===null&&(here||row.active_private!==1);
 }
 /** `message` is all that the answer is about. What was added meanwhile makes it an answer to something else. */
 canCommit(id:string,conversationId?:string,message?:string):boolean{
  const row=this.turn(id);return row?.active_phase==="running"&&row.active_workspace===this.workspaceKey&&(conversationId===undefined||this.row().conversation_id===conversationId)&&(message===undefined||saidIn(row)===message);
 }
 waiting(id:string,call:string):void {
  if(!this.change(id,"active_phase='waiting',active_call=?",[call],"active_phase='running'"))throw conflict("The shared turn is no longer active.");
 }
 resume(id:string,call:string):void {
  if(!this.change(id,"active_phase='running',active_call=NULL",[],"active_phase='waiting' AND active_call=?",call))throw conflict("This question is no longer open.");
 }
 cancelling(id:string):void{
  if(!this.change(id,"active_phase='cancelling'",[],"active_phase IN ('running','waiting')"))throw conflict("The shared turn is no longer active.");
 }
 /** For the case that Solum ends in the middle. Never while it is incognito, and never for a turn that is over. */
 keepPartial(id:string,partial:string):void{
  if(!isIncognito(this.db))this.change(id,"active_partial=?",[partial||null],"active_phase IN ('running','waiting','cancelling')");
 }
 /** A turn without an answer stands at the end of the conversation until something else is asked. Then it takes its place in it, marked as not complete. */
 private settleLeft(row:Row,conversationId:string):void {
  const reply=String(row.active_partial??""),ids=list(row.active_files);
  this.clear(String(row.active_id));
  // Without a word of an answer, and with its words back in the draft, nothing is lost.
  if(!reply&&row.active_restored===1)return;
  const names=new Map(ids.length?this.db.listAttachments().map(({id,name})=>[id,name]):[]),model=typeof row.active_model==="string"?row.active_model:undefined;
  const kept=this.conversations.addInTransaction(conversationId,{message:saidIn(row),reply,modelUsed:model??"auto",modelId:model,onDevice:row.active_private===1,context:[],
   files:ids.flatMap(id=>names.has(id)?[{id,name:names.get(id)!}]:[]),unfinished:row.active_end==="stopped"?"stopped":"interrupted",...(row.active_private_mode===1&&{privateMode:true as const})});
  if(!kept)return;
  const turn=this.conversations.lastTurn(conversationId),why=this.failed.get(String(row.active_id));
  this.questions.became(idsOf(row),turn);
  if(why&&turn!==undefined)this.reasons.set(turn,why);
 }
 /** What is left of the files of a message. */
 private filesOf(row:Row):{files:string[]}|undefined {
  const ids=list(row.active_files),known=new Set((ids.length?this.db.listAttachments():[]).map(({id})=>id)),files=ids.filter(id=>known.has(id));
  return files.length?{files}:undefined;
 }
 /** Puts a turn that has no answer into the conversation now, and not only once something else is asked. The caller knows that nobody
  * answers it: one that still says so is from this Solum, which could not write its end. */
 putAway(id:string):boolean {
  return this.db.transaction(()=>{
   const row=this.turn(id),conversationId=this.row().conversation_id;
   if(isIncognito(this.db)||!row||typeof conversationId!=="string")return false;
   if(!activeBusy(row))this.settleLeft(row,conversationId);
   else if(row.active_owner===process.pid&&row.active_workspace===this.workspaceKey)this.interrupt(row,{partial:String(row.active_partial??""),end:"stopped"});
   else return false;
   return true;
  });
 }
 private interrupt(row:Row,{partial,end}:Left):void {
  const id=String(row.active_id),front=this.row();
  // An answer that was thrown away takes with it what was written down of it.
  if(row.active_partial&&!partial)this.db.markScrubNeeded();
  this.change(id,"active_phase='interrupted',active_call=NULL,active_owner=NULL,active_partial=?,active_end=?",[partial||null,end]);
  if(front.active_id!==id){
   // Something else was asked after it. One that the user has stopped needs nothing more from them, another one still says why it has no answer.
   if(end==="stopped"&&front.conversation_id!==null)this.settleLeft(this.turn(id)!,String(front.conversation_id));
   return;
  }
  // Restore only the draft this claim cleared. Never overwrite edits from another window. What came from a phone was never in the draft here.
  // Who stops an answer that had begun has read enough and writes something new: the message stands in the conversation with what there is of it.
  const restores=row.revision===row.active_clear_revision&&row.draft===""&&!this.questions.get(id)&&!(end==="stopped"&&partial);
  if(restores){
   this.db.sqlite.prepare("UPDATE home_conversation SET draft=?,draft_private=?,draft_private_mode=?,draft_files=?,revision=revision+1 WHERE singleton=1")
    .run(saidIn(row),Number(row.active_private??0),Number(row.active_private_mode??0),String(row.active_files??"[]"));
  }
  this.change(id,"active_restored=?",[Number(restores)]);
 }
 finish(id:string,success:boolean,left:Left={partial:"",end:"interrupted"}):void{
  this.db.transaction(()=>{
   // While Solum is incognito, nothing of the shared conversation is written. What the session stopped is settled when it is left.
   if(isIncognito(this.db))return;
   const row=this.turn(id);if(!row)return;
   // If persistence completed just before disconnect/crash, do not restore the already-answered message.
   if(success||row.active_answer!==null)this.answered(row);
   else this.interrupt(row,left);
  });
 }
 /** Digest of chat-only scope and generation; no chat text or IDs returned publicly. */
 resetPreview(){
  const row=this.row();
  if(this.busy)throw conflict("Stop the active turn before clearing chat history.");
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
   this.db.sqlite.exec("DELETE FROM chat_queue; DELETE FROM home_next; DELETE FROM home_aside; DELETE FROM conversation_turns; DELETE FROM conversations;");
   // What was put into a chat has no other place where anybody could find or remove it.
   dropAllChatFiles(this.db);
   this.db.sqlite.exec("UPDATE home_conversation SET initialized=1,legacy_history=0,conversation_id=NULL,draft='',draft_private=0,draft_files='[]',draft_model=NULL,draft_effort=NULL,draft_private_mode=0,revision=revision+1,"+clearActive+" WHERE singleton=1");
   this.db.markScrubNeeded();
  });
  this.db.removeDeletedFiles({scrub:false});
  this.db.flushScrub();
 }
}

export type SentMessage=Omit<NextRow,"state">;
export interface HomeAttempt {
 id:string;controller:AbortController;live:TurnLive;waiting?:ToolCall;tools?:ToolStep[];
 /** What was chosen for it. Only a message with the same choices can join it. */
 choices:string;
 /** Stops only the request that is out now, because the same turn asks again with more. */
 round?:AbortController;
 /** It has waited and went out by itself, so nobody gets its error. */
 next?:NextRow;
 /** The same of one that was sent and went out at once. */
 sent?:SentMessage;
 /** Its request was stopped once and asked again, so nobody can say any more that no service has got it. */
 again?:boolean;
 /** Its message belongs to another one, which answers it too. */
 given?:true;
 /** Somebody was asked already what its message does with the answers beside it. */
 judged?:true;
 /** The user was asked about a tool for it. What goes on from there is not asked again, so nothing can be added to it. */
 asked?:true;
 /** What was stopped because its message asks for it. */
 stopped?:StoppedWork[];
 /** What stands for it in the list of what goes on now. */
 activity?:string;
}
/** Active controller belongs to this daemon, independent of HTTP client/window lifetime. */
export class HomeConversationController {
 readonly store:HomeConversationStore;
 /** The turns that are answered now, each on its own, in the order in which they began. */
 readonly attempts=new Map<string,HomeAttempt>();
 private preview?:{token:string;digest:string;until:number};
 constructor(private readonly ctx:SolumContext){this.store=new HomeConversationStore(ctx.db,ctx.workspaceKey,ctx.holdsWorkspace);
  // Solum has just started. The message before it may be over or not, and time has passed, so nothing goes out before the user says so.
  if(!this.store.busy)this.store.next.holdAll(NEXT_HELD.closed);
 }
 state(part?:ChatPart){
  this.settle();
  return this.store.state(id=>this.ctx.chatQueue.of(id),id=>this.attempts.get(id),part);
 }
 /** The one that has asked the user this. */
 asking(call:string):HomeAttempt|undefined{return [...this.attempts.values()].find(({waiting})=>waiting?.id===call);}
 /** A chat of the older route is being answered. */
 get olderChat():boolean{const own=new Set([...this.attempts.values()].map(({activity})=>activity));return this.ctx.live.current().some(({id,kind})=>kind==="chat"&&!own.has(id));}
 begin(id:string,choices:string,next?:NextRow):HomeAttempt{
  const {db}=this.ctx,controller=new AbortController(),live=new TurnLive(id,controller.signal,partial=>void db.writing(async()=>this.store.keepPartial(id,partial)).catch((error:Error)=>console.error(`An answer that is written could not be kept yet: ${error.message}`)));
  const attempt:HomeAttempt={id,controller,live,choices,next};
  this.attempts.set(id,attempt);
  return attempt;
 }
 /** Only what the user has stopped, or what broke off, keeps its text. An answer that Solum does not take goes away with it. */
 end(attempt:HomeAttempt,success:boolean,error?:unknown):void{
  // While Solum is incognito, its row is not written. What the session has stopped is settled when it is left.
  if(isIncognito(this.ctx.db)){attempt.waiting=undefined;attempt.live.end();return;}
  const stopped=attempt.controller.signal.aborted,broke=error instanceof ModelError&&(error.kind==="timeout"||!!error.uncertain);
  const partial=stopped||broke?attempt.live.partial:"";
  try{
   if(success||stopped||partial||!attempt.next||!this.back(attempt,{reason:whyBack(error)}))this.store.finish(attempt.id,success,{partial,end:stopped?"stopped":"interrupted"});
   if(!success&&!stopped&&error instanceof ModelError)this.store.because(attempt.id,homeProblem(whyBack(error)));
   // When the user stops one, what comes after it goes on.
   if(!success&&!stopped)this.holdBehind(attempt.id,attempt.next);
  // Also when that cannot be written, nobody answers it any more, and its place is free.
  }finally{this.over(attempt);}
 }
 /** Its message waits again. When that cannot be written, its turn ends like any other. */
 private back({id,next,sent=next,stopped}:HomeAttempt,to:Parameters<HomeConversationStore["giveBack"]>[2]):boolean{
  if(!sent)return false;
  try{return this.store.giveBack(id,{...sent,help:{...sent.help,...(stopped?.length&&{stopped})}},to);}
  catch(error){console.error("A message could not wait again:",error);return false;}
 }
 /** It got no answer, so what belongs to it does not go out by itself. */
 holdBehind(id:string,next?:NextRow):void{
  this.store.next.holdFor(id,NEXT_HELD.before);
  // Those that waited for a connection behind it were most likely written with its answer in mind, and without one nobody could be asked.
  if(next?.state==="offline")this.store.next.holdOffline(NEXT_HELD.before);
 }
 /** Nobody got it, so it waits for a connection in its place, and the next try comes later. */
 wait(attempt:HomeAttempt,waits:Waits):boolean{
  if(attempt.controller.signal.aborted||!this.back(attempt,{waits}))return false;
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
  this.attempts.delete(attempt.id);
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
 /** Whether a message that is sent now goes out at once: there is room, and none that was sent before it could go now or waits for the connection that it needs too. */
 goesNow(next:Who&{waits?:Waits}):boolean{
  return !this.going&&this.store.room(next)&&!this.store.next.list().some(row=>row.state==="offline"?next.waits!=="here":row.state==="waiting"&&!this.isBehind(row)&&this.store.room(row));
 }
 /** The first one that can go out now. */
 ready(connected:()=>boolean):NextRow|undefined{
  return this.store.next.first(row=>!this.isBehind(row)&&this.store.room(row)&&
   // Nobody could be asked yet whether these belong together, so they arrive one after another.
   (row.state!=="offline"||![...this.attempts.values()].some(({next})=>next?.state==="offline")&&connected()));
 }
 /** It belongs to a running answer that could not take it any more, and goes out when that is over. */
 private isBehind({addsTo}:NextRow):boolean{return addsTo!==undefined&&this.attempts.has(addsTo);}
 /** Whether it goes into this running answer from here on. That is asked again, unless something outside can have been changed by it. */
 join(next:NextRow,to:string):boolean{
  const attempt=this.attempts.get(to);
  return !!attempt&&this.takes(attempt,choicesOf(next))&&this.store.join(to,next)&&this.askAgain(attempt);
 }
 /** Whether whoever answers a message may be told of another one: of each when it stays here, and otherwise only of what may leave this
  * computer as the message does. */
 private mayTell({onDevice,help}:Pick<NextRow,"onDevice"|"help">,other:{onDevice:boolean;privateMode:boolean}):boolean{
  return onDevice||!other.onDevice&&(!other.privateMode||!!help.privateMode||this.store.private());
 }
 /** The messages without an answer that this one can be about: those that are answered now, and those that wait in front of it for the same
  * model. Of one that is answered in another way only its title is told, as in the list of what runs. */
 before(next:Pick<NextRow,"id"|"onDevice"|"modelId"|"effort"|"help">,waiting:NextRow[]=[]):{id:string;message:string}[]{
  const choices=choicesOf(next);
  return [...[...this.attempts.values()].flatMap(({id,choices:own,controller})=>{
   const running=id!==next.id&&!controller.signal.aborted?this.store.running(id):undefined;
   return running&&this.mayTell(next,running)?[{id,message:own===choices?running.message:workTitle(running.message)}]:[];
  }),...waiting.flatMap(row=>row.state==="waiting"&&!row.addsTo&&(next.onDevice||row.modelId===next.modelId)&&this.mayTell(next,{onDevice:row.onDevice,privateMode:!!row.help.privateMode})?[{id:row.id,message:row.message}]:[])];
 }
 /** Whether it may still be asked what its message does with the answers beside it: once, and before anything was done for it. */
 open({id,judged,asked,given,live,controller}:HomeAttempt):boolean{return !judged&&!asked&&!given&&!live.acted&&!controller.signal.aborted&&this.attempts.has(id);}
 private takes(attempt:HomeAttempt,choices:string):boolean{return attempt.choices===choices&&!attempt.waiting&&!attempt.asked&&!attempt.live.acted&&!attempt.controller.signal.aborted&&this.store.canCommit(attempt.id);}
 /** Its message goes to the model once more, with all that the conversation has by now. */
 askAgain(attempt:HomeAttempt):true{attempt.live.text(undefined);attempt.round?.abort();return true;}
 /** A message that has begun as a turn of its own belongs to another running one: it goes into that answer, or out behind it. When that is
  * over by now, it is asked again itself, with what the other one has said. */
 give(attempt:HomeAttempt,to:string):void{
  // What was done for it already would be done once more.
  if(attempt.live.acted)return;
  const other=this.attempts.get(to);
  if(!other||other===attempt||attempt.controller.signal.aborted)return void this.askAgain(attempt);
  if(this.takes(other,attempt.choices)&&this.store.merge(attempt.id,to))this.askAgain(other);
  else if(!this.back(attempt,{behind:to}))return void this.askAgain(attempt);
  attempt.given=true;attempt.controller.abort();
  this.over(attempt);
 }
 resetPreview(){
  this.requireRest();
  const {digest,...counts}=this.store.resetPreview(),token=randomUUID();
  this.preview={token,digest,until:Date.now()+5*60_000};return{token,...counts};
 }
 reset(token:string){
  const preview=this.preview;this.preview=undefined;
  if(!preview||token!==preview.token||preview.until<Date.now())throw conflict("Review the chat-only clear preview again.");
  this.requireRest();
  this.store.reset(preview.digest);
 }
 private requireRest():void{if(this.ctx.toolRuns.size||this.ctx.live.current().some(({kind})=>kind==="chat"))throw conflict("Stop active chat work before clearing history.");}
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
 const there=(table:string)=>!!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
 return !!id&&(call?HOME_TURN_TABLES:["home_conversation"]).some(table=>there(table)&&!!db.sqlite.prepare(`SELECT 1 FROM ${table} WHERE ${call?"active_call":"conversation_id"}=?`).get(id));
}
