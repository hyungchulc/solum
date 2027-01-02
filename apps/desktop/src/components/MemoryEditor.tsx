import { useRef } from 'react'
import { isImeEvent } from '../commandPalette'
import { useI18n } from '../i18n'
import { readable } from '../memoryText'
import { pressed } from '../shortcuts'
import { Markdown } from './Markdown'
import { isChanged, type Draft } from './memoryDrafts'

/** Where a page is written: its name, and its text below. */
export function MemoryEditor({draft,name,preview,locked,links,change,save,stop}:{
  draft:Draft
  /** What the page is called without a name of its own. */
  name:string
  preview:boolean
  /** While it is being saved. */
  locked:boolean
  links:Parameters<typeof Markdown>[0]['pages']
  change:(draft:Draft)=>void; save:()=>void; stop:()=>void
}) {
  const {t} = useI18n()
  const text = useRef<HTMLTextAreaElement>(null)
  if (preview) return <article className="memory-text memory-column">
    <h2 dir="auto">{draft.title||name}</h2><Markdown text={readable(draft.text)} pages={links}/></article>
  // Somebody who begins a page names it first. In one that has a name, they go on with the text.
  const unnamed = !draft.base.title&&!draft.source
  return <div className="memory-editor memory-column" onKeyDown={event=>{
    if (isImeEvent(event)) return
    if (pressed(event,'savePage')) {event.preventDefault();if (isChanged(draft)) save()}
    if (pressed(event,'stopEditing')) {event.preventDefault();stop()}
  }}>
    <input className="field memory-editor-title" autoFocus={unnamed} readOnly={locked} aria-label={t('Title')} placeholder={name||t('Title')} value={draft.title}
      onChange={event=>change({...draft,title:event.target.value})} onKeyDown={event=>{ if (event.key==='Enter'&&!isImeEvent(event)) {event.preventDefault();text.current?.focus()} }}/>
    <textarea ref={text} className="field memory-editor-text" autoFocus={!unnamed} readOnly={locked} aria-label={t('Text of the page')} placeholder={t('What should be remembered?')} value={draft.text}
      onChange={event=>change({...draft,text:event.target.value})}/>
  </div>
}
