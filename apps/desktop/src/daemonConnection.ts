/// <reference types="vite/client" />
import { timelineClosing, timelineGeneration } from './timelinePresentation'
import { initializeI18n, translate, type MessageKey } from './i18n'

export const usesManagedDaemon = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !import.meta.env.DEV

const reasons=['not-bundled','startup-failed','workspace-unavailable','port-unavailable','launch-timeout','launch-rejected','already-running','child-exited','child-state-unknown','health-unavailable','health-proof-rejected','health-response-invalid','health-proof-timeout','health-connect-unavailable','health-handshake-unavailable','health-proof-setup-unavailable','health-proven-stream-unavailable','health-proven-request-failed','health-proven-stream-timeout','health-admission-rejected','health-timed-out','exited','unsupported'] as const
export type ManagedReason=(typeof reasons)[number]
const steps=['lock','restore','exchange','database','recover','open','memory','start'] as const
export type StartStep=(typeof steps)[number]
export type StartProgress={step:StartStep;done?:number;total?:number;percent?:number;seconds:number}
export type ManagedStatus = {
  state:'starting'|'ready'|'unavailable'; reason?:ManagedReason
  /** What the start is doing, or where it stopped. */
  progress?:StartProgress
  /** The service that still has the workspace. `canEnd` only when the native side has proved that it is one of this app. */
  earlier?:{since:string;canEnd:boolean}
  /** A restore that has not moved anything yet. */
  restore?:{id:string;createdAt:string}
}
const unavailable:ManagedStatus={state:'unavailable'}
let status:ManagedStatus=unavailable, generation=0, statusCheck=0
const listeners=new Set<()=>void>(), pending=new Set<()=>void>()
export const managedDaemonSnapshot=()=>status
export const managedDaemonGeneration=()=>generation
export function requireManagedGeneration(mine:number) {
  if(status.state!=='ready'||mine!==generation)throw connectionUnavailable()
}
export const watchManagedDaemon=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener)}}
export const packagedDaemonUnavailable=()=>usesManagedDaemon()&&status.state!=='ready'
export const connectionUnavailable=()=>new Error(translate(initializeI18n().getSnapshot().locale,'Packaged workspace connection unavailable'))

function publish(next:ManagedStatus) {
  if(JSON.stringify(next)===JSON.stringify(status))return
  if(status.state==='ready'&&next.state!=='ready') {
    generation++
    for(const abandon of [...pending])abandon()
  }
  status=next
  for(const listener of [...listeners])listener()
}
export function resetManagedDaemon() { statusCheck++;publish(unavailable) }
const invokeNative=async()=> (await import('@tauri-apps/api/core')).invoke
const only=(value:object,...keys:string[])=>Object.keys(value).every(key=>keys.includes(key))
const isObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'
const isCount=(value:unknown)=>value===undefined||Number.isSafeInteger(value)&&(value as number)>=0
const isTime=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&!Number.isNaN(Date.parse(value))
function checkedStatus(value:unknown):ManagedStatus {
  if(!isObject(value)||!only(value,'state','reason','progress','earlier','restore'))return unavailable
  const {state,reason,progress,earlier,restore}=value as Partial<ManagedStatus>
  if(state!=='starting'&&state!=='ready'&&state!=='unavailable')return unavailable
  if(reason!==undefined&&(state!=='unavailable'||!reasons.includes(reason)))return unavailable
  if(state==='ready'&&(progress||earlier||restore))return unavailable
  if(progress!==undefined&&(!isObject(progress)||!only(progress,'step','done','total','percent','seconds')||!steps.includes(progress.step)||
    ![progress.done,progress.total,progress.percent,progress.seconds].every(isCount)||progress.seconds===undefined))return unavailable
  if(earlier!==undefined&&(!isObject(earlier)||!only(earlier,'since','canEnd')||reason!=='already-running'||!isTime(earlier.since)||typeof earlier.canEnd!=='boolean'))return unavailable
  if(restore!==undefined&&(!isObject(restore)||!only(restore,'id','createdAt')||typeof restore.id!=='string'||!/^ready-[0-9a-f-]{36}$/.test(restore.id)||!isTime(restore.createdAt)))return unavailable
  return {state,...(reason!==undefined&&{reason}),...(progress&&{progress}),...(earlier&&{earlier}),...(restore&&{restore})}
}
/** Status contains no endpoint or credential. A missing/failed native method remains closed. */
let retryInFlight:Promise<void>|undefined
export async function refreshManagedDaemon():Promise<void> {
  if(!usesManagedDaemon() || timelineClosing())return
  if(retryInFlight)return retryInFlight
  const mine=++statusCheck
  let timer:ReturnType<typeof setTimeout>|undefined
  try {
    const result=await Promise.race([
      invokeNative().then(invoke=>invoke<unknown>('managed_daemon_status')),
      new Promise<unknown>((resolve)=>{timer=setTimeout(()=>resolve(unavailable),2500)}),
    ])
    if(mine===statusCheck)publish(checkedStatus(result))
  }catch{if(mine===statusCheck)publish(unavailable)}
  finally{clearTimeout(timer)}
}

