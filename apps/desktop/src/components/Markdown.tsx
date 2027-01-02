import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import type { OneDbRecord } from '../api'
import type { ResolvedMemoryLink } from '../../../../packages/core/src/memory/pages'
import { useI18n } from '../i18n'
import { linkedRecord } from '../markdown/editing'
import { languageOf } from '../spokenText'
import { INLINE, MAX_DEPTH, parseMarkdown, hideMarkdownComments, type Block } from '../../../../packages/core/src/markdown'

export { parseMarkdown }

/**
 * Shows Markdown that a model or someone else wrote. It only ever builds React elements, so HTML in the text stays text (comments are hidden). Images are
 * links, because loading one could tell its server what is in the text.
 */

/** What a note of a record can do that an answer in the chat cannot. Without it, a link to a record stays text. */
interface NoteActions {
  records:OneDbRecord[]
  /** Left out while opening another record would lose something. */
  open?:(record:OneDbRecord)=>void
  /** Left out while a box cannot be ticked. */
  tick?:(line:number,done:boolean)=>void
}
const Note = createContext<NoteActions|undefined>(undefined)

/** What a page of the memory can do: its links to other pages open them. solumd has found them, also those as [[name]]. */
interface PageActions {
  links:Pick<ResolvedMemoryLink,'raw'|'label'|'path'|'suggestedPath'>[]
  /** Left out while opening another page would make no sense. */
  open?:(path:string)=>void
}
type PageLinks = {pattern:RegExp; byText:Map<string,PageActions['links'][number]>; open?:(path:string)=>void}
const Pages = createContext<PageLinks|undefined>(undefined)

function PageLink({link:{label,path,suggestedPath},open}:{link:PageActions['links'][number]; open?:(path:string)=>void}) {
  const {t} = useI18n()
  return <button type="button" className={'markdown-record'+(path?'':' missing')} disabled={!open} title={path??t('{name} does not exist yet. Click to create it.',{name:label})}
    onClick={()=>open?.(path??suggestedPath)}>{label}</button>
}

function RecordLink({id,source,children}:{id:string; source:string; children:ReactNode}) {
  const {t} = useI18n()
  const note = useContext(Note)
  if (!note) return source
  const record = note.records.find(item=>item.id===id)
  if (!record) return <span className="text-tertiary" title={t('This record is not in One DB.')}>{children}</span>
  return <button type="button" className="markdown-record" disabled={!note.open} title={note.open?record.title:t('Save your changes before you open it.')} onClick={()=>note.open?.(record)}>{children}</button>
}

