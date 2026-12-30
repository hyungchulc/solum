import { useEffect, useState } from 'react'
import { Download, Pencil, Pin, PinOff, ThumbsDown, Trash2, Trees, VenetianMask, X } from 'lucide-react'
import { type Bootstrap, type Conversation, type HeldChat } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { ChatImport, chatOrigins, dayOf } from './ChatImport'
import { RatedAnswers } from './RatedAnswers'
import { errorMessage, stamp, useAction } from './ui'

/** As many as solumd gives at once. */
const MOST_LISTED = 500

export function ConversationList({held=[],session=false,workspace,models=[],forest,current,opening,disabled,open,changed,close}:{
  /** The incognito chats that solumd has in its memory. No search finds them. */
  held?:HeldChat[]; /** All of Solum is incognito. */ session?:boolean
  workspace:string; models?:Bootstrap['models']
  /** The user marks which chats go to the Memory Forest. */
  forest:boolean
  current?:Conversation; opening?:string; disabled:boolean; open:(id:string)=>void
  /** After a rename or a pin. Nothing after the chat was deleted. */
  changed:(id:string,conversation?:Conversation)=>void; close:()=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [query,setQuery] = useState('')
  const [chats,setChats] = useState<Conversation[]>()
  const [failed,setFailed] = useState('')
  const [reload,setReload] = useState(0)
  const [renaming,setRenaming] = useState<string>()
  const [deleting,setDeleting] = useState<string>()
  const [importing,setImporting] = useState(false)
  const [rated,setRated] = useState(false)
  const {busy,error,run} = useAction()
  const term = query.trim()

  useEffect(()=>{
    const controller = new AbortController()
    const timer = setTimeout(async ()=>{
      try {
        const {conversations} = await api.conversations(term,controller.signal)
        if (!controller.signal.aborted) { setChats(conversations); setFailed('') }
      } catch (e) {
        if (!controller.signal.aborted) setFailed(errorMessage(e))
      }
    },term?200:0)
    return ()=>{ clearTimeout(timer); controller.abort() }
  },[term,reload,current?.updatedAt])

  const act = (id:string,action:()=>Promise<{conversation?:Conversation}>) => run(id,async()=>{
    changed(id,(await action()).conversation)
    setRenaming(undefined); setDeleting(undefined); setReload(n=>n+1)
  })
  const locked = disabled||!!busy

  return <aside className="chat-list" aria-label={t('Chats')} onKeyDown={e=>{ if (e.key==='Escape'&&!renaming&&!deleting&&!importing&&!rated) close() }}>
    <div className="flex items-center gap-2">
      <input className="field" type="search" placeholder={t('Search chats…')} aria-label={t('Search chats')} value={query} onChange={e=>setQuery(e.target.value)}/>
      <button className="icon" disabled={locked||session} title={t('Import chats')} aria-label={t('Import chats')} onClick={()=>setImporting(true)}><Download/></button>
      <button className="icon" disabled={locked||session} title={t('Answers rated down')} aria-label={t('Answers rated down')} onClick={()=>setRated(true)}><ThumbsDown/></button>
      <button className="icon" title={t('Close')} aria-label={t('Close')} onClick={close}><X/></button>
    </div>
    {(failed||error) && <p role="alert">{failed||error}</p>}
    {chats && !chats.length && !held.length && <p className="muted">{t(term?'No matching chats.':'Your chats will appear here.')}</p>}
    {!!held.length && <h3 className="flex items-center gap-2"><VenetianMask size={14} aria-hidden="true"/>{t('Incognito, not saved')}</h3>}
    <ul>{[...held,...chats??[]].map(chat=><li key={chat.id} data-current={chat.id===current?.id||undefined}>
      {renaming===chat.id ? <form className="flex gap-2" onSubmit={e=>{
        e.preventDefault()
        const title = String(new FormData(e.currentTarget).get('title')).trim()
        if (title) void act(chat.id,()=>api.updateConversation(chat.id,{title}))
      }}>
        <input className="field" name="title" autoFocus required maxLength={80} aria-label={t('Name of the chat')} defaultValue={chat.title}
          onKeyDown={e=>{ if (e.key==='Escape') setRenaming(undefined) }}/>
        <button className="btn" disabled={locked}>{t('Save')}</button>
      </form> : deleting===chat.id ? <div role="group" aria-label={t('Delete {item}',{item:chat.title})} className="space-y-2">
        <p>{t(chat.incognito?'Discard “{title}” with its messages and files? It is saved nowhere, so it cannot be brought back.':'Delete “{title}” with its messages and attached files? This cannot be undone.',{title:chat.title})}</p>
        <div className="actions"><button className="btn" autoFocus disabled={locked} onClick={()=>setDeleting(undefined)}>{t('Cancel')}</button>
          <button className="btn danger" disabled={locked} onClick={()=>void act(chat.id,async()=>{ await api.deleteConversation(chat.id); return {} })}>{t('Delete')}</button></div>
      </div> : <>
        <button className="chat-open" disabled={locked} aria-current={chat.id===current?.id||undefined} aria-busy={opening===chat.id||undefined} onClick={()=>open(chat.id)}>
          <span className="truncate">{chat.title}</span><small>{chat.importedFrom?`${chatOrigins[chat.importedFrom]} · ${dayOf(chat.updatedAt,locale)}`:stamp(chat.updatedAt,locale)}{chat.unsent&&<> · {t('Has a message that was not sent')}</>}</small></button>
        <span className="chat-tools">
          {forest && !chat.onDevice && !chat.incognito && <button className="icon" disabled={locked} aria-pressed={!!chat.forest} title={t(chat.forest?'Bring no more of this chat into the forest':'Bring this chat into the forest')} aria-label={t(chat.forest?'Bring no more of {item} into the forest':'Bring {item} into the forest',{item:chat.title})}
            onClick={()=>void act(chat.id,()=>api.updateConversation(chat.id,{forest:!chat.forest}))}><Trees className={chat.forest?'text-accent':undefined}/></button>}
          {!chat.incognito && <button className="icon" disabled={locked} aria-pressed={chat.pinned} title={t(chat.pinned?'Unpin':'Pin')} aria-label={t(chat.pinned?'Unpin {item}':'Pin {item}',{item:chat.title})}
            onClick={()=>void act(chat.id,()=>api.updateConversation(chat.id,{pinned:!chat.pinned}))}>{chat.pinned?<PinOff/>:<Pin/>}</button>}
          <button className="icon" disabled={locked} title={t('Rename')} aria-label={t('Rename {item}',{item:chat.title})} onClick={()=>setRenaming(chat.id)}><Pencil/></button>
          <button className="icon" disabled={locked} title={t('Delete')} aria-label={t('Delete {item}',{item:chat.title})} onClick={()=>setDeleting(chat.id)}><Trash2/></button>
        </span>
      </>}
    </li>)}</ul>
    {chats?.length===MOST_LISTED && <p className="muted">{t('Only the newest ones are shown. Search finds the others.')}</p>}
    {rated && <RatedAnswers models={models} open={open} close={()=>setRated(false)}/>}
    {importing && <ChatImport workspace={workspace} done={()=>setReload(n=>n+1)} close={()=>setImporting(false)}/>}
  </aside>
}