export type LastError={kind:string;code?:string;place:string;version:string;at:string}
/** What solumd has noted about the error that ended it, for the window that says that it could not start. solumd cannot be asked then.
 * Only words of the fixed form are taken: a kind, a place in the code, a version and a time, never a message or a path. */
export async function managedLastError():Promise<LastError|undefined> {
  if(!usesManagedDaemon())return undefined
  try{
    const value=await invokeNative().then(invoke=>invoke<unknown>('managed_daemon_last_error'))
    if(!value||typeof value!=='object')return undefined
    const {kind,code,place,version,at}=value as Record<string,unknown>,is=(word:unknown,form:RegExp):word is string=>typeof word==='string'&&form.test(word)
    if(!is(kind,/^[A-Z][A-Za-z0-9]{0,59}$/)||!is(place,/^(?!.*\.\.)[A-Za-z0-9_$][\w$./-]{0,119}(?::\d{1,7}){0,2}$/)||!is(version,/^\d+\.\d+\.\d+(?:-[\w.]{1,30})?$/)||!is(at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/))return undefined
    return {kind,...(is(code,/^[A-Z][A-Z0-9_]{1,59}$/)&&{code}),place,version,at}
  }catch{return undefined}
}

/** Explicit main-window retry. Native refuses a live or already starting
 * host, and repeats its owned launch / receipt / proof with a new secret. */
export const retryManagedDaemon=()=>startAgain('managed_daemon_retry')
/** Ends the service that the window has shown, by its start time, and starts Solum. Native proves again that it is that one. */
export const endEarlierService=(since:string)=>startAgain('managed_daemon_end_earlier',{since})
/** Calls off the restore that the window has shown, also while a start is still checking it. solumd does it first thing at its next start. */
export const cancelWaitingRestore=(id:string)=>startAgain('managed_daemon_cancel_restore',{id},true)
function startAgain(command:string,args?:Record<string,unknown>,alsoStarting=false):Promise<void> {
  if(retryInFlight)return retryInFlight
  if(!usesManagedDaemon()||status.state==='ready'||status.state==='starting'&&!alsoStarting)return Promise.resolve()
  const mine=++statusCheck
  publish({state:'starting'})
  let timer:ReturnType<typeof setTimeout>|undefined
  const attempt=Promise.race([
    invokeNative().then(invoke=>args?invoke<unknown>(command,args):invoke<unknown>(command)),
    new Promise<unknown>(resolve=>{timer=setTimeout(()=>resolve(unavailable),2500)}),
  ]).then(value=>{if(mine===statusCheck)publish(checkedStatus(value))})
    .catch(()=>{if(mine===statusCheck)publish(unavailable)})
    .finally(()=>{clearTimeout(timer);if(retryInFlight===attempt)retryInFlight=undefined})
  retryInFlight=attempt
  return attempt
}

