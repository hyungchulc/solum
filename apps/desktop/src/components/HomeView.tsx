import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CalendarDays, File, Folder, Image, LoaderCircle, MessageSquarePlus, Monitor, Paperclip, Search, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { api, type AttachmentMeta, type EvaluatedDashboard } from '../api'
import { Disclosure, Mark, errorMessage, type ViewProps } from './ui'
import { useUploads } from './uploads'
import { DashboardPicker } from './Dashboard'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'},
  {icon:Search,label:'Search memory',message:'Search memory for recent project notes'}
]
type Message = {text:string; model?:string; files?:string[]; context?:string[]; rationale?:string}

export function HomeView({data,refresh,picked,defaultModel,selectModel,visible,inspector,openInspector}:ViewProps & {
  /** The model for this chat only. Empty follows the default of the workspace. */
  picked:string; defaultModel:string; selectModel:(id:string)=>void; visible:boolean
}) {
  const { t } = useI18n()
  const [messages,setMessages]=useState<Message[]>([])
  const [draft,setDraft]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [files,setFiles]=useState<AttachmentMeta[]>([])
  const [generated,setGenerated]=useState<EvaluatedDashboard>()
  const [dashboardId,setDashboardId]=useState<string>()
  const uploads=useUploads(file=>setFiles(list=>[...list,file]))
  const fileInput=useRef<HTMLInputElement>(null)
  const chat=useRef<HTMLDivElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  const locked=busy||!!uploads.pending
  const modelName=(id:string)=>id==='auto'?t('Auto'):data.models.find(m=>m.id===id)?.name??id
  const boards=data.evaluatedDashboards
  const allBoards=generated&&!boards.some(b=>b.dashboard.id===generated.dashboard.id)?[generated,...boards]:boards

  useEffect(()=>{
    if(visible&&chat.current) chat.current.scrollTop=chat.current.scrollHeight
  },[messages,visible])

  async function send(text:string) {
    const message=text.trim()
    if(!message||locked) return
    const previous=messages
    setMessages([...messages,{text:message,files:files.map(f=>f.name)}])
    setBusy(true)
    setError('')
    setDraft('')
    setFiles([])
    try {
      const result=await api.chat(message,picked||undefined,files.map(f=>f.id))
      setMessages(list=>[...list,{text:result.reply,model:result.modelUsed,context:result.contextSnippets,rationale:result.routing?.reason}])
      if(result.evaluatedDashboard||result.generatedDashboard){
        setGenerated(result.evaluatedDashboard??undefined)
        setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
        openInspector?.()
      }
      await refresh()
    } catch(e) {
      setMessages(previous)
      setDraft(text)
      setFiles(files)
      setError(errorMessage(e))
    } finally {setBusy(false)}
  }
  const empty=!messages.length
  return <div className="home-view" hidden={!visible}>
      <div className="home-actions">
        <button className="icon" disabled={busy||!!uploads.pending} title="New chat" aria-label="New chat" onClick={()=>{
          setMessages([]);setError('');setDraft('');setFiles([]);selectModel('');composer.current?.focus()
        }}><MessageSquarePlus/></button>
      </div>
      {!empty && <div ref={chat} role="log" className="chat-thread">
        <div className="chat-thread-inner">
          {messages.map((m,i)=>m.model?<article key={i} className="message-assistant">
            <div className="flex items-center gap-2 font-medium mb-2"><Mark width={12}/>{data.models.find(o=>o.id===m.model)?.name??m.model}</div>
            <p className="whitespace-pre-wrap break-words leading-7">{m.text}</p>
            {m.rationale && <p className="routing-rationale"><span>{t('Routing rationale')}</span> {m.rationale}</p>}
            {!!m.context?.length&&<Disclosure title={"Context ("+m.context.length+")"}>
              {m.context.map((c,j)=><p key={j} className="mt-2 break-words">{c}</p>)}</Disclosure>}
          </article>:<div key={i} className="message-user">
            {m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}
          </div>)}
          {busy&&<div className="muted flex gap-2 items-center"><LoaderCircle className="animate-spin"/>Thinking…</div>}
        </div>
      </div>}
      <div className={'compose-area '+(empty?'welcome':'')}>
        {empty&&<><Mark width={40}/><h2>What’s on your mind?</h2><p>Make room for your next idea.</p></>}
        <form className="composer" {...(busy?{}:uploads.dropProps())} onSubmit={e=>{e.preventDefault();void send(draft)}}>
          <div className="drop-overlay" aria-hidden="true"><Paperclip/>Drop files or folders to attach</div>
          {(!!files.length||uploads.pending)&&<div className="flex flex-wrap gap-2 mb-3">
            {files.map(f=>{
              const Icon=f.kind==='folder'?Folder:f.kind==='image'?Image:File
              return <span className="chip max-w-full" key={f.id}><Icon/><span className="truncate">{f.name}</span>
                <button type="button" aria-label={'Remove '+f.name} onClick={()=>setFiles(list=>list.filter(item=>item.id!==f.id))}><X/></button>
              </span>
            })}
            {uploads.pending&&<span className="muted">Uploading…</span>}
          </div>}
          <textarea ref={composer} rows={3} disabled={busy} placeholder="Ask Solum anything…" aria-label="Message Solum" value={draft}
            onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
              if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing) {e.preventDefault();void send(draft)}
            }}/>
          <div className="flex gap-2 items-center">
            <input hidden multiple type="file" ref={fileInput} onChange={e=>{
              void uploads.add(Array.from(e.target.files??[]));e.target.value=''
            }}/>
            <button type="button" className="btn !px-2" disabled={busy||!!uploads.pending} title="Attach files or drop a folder" aria-label="Attach files" onClick={()=>fileInput.current?.click()}><Paperclip/></button>
            <select className="field model-picker" aria-label="Chat model" value={picked} disabled={busy} onChange={e=>selectModel(e.target.value)}>
              <option value="">{t('Workspace default: {model}',{model:modelName(defaultModel)})}</option>
              {picked&&!data.models.some(m=>m.id===picked)&&<option value={picked}>{picked+' · unavailable'}</option>}
              {data.models.map(m=><option value={m.id} key={m.id} disabled={!m.available}>{modelName(m.id)}{m.available?'':' · unavailable'}</option>)}
            </select>
            <button className="send" disabled={locked||!draft.trim()} aria-label="Send message"><ArrowUp/></button>
          </div>
        </form>
        {(error||uploads.error)&&<p role="alert">{error||uploads.error}</p>}
        {empty&&<div className="prompts">
          {prompts.map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={message} onClick={()=>send(message)}><Icon/>{label}</button>)}
        </div>}
      </div>
    {inspector&&createPortal(<DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>,inspector)}
    {visible&&!inspector&&<div className="px-6 pb-4"><Disclosure title="Live Dashboard">
      <DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>
    </Disclosure></div>}
  </div>
}
