import { useEffect, useState } from 'react'
import { Download, Pencil, Pin, PinOff, Trash2, Trees } from 'lucide-react'
import { type Conversation } from '../api'
import { isImeEvent } from '../commandPalette'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { ChatImport, chatOrigins, dayOf } from './ChatImport'
import { errorMessage, stamp, useAction } from './ui'

/** As many as solumd gives at once. */
const MOST_LISTED = 500

/** Every saved chat but the one that Home shows, which can only be marked for the forest here. */
export function ConversationList({incognito=false,workspace,forest,open}:{
  /** All of Solum is incognito. */
  incognito?:boolean
  workspace:string
  /** The user marks which chats go to the Memory Forest. */
  forest:boolean
  /** With the button that was pressed, to go back to. */
  open:(id:string,from:HTMLElement)=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [query,setQuery] = useState('')
  const [chats,setChats] = useState<Conversation[]>()
  const [home,setHome] = useState<Conversation>()
  const [full,setFull] = useState(false)
  const [failed,setFailed] = useState('')
  const [reload,setReload] = useState(0)
  const [renaming,setRenaming] = useState<string>()
  const [deleting,setDeleting] = useState<string>()
  const [importing,setImporting] = useState(false)
  const {busy,error,run} = useAction()
  const term = query.trim()

  useEffect(()=>{
    const controller = new AbortController()
    const timer = setTimeout(async ()=>{
      try {
        const {conversations,shared} = await api.conversations(term,controller.signal)
        if (controller.signal.aborted) return
        setChats(conversations.filter(chat=>chat.id!==shared)); setHome(term?undefined:conversations.find(chat=>chat.id===shared))
        setFull(conversations.length===MOST_LISTED); setFailed('')
      } catch (e) {
        if (!controller.signal.aborted) setFailed(errorMessage(e))
      }
    },term?200:0)
    return ()=>{ clearTimeout(timer); controller.abort() }
  },[api,term,reload])

  const act = (id:string,action:()=>Promise<unknown>) => run(id,async()=>{
    // Also after a failure: the chat may be gone, or another one by now.
    try { await action(); setRenaming(undefined); setDeleting(undefined) } finally { setReload(n=>n+1) }
  })
  const locked = !!busy
  const mark = (chat:Conversation,title:string) => forest && !chat.onDevice && <button className="icon" disabled={locked} aria-pressed={!!chat.forest} title={t(chat.forest?'Bring no more of this chat into the forest':'Bring this chat into the forest')} aria-label={t(chat.forest?'Bring no more of {item} into the forest':'Bring {item} into the forest',{item:title})}
    onClick={()=>void act(chat.id,()=>api.updateConversation(chat.id,{forest:!chat.forest}))}><Trees className={chat.forest?'text-accent':undefined}/></button>
  const homeMark = home && mark(home,t('The chat on Home'))

  return <section className="chat-list" aria-label={t('Older chats')}>
    <div className="flex items-center gap-2">
      <input className="field" type="search" placeholder={t('Search chats…')} aria-label={t('Search chats')} value={query} onChange={e=>setQuery(e.target.value)}/>
      <button className="icon" disabled={locked||incognito} title={t(incognito?'Not while Solum is incognito.':'Import chats')} aria-label={t('Import chats')} onClick={()=>setImporting(true)}><Download/></button>
    </div>
    {(failed||error) && <p role="alert">{failed||error}</p>}
    {chats && !chats.length && <p className="muted">{t(term?'No matching chats.':'Chats from before Home was one conversation, and those that you import, appear here.')}</p>}
    <ul>
      {homeMark && <li><span className="chat-open">{t('The chat on Home')}</span><span className="chat-tools">{homeMark}</span></li>}
      {chats?.map(chat=><li key={chat.id}>
      {renaming===chat.id ? <form className="flex gap-2" onSubmit={e=>{
        e.preventDefault()
        const title = String(new FormData(e.currentTarget).get('title')).trim()
        if (title) void act(chat.id,()=>api.updateConversation(chat.id,{title}))
      }}>
        <input className="field" name="title" autoFocus required maxLength={80} aria-label={t('Name of the chat')} defaultValue={chat.title}
          onKeyDown={e=>{
            if (isImeEvent(e.nativeEvent)) { if (e.key==='Enter') e.preventDefault() }
            // Without the default, which would close the whole window.
            else if (e.key==='Escape') { e.preventDefault(); setRenaming(undefined) }
          }}/>
        <button className="btn" disabled={locked}>{t('Save')}</button>
      </form> : deleting===chat.id ? <div role="group" aria-label={t('Delete {item}',{item:chat.title})} className="space-y-2" onKeyDown={e=>{ if (e.key==='Escape') { e.preventDefault(); if (!locked) setDeleting(undefined) } }}>
        <p>{t('Delete “{title}” with its messages and attached files? This cannot be undone.',{title:chat.title})}</p>
        <div className="actions"><button className="btn" autoFocus disabled={locked} onClick={()=>setDeleting(undefined)}>{t('Cancel')}</button>
          <button className="btn danger" disabled={locked} onClick={()=>void act(chat.id,()=>api.deleteConversation(chat.id))}>{t('Delete')}</button></div>
      </div> : <>
        <button className="chat-open" disabled={locked} onClick={e=>open(chat.id,e.currentTarget)}>
          <span className="truncate">{chat.title}</span><small>{chat.importedFrom?`${chatOrigins[chat.importedFrom]} · ${dayOf(chat.updatedAt,locale)}`:stamp(chat.updatedAt,locale)}{chat.unsent&&<> · {t('Has a message that was not sent')}</>}</small></button>
        <span className="chat-tools">
          {mark(chat,chat.title)}
          <button className="icon" disabled={locked} aria-pressed={chat.pinned} title={t(chat.pinned?'Unpin':'Pin')} aria-label={t(chat.pinned?'Unpin {item}':'Pin {item}',{item:chat.title})}
            onClick={()=>void act(chat.id,()=>api.updateConversation(chat.id,{pinned:!chat.pinned}))}>{chat.pinned?<PinOff/>:<Pin/>}</button>
          <button className="icon" disabled={locked} title={t('Rename')} aria-label={t('Rename {item}',{item:chat.title})} onClick={()=>setRenaming(chat.id)}><Pencil/></button>
          <button className="icon" disabled={locked} title={t('Delete')} aria-label={t('Delete {item}',{item:chat.title})} onClick={()=>setDeleting(chat.id)}><Trash2/></button>
        </span>
      </>}
    </li>)}</ul>
    {full && <p className="muted">{t('Only the newest ones are shown. Search finds the others.')}</p>}
    {importing && <ChatImport workspace={workspace} done={()=>setReload(n=>n+1)} close={()=>setImporting(false)}/>}
  </section>
}
