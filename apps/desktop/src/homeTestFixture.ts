// Test-only virtual daemon for the canonical Home protocol. Never call a real provider.
import { vi } from 'vitest'
import { api, type AttachmentMeta, type Conversation, type ConversationTurn } from './api'
export type HomeSnapshot = Awaited<ReturnType<typeof api.homeConversation>>
export type HomeAsk = Parameters<typeof api.askHome>[0]
export type HomeReply = Awaited<ReturnType<typeof api.askHome>>
export const homeConversationFixture=(id='single',extra:Partial<Conversation>={}):Conversation=>({id,title:'Home conversation',pinned:false,onDevice:false,createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',...extra})
export const homeTurnFixture=(message:string,extra:Partial<ConversationTurn>={}):ConversationTurn=>({message,reply:'**Re** '+message,modelUsed:'claude',onDevice:false,context:[],files:[],createdAt:'2026-12-01T00:00:00Z',...extra})
export const homeSnapshot=(workspaceKey='key',extra:Partial<HomeSnapshot>={}):HomeSnapshot=>({
  workspaceKey,conversation:null,turns:[],queue:[],draft:{value:'',onDevice:false,attachmentIds:[],attachments:[],revision:0},...extra,
})
export function mockHome(workspaceKey='key',initial:Partial<HomeSnapshot>={}) {
  let state=homeSnapshot(workspaceKey,initial)
  const attachments=new Map<string,AttachmentMeta>()
  // Each file is a text that is read already.
  vi.spyOn(api,'fileReading').mockResolvedValue({kind:'text'});vi.spyOn(api,'stopFileReading').mockResolvedValue({stopped:true})
  const get=vi.spyOn(api,'homeConversation').mockImplementation(async part=>{
    // As solumd does it for turns with a number.
    const at=part?.from===undefined?-1:state.turns.findIndex(turn=>turn.id===part.from),first=!part||!state.turns.every(turn=>turn.id)?0:Math.max(0,at<0?state.turns.length-part.last:at-(part.more??0)),before=state.turns.slice(0,first)
    return structuredClone({...state,turns:state.turns.slice(first),...(first&&{earlier:{count:first,...(before.some(turn=>turn.onDevice)&&{here:true as const})}})})
  })
  const save=vi.spyOn(api,'saveHomeDraft').mockImplementation(async(value,onDevice,attachmentIds,expectedRevision,selection,covered)=>{
    const privateMode=covered??!!state.draft.privateMode
    if(expectedRevision!==state.draft.revision) throw Object.assign(new Error('The draft changed in another window.'),{status:409})
    const modelId=selection&&Object.hasOwn(selection,"modelId")?selection.modelId:state.draft.modelId,effort=selection&&Object.hasOwn(selection,"effort")?selection.effort:state.draft.effort
    onDevice=onDevice||state.draft.onDevice&&!!(value.trim()||attachmentIds.length)
    if(state.draft.value===value&&!!state.draft.privateMode===privateMode&&state.draft.onDevice===onDevice&&state.draft.modelId===modelId&&state.draft.effort===effort&&JSON.stringify(state.draft.attachmentIds)===JSON.stringify(attachmentIds)) return {draft:structuredClone(state.draft)}
    state.draft={value,onDevice,attachmentIds:[...attachmentIds],attachments:attachmentIds.map(id=>attachments.get(id)??({id,name:id,kind:'file'} as AttachmentMeta)),revision:expectedRevision+1,modelId,effort,...(privateMode&&{privateMode:true})}
    return {draft:structuredClone(state.draft)}
  })
  function accept(req:HomeAsk,reply:Partial<HomeReply>={}):HomeReply {
    if(req.expectedRevision!==state.draft.revision||(state.active&&state.active.phase!=='interrupted')||state.queue.length||req.message.trim()!==state.draft.value.trim()||!!req.onDevice!==state.draft.onDevice||req.modelId!==state.draft.modelId||req.effort!==state.draft.effort||JSON.stringify(req.attachmentIds)!==JSON.stringify(state.draft.attachmentIds)) throw Object.assign(new Error('Cannot admit this draft.'),{status:409})
    const conversation=state.conversation??homeConversationFixture()
    const result={reply:'Answer',modelUsed:'claude',contextSnippets:[],conversation,...reply} as HomeReply
    if('reply' in result) {
      state={...state,conversation,active:undefined,turns:[...state.turns,homeTurnFixture(req.message,{reply:result.reply,modelUsed:result.modelUsed,context:result.contextSnippets??[],onDevice:!!req.onDevice,...(result.web&&{web:result.web}),...(result.tools&&{tools:result.tools}),...(result.routing&&{routing:result.routing})})],draft:{...state.draft,privateMode:undefined,value:'',onDevice:false,attachmentIds:[],attachments:[],revision:state.draft.revision+1}}
    }
    return result
  }
  const ask=vi.spyOn(api,'askHome').mockImplementation(async req=>accept(req))
  return {get,save,ask,accept,attachments,read:()=>state,set:(next:Partial<HomeSnapshot>)=>{state={...state,...next}},replace:(next:HomeSnapshot)=>{state=next}}
}
