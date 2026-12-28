import { useEffect, useRef, useState } from 'react'
import { ArrowUp, CalendarDays, ChevronsRight, File, Folder, Image, LoaderCircle, MessageSquarePlus, Monitor, PanelRightOpen, Paperclip, Search, X } from 'lucide-react'
import { api, type AttachmentMeta, type EvaluatedDashboard } from '../api'
import { Mark, errorMessage, type ViewProps } from './ui'
import { useUploads } from './uploads'
import { DashboardPicker } from './Dashboard'

const prompts = [
  {icon:Monitor,label:'Build a live dashboard',message:'Build a live dashboard for active projects'},
  {icon:CalendarDays,label:'Plan my week',message:'Plan my week around upcoming tasks and events'},
  {icon:Search,label:'Search memory',message:'Search memory for recent project notes'}
]
type Message = {text:string; model?:string; files?:string[]; context?:string[]}

export function HomeView({data,refresh,modelId,selectModel,visible}:ViewProps & {
  modelId:string; selectModel:(id:string)=>void; visible:boolean
}) {
  const [messages,setMessages]=useState<Message[]>([])
  const [draft,setDraft]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [files,setFiles]=useState<AttachmentMeta[]>([])
  const [show,setShow]=useState(()=>window.innerWidth>=960)
  const [generated,setGenerated]=useState<EvaluatedDashboard>()
  const [dashboardId,setDashboardId]=useState<string>()
  const uploads=useUploads(file=>setFiles(list=>[...list,file]))
  const fileInput=useRef<HTMLInputElement>(null)
  const chat=useRef<HTMLDivElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  const locked=busy||!!uploads.pending||!modelId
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
      const result=await api.chat(message,modelId,files.map(f=>f.id))
      setMessages(list=>[...list,{text:result.reply,model:result.modelUsed,context:result.contextSnippets}])
      if(result.evaluatedDashboard||result.generatedDashboard){
        setGenerated(result.evaluatedDashboard??undefined)
        setDashboardId(result.evaluatedDashboard?.dashboard.id??result.generatedDashboard?.id)
        setShow(true)
        await refresh()
      }
    } catch(e) {
      setMessages(previous)
      setDraft(text)
      setFiles(files)
      setError(errorMessage(e))
    } finally {setBusy(false)}
  }
  const empty=!messages.length
  return <div className="flex flex-1 min-h-0 relative" hidden={!visible}>
    <div className="flex-1 min-w-0 flex flex-col">
      <header className="topbar">
        <h1>Home</h1>
        <button className="btn ml-auto" disabled={busy||!!uploads.pending} title="New chat" aria-label="New chat" onClick={()=>{
          setMessages([]);setError('');setDraft('');setFiles([]);composer.current?.focus()
        }}><MessageSquarePlus/></button>
        {!show&&<button className="btn" onClick={()=>setShow(true)}><PanelRightOpen/>Live Dashboard</button>}
      </header>
      {!empty && <div ref={chat} role="log" className="flex-1 overflow-auto">
        <div className="max-w-3xl mx-auto space-y-7 p-7">
          {messages.map((m,i)=>m.model?<article key={i}>
            <div className="flex items-center gap-2 font-medium mb-2"><Mark width={12}/>{data.models.find(o=>o.id===m.model)?.name??m.model}</div>
            <p className="whitespace-pre-wrap break-words leading-7">{m.text}</p>
            {!!m.context?.length&&<details className="muted mt-3"><summary>Context ({m.context.length})</summary>
              {m.context.map((c,j)=><p key={j} className="mt-2 break-words">{c}</p>)}</details>}
          </article>:<div key={i} className="rounded-2xl bg-stone-200/60 ml-auto w-fit max-w-[85%] px-4 py-3 whitespace-pre-wrap break-words">
            {m.text}{m.files?.map((f,j)=><div key={j} className="muted mt-1">{f}</div>)}
          </div>)}
          {busy&&<div className="muted flex gap-2 items-center"><LoaderCircle className="animate-spin"/>Thinking…</div>}
        </div>
      </div>}
      <div className={'compose-area '+(empty?'welcome':'')}>
        {empty&&<><Mark width={46}/><h2 className="display">What’s on your mind?</h2></>}
        <form className="composer" {...(busy?{}:uploads.dropProps())} onSubmit={e=>{e.preventDefault();void send(draft)}}>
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
            <select className="field !w-auto max-w-[60%] !text-[13px]" aria-label="Chat model" value={modelId} onChange={e=>selectModel(e.target.value)}>
              {data.models.map(m=><option value={m.id} key={m.id} disabled={!m.available}>{m.name}{m.available?'':' · unavailable'}</option>)}
            </select>
            <button className="send" disabled={locked||!draft.trim()} aria-label="Send message"><ArrowUp/></button>
          </div>
        </form>
        {(error||uploads.error)&&<p role="alert">{error||uploads.error}</p>}
        {empty&&<div className="prompts">
          {prompts.map(({icon:Icon,label,message})=><button key={label} disabled={locked} title={message} onClick={()=>send(message)}><Icon/>{label}</button>)}
        </div>}
      </div>
    </div>
    {show&&<aside className="dashboard-panel">
      <header className="flex items-center gap-2 h-16 mb-2">
        <span className="size-2.5 rounded-full bg-teal-700"/><h2 className="text-lg font-semibold tracking-tight">Live Dashboard</h2>
        <button className="icon ml-auto" onClick={()=>setShow(false)} aria-label="Hide dashboard"><ChevronsRight/></button>
      </header>
      <DashboardPicker key={dashboardId} boards={allBoards} records={data.records} initialId={dashboardId}/>
    </aside>}
  </div>
}