const SAFE_LINK = /^(https?:\/\/|mailto:)[^\s]+$/i
/** What a press on a mark does: the number of a source, such as [R1], or a place in a meeting, such as [12:30] or [#4]. */
type CitationActions = ReadonlyMap<string,()=>void>
const Citations=createContext<CitationActions|undefined>(undefined)
function citationText(text:string,citations?:CitationActions):ReactNode[] {
  if(!citations?.size)return [text]
  return text.split(/(\[(?:[RMC#]?[1-9][0-9]*|(?:[0-9]{1,2}:)?[0-9]{1,3}:[0-5][0-9])\])/g).map((part,index)=>citations.has(part)?<button key={index} type="button" className="chat-citation" onClick={citations.get(part)}>{part}</button>:part)
}
function inline(text:string,pages?:PageLinks,depth=0,citations?:CitationActions):ReactNode[] {
  const nodes:ReactNode[] = []
  let rest = text
  while (rest) {
    const found = depth>MAX_DEPTH ? null : INLINE.exec(rest)
    const page = pages?.pattern.exec(rest)
    if (page&&(!found||page.index<=found.index)) {
      if (page.index) nodes.push(...citationText(rest.slice(0,page.index),citations))
      nodes.push(<PageLink link={pages!.byText.get(page[0])!} open={pages!.open}/>)
      rest = rest.slice(page.index+page[0].length)
      continue
    }
    if (!found) { nodes.push(...citationText(rest,citations)); break }
    if (found.index) nodes.push(...citationText(rest.slice(0,found.index),citations))
    const [all,,code,label,href,bold,gone,star,underline,address,escaped] = found
    if (code!==undefined) nodes.push(<code>{code.trim()||code}</code>)
    else if (href!==undefined) {
      const id = linkedRecord(href)
      nodes.push(id!==undefined ? <RecordLink id={id} source={all}>{label?inline(label,pages,depth+1):href}</RecordLink>
        : SAFE_LINK.test(href) ? <a href={href} target="_blank" rel="noreferrer">{label?inline(label,pages,depth+1):href}</a> : all)
    }
    else if (bold!==undefined) nodes.push(<strong>{inline(bold,pages,depth+1,citations)}</strong>)
    else if (gone!==undefined) nodes.push(<s>{inline(gone,pages,depth+1,citations)}</s>)
    else if (star!==undefined||underline!==undefined) nodes.push(<em>{inline(star??underline!,pages,depth+1,citations)}</em>)
    else if (address!==undefined) nodes.push(<a href={address} target="_blank" rel="noreferrer">{address}</a>)
    else nodes.push(escaped)
    rest = rest.slice(found.index+all.length)
  }
  return nodes.map((node,i)=><Fragment key={i}>{node}</Fragment>)
}

export function CopyButton({text,label}:{text:string; label:string}) {
  const {t} = useI18n()
  const [copied,setCopied] = useState(false)
  return <button type="button" className="icon copy-button" title={copied?t('Copied'):label} aria-label={copied?t('Copied'):label} onClick={()=>{
    // Refused without the right to write to the clipboard. The text can still be selected.
    void navigator.clipboard?.writeText(text).then(()=>{ setCopied(true); setTimeout(()=>setCopied(false),1500) },()=>{})
  }}>{copied?<Check/>:<Copy/>}</button>
}

function Blocks({blocks}:{blocks:Block[]}) {
  const {t} = useI18n()
  const tick = useContext(Note)?.tick, pages = useContext(Pages), citations=useContext(Citations)
  return blocks.map((block,i)=>{
    switch (block.kind) {
      case 'heading': {
        // The page has its own first two levels.
        const Tag = (['h3','h4','h5','h6'] as const)[Math.min(block.level,4)-1]!
        return <Tag key={i}>{inline(block.text,pages,0,citations)}</Tag>
      }
      case 'code': return <div key={i} className="markdown-code"><CopyButton text={block.text} label={t('Copy code')}/><pre><code>{block.text}</code></pre></div>
      case 'quote': return <blockquote key={i}><Blocks blocks={block.blocks}/></blockquote>
      case 'rule': return <hr key={i}/>
      case 'table': return <div key={i} className="markdown-table"><table><thead><tr>{block.head.map((cell,j)=><th key={j}>{inline(cell,pages,0,citations)}</th>)}</tr></thead>
        <tbody>{block.rows.map((row,j)=><tr key={j}>{row.map((cell,k)=><td key={k}>{inline(cell,pages,0,citations)}</td>)}</tr>)}</tbody></table></div>
      case 'list': {
        const items = block.items.map((item,j)=>{
          const [first,...others] = item.blocks
          return <li key={j} className={item.done===undefined?undefined:'markdown-task'}>
            {item.done!==undefined && <input type="checkbox" checked={item.done} aria-label={first?.kind==='text'?first.text:t('Checklist item')} readOnly={!tick} disabled={!tick} onChange={tick&&(e=>tick(item.line,e.target.checked))}/>}
            {first?.kind==='text' ? <>{inline(first.text,pages,0,citations)}<Blocks blocks={others}/></> : <Blocks blocks={item.blocks}/>}
          </li>
        })
        return block.ordered ? <ol key={i} start={block.start}>{items}</ol> : <ul key={i}>{items}</ul>
      }
      case 'text': return <p key={i}>{inline(block.text,pages,0,citations)}</p>
    }
  })
}

export function Markdown({text,note,pages,citations}:{text:string; note?:NoteActions; pages?:PageActions; citations?:CitationActions}) {
  const {locale} = useI18n()
  const blocks = useMemo(()=>parseMarkdown(hideMarkdownComments(text)),[text]), language = useMemo(()=>languageOf(text,locale),[text,locale])
  const links = useMemo(()=>{
    if (!pages?.links.length) return undefined
    // A cell of a table comes without the \ before each | in it.
    const byText = new Map(pages.links.flatMap(link=>[[link.raw,link],[link.raw.replaceAll('\\|','|'),link]] as const))
    // The longest first, because one can be the start of another.
    const texts = [...byText.keys()].sort((a,b)=>b.length-a.length).map(raw=>raw.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
    return {pattern:new RegExp(texts.join('|')),byText,open:pages.open}
  },[pages?.links,pages?.open])
  return <Note.Provider value={note}><Pages.Provider value={links}><Citations.Provider value={citations}><div className="markdown" lang={language}><Blocks blocks={blocks}/></div></Citations.Provider></Pages.Provider></Note.Provider>
}