export type ManagedMethod='GET'|'POST'|'PUT'|'PATCH'|'DELETE'
export type ManagedRequest={method:ManagedMethod;path:string;body?:string;workspace?:string;confirmed?:boolean}
export type ManagedResponse={status:number;contentType:string|null;body:string}
function safePath(value:string) {
  if(!value.startsWith('/api/')||value.includes('#')||/[\u0000-\u0020\\]/.test(value))return false
  const raw=value.split('?')[0]!
  try {
    return raw.split('/').slice(2).every(part=>{const decoded=decodeURIComponent(part);return !!part&&decoded!=='.'&&decoded!=='..'&&!/[\/\\\p{Cc}]/u.test(decoded)})
  }catch{return false}
}
function uuid() {
  const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128
  const h=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`
}
function failCurrent(mine:number) {
  if(mine===generation){statusCheck++;publish(unavailable)}
}
/** What managed_daemon.rs and managed_transport.rs say about one request. The connection is as good as before, so nothing closes and no draft goes.
 * Everything else ends it. packagedApp.test.ts looks for these words in both. */
export const ONE_REQUEST={
  notThisWindow:'This window may not ask for that.',
  // It has not gone out, so it can be asked again.
  busy:['Too many native requests.','Too many media requests.'],
  tooLarge:'The local daemon request or response is too large.',
  // solumd can be at one long piece of work, such as an import. These two have not gone out either.
  silent:['The local daemon identity proof timed out.','The verified local daemon connection did not become ready.'],
  late:'The local daemon request timed out. Whether it finished is unknown.',
} as const
const BUSY_MS=60_000
const among=(words:readonly unknown[],error:unknown)=>words.includes(error)
function oneRequest(error:unknown,changes:boolean) {
  const [key,code]:[MessageKey|undefined,number]=error===ONE_REQUEST.notThisWindow?['Desktop action could not be completed.',403]
    :error===ONE_REQUEST.tooLarge?[changes?'Request body is too large.':'Desktop action could not be completed.',413]
    :error===ONE_REQUEST.late&&changes?['Solum did not answer in time. It may have done this all the same, so look before you try again.',504]
    :error===ONE_REQUEST.late||among(ONE_REQUEST.silent,error)||among(ONE_REQUEST.busy,error)?['That action did not finish.',504]:[undefined,0]
  return key&&Object.assign(new Error(translate(initializeI18n().getSnapshot().locale,key)),{status:code})
}
/** Never retry through fetch. Cancellation asks the calling native webview's own
 * IPC request to stop; it does not promise to undo an HTTP mutation that finished. */
async function nativeCall<T>(command:string,args:Record<string,unknown>,signal:AbortSignal|undefined,check:(result:unknown)=>T,requestId?:string,beforeSend?:()=>void):Promise<T> {
  if(!usesManagedDaemon()||status.state!=='ready')throw connectionUnavailable()
  signal?.throwIfAborted()
  const mine=generation
  let invoke
  try{invoke=await invokeNative()}catch{failCurrent(mine);throw connectionUnavailable()}
  signal?.throwIfAborted()
  if(mine!==generation||status.state!=='ready')throw connectionUnavailable()
  const started=Date.now()
  let held:unknown
  let stopped=false, rejectPending:((reason:unknown)=>void)|undefined
  const cancelled=new Promise<never>((_,reject)=>{rejectPending=reject})
  const stop=(reason:unknown)=>{
    if(stopped)return
    stopped=true
    // The native map also handles a cancellation arriving just before its request.
    if(requestId)void invoke('managed_daemon_cancel',{requestId}).catch(()=>{})
    rejectPending?.(reason)
  }
  const abort=()=>stop(signal?.reason??new DOMException('Aborted','AbortError'))
  const abandon=()=>stop(connectionUnavailable())
  signal?.addEventListener('abort',abort,{once:true});pending.add(abandon)
  try{
    for(let wait=50;;wait=Math.min(wait*2,1000)){
      if (timelineClosing()) {
        const request = args.request as ManagedRequest | undefined
        if (request?.method !== 'PATCH' || request.path !== '/api/home/draft') throw ONE_REQUEST.notThisWindow
      }
      try{beforeSend?.()}catch(problem){held=problem;throw problem}
      try{
        const response=await Promise.race([invoke<unknown>(command,args),cancelled])
        signal?.throwIfAborted()
        if(mine!==generation||status.state!=='ready')throw connectionUnavailable()
        return check(response)
      }catch(error){
        if(!among(ONE_REQUEST.busy,error)||Date.now()-started>BUSY_MS)throw error
        await Promise.race([new Promise(resolve=>setTimeout(resolve,wait)),cancelled])
      }
    }
  }catch(error){
    if(stopped||signal?.aborted||mine!==generation||held)throw error
    const one=oneRequest(error,((args.request as ManagedRequest|undefined)?.method??'GET')!=='GET')
    if(one)throw one
    failCurrent(mine)
    throw connectionUnavailable()
  }finally{pending.delete(abandon);signal?.removeEventListener('abort',abort)}
}
export async function managedRequest(request:ManagedRequest,signal?:AbortSignal,beforeSend?:()=>void):Promise<ManagedResponse> {
  if(!safePath(request.path)||!['GET','POST','PUT','PATCH','DELETE'].includes(request.method))throw connectionUnavailable()
  const requestId=uuid()
  return nativeCall('managed_daemon_request',{request:{...request,requestId},opening:timelineGeneration()},signal,(value)=>{
    const reply=value as Partial<ManagedResponse>|null
    if(!reply||!Number.isInteger(reply.status)||reply.status!<100||reply.status!>599||typeof reply.body!=='string'||(reply.contentType!==null&&typeof reply.contentType!=='string'))throw connectionUnavailable()
    return reply as ManagedResponse
  },requestId,beforeSend)
}
/** The only native media URL that can enter the webview is the exact opaque
 * attachment address for this workspace. Never use an endpoint returned by IPC. */
export async function managedMediaAddress(attachment:string,workspace:string,signal?:AbortSignal,beforeSend?:()=>void):Promise<string> {
  if(!attachment||!workspace||attachment==='.'||attachment==='..'||/[\/\\\p{Cc}]/u.test(attachment))throw connectionUnavailable()
  const expected=`solum-media://localhost/attachments/${encodeURIComponent(attachment)}/audio?${new URLSearchParams({workspace})}`
  return nativeCall('managed_daemon_media_ready',{attachment,workspace},signal,(value)=>{
    if((value as {url?:unknown}|null)?.url!==expected)throw connectionUnavailable()
    return expected
  },undefined,beforeSend)
}
