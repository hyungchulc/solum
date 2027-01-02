// Test-only solumd that takes messages during an answer and tells its text while it is written, as agreed on #717. Never call a real provider.
import {vi} from 'vitest'
import {api,type HomeLive,type HomeNext} from './api'
import {homeConversationFixture,homeTurnFixture,mockHome,type HomeAsk,type HomeReply,type HomeSnapshot} from './homeTestFixture'

const refused=(message:string,status=409)=>Object.assign(new Error(message),{status})
export const nextFixture=(message:string,extra:Partial<HomeNext>={}):HomeNext=>({id:'next-'+message,message,onDevice:false,files:[],createdAt:'2026-12-30T00:00:00Z',revision:1,state:'waiting',...extra})
export const activeFixture=(message:string,extra:Partial<NonNullable<HomeSnapshot['active']>>={}):NonNullable<HomeSnapshot['active']>=>({id:'turn-'+message,message,onDevice:false,phase:'running',startedAt:'2026-12-30T00:00:00Z',modelId:'claude',...extra})
/** `together`: there is room for all, so what runs goes on beside the next question. */
export function mockHomeNext(initial:Partial<HomeSnapshot>={},{together=false}={}) {
  const daemon=mockHome('key',{conversation:homeConversationFixture(),...initial})
  let count=0,at=1,woken:(()=>void)[]=[],answers=new Map<string,{resolve:(reply:HomeReply)=>void;reject:(error:Error)=>void}>()
  const active=()=>daemon.read().active,next=()=>daemon.read().next??[],beside=()=>daemon.read().beside??[]
  const answer=(id:string,reply:string)=>answers.get(id)?.resolve({reply,modelUsed:'claude',contextSnippets:[],conversation:homeConversationFixture()} as unknown as HomeReply)
  const setNext=(items:HomeNext[])=>daemon.set({next:items.length?items:undefined})
  const wake=()=>{at++;const list=woken;woken=[];list.forEach(run=>run())}
  const clear=()=>{const {draft}=daemon.read();daemon.set({draft:{...draft,privateMode:undefined,value:'',onDevice:false,attachmentIds:[],attachments:[],revision:draft.revision+1}})}
  const start=(message:string,more:{onDevice?:boolean;modelId?:string}={})=>daemon.set({active:activeFixture(message,{id:'turn-'+ ++count,onDevice:!!more.onDevice,modelId:more.modelId??'claude'})})
  daemon.ask.mockImplementation(async(req:HomeAsk)=>{
    const {draft}=daemon.read()
    if(req.expectedRevision!==draft.revision||req.message.trim()!==draft.value.trim())throw refused('The shared draft changed. Refresh it before sending.')
    clear()
    if(together&&active())daemon.set({beside:[...beside(),active()!],active:undefined})
    else if(active()&&active()!.phase!=='interrupted'){
      const id='next-'+ ++count
      setNext([...next(),nextFixture(req.message,{id,onDevice:!!req.onDevice,...(req.modelId&&{modelId:req.modelId}),files:req.attachmentIds.map(file=>({id:file,name:file+'.txt'}))})])
      return {next:{id}}
    }
    start(req.message,req)
    return new Promise<HomeReply>((resolve,reject)=>answers.set(active()!.id,{resolve,reject}))
  })
  const of=(id:string)=>{const item=next().find(other=>other.id===id);if(!item||item.state==='joining')throw refused('It has gone out.');return item}
  const change=vi.spyOn(api,'changeHomeNext').mockImplementation(async(id,message,expectedRevision)=>{
    if(of(id).revision!==expectedRevision)throw refused('Another window changed it.')
    setNext(next().map(item=>item.id===id?{...item,message,revision:item.revision+1}:item));return {}
  })
  const takeBack=vi.spyOn(api,'takeBackHomeNext').mockImplementation(async id=>{const item=of(id);setNext(next().filter(other=>other!==item));return structuredClone(item)})
  const sendAgain=vi.spyOn(api,'sendHomeNext').mockImplementation(async id=>{of(id);setNext(next().map(item=>item.id===id?{...item,state:'waiting' as const,reason:undefined}:item));return {}})
  const cancel=vi.spyOn(api,'cancelHome').mockImplementation(async()=>({}))
  const told=():HomeLive=>({turn:active()?.id??'',at,partial:active()?.partial??'',...(active()?.doing&&{doing:active()!.doing}),ended:!active()})
  const live=vi.spyOn(api,'homeLive').mockImplementation(async(turn,after,signal)=>{
    if(after>=at)await new Promise<void>((resolve,reject)=>{woken.push(resolve);signal?.addEventListener('abort',()=>reject(signal.reason))})
    return {...told(),...(active()?.id!==turn&&{turn,partial:'',ended:true})}
  })
  return {...daemon,change,takeBack,sendAgain,cancel,live,start,setNext,
    /** What the program has written up to now, or what it does. */
    write:(partial:string|undefined,doing?:HomeLive['doing'])=>{daemon.set({active:{...active()!,partial,doing}});wake()},
    /** The answer is there, and the first message that waits goes out by itself. */
    finish:(reply:string)=>{
      const was=active()!,[first,...rest]=next()
      daemon.set({active:undefined,turns:[...daemon.read().turns,homeTurnFixture(was.message,{reply,createdAt:new Date().toISOString()})]})
      if(first&&first.state==='waiting'){setNext(rest);start(first.message,first)}
      wake();answer(was.id,reply)
    },
    /** The same for one that went on beside it. */
    finishBeside:(message:string,reply:string)=>{
      const was=beside().find(turn=>turn.message===message)!,rest=beside().filter(turn=>turn!==was)
      daemon.set({beside:rest.length?rest:undefined,turns:[...daemon.read().turns,homeTurnFixture(message,{reply,createdAt:new Date().toISOString()})]});answer(was.id,reply)
    },
    fail:(message:string,kept?:string)=>{const was=active()!;daemon.set({active:{...was,phase:'interrupted',partial:kept,doing:undefined}});wake();answers.get(was.id)?.reject(new Error(message))},
  }
}
