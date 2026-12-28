import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import type { OneDbRecord } from '../api'
import type { ResolvedMemoryLink } from '../../../../packages/core/src/memory/pages'
import { useI18n } from '../i18n'
import { linkedRecord } from '../markdown/editing'

/**
 * Shows Markdown that a model or someone else wrote. It only ever builds React elements, so HTML in the text stays text. Images are
 * links, because loading one could tell its server what is in the text.
 */

/** `line` is where the item starts in the source, counted from 0. */
type Item = {done?:boolean; line:number; blocks:Block[]}
type Block =
  | {kind:'heading'; level:number; text:string}
  | {kind:'code'; text:string}
  | {kind:'quote'; blocks:Block[]}
  | {kind:'list'; ordered:boolean; start:number; items:Item[]}
  | {kind:'table'; head:string[]; rows:string[][]}
  | {kind:'rule'}
  | {kind:'text'; text:string}

const FENCE = /^ {0,3}(`{3,}|~{3,})[^`]*$/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?: +(.*))?$/
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/
const QUOTE = /^ {0,3}> ?/
const TABLE_RULE = /^ {0,3}\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/
const MAX_DEPTH = 8

const cells = (line:string) => line.trim().replace(/^\||(?<!\\)\|$/g,'').split(/(?<!\\)\|/).map(cell=>cell.trim().replaceAll('\\|','|'))
const indentOf = (line:string) => line.length-line.trimStart().length

/** `at` has the line in the whole source of each line here. */
export function parseMarkdown(source:string|string[],depth=0,at?:number[]):Block[] {
  const lines = typeof source==='string' ? source.replace(/\r\n?/g,'\n').replaceAll('\t','    ').split('\n') : source
  if (depth>MAX_DEPTH) return [{kind:'text',text:lines.join('\n')}]
  const blocks:Block[] = []
  const lineOf = (i:number) => at?.[i]??i
  let i = 0
  while (i<lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    const fence = FENCE.exec(line)?.[1]
    if (fence) {
      const code:string[] = []
      const end = new RegExp('^ {0,3}'+fence[0]+'{'+fence.length+',} *$')
      const indent = indentOf(line)
      // Without an end, the rest is code. An answer can be cut off.
      for (i++; i<lines.length&&!end.test(lines[i]!); i++) code.push(lines[i]!.slice(Math.min(indent,indentOf(lines[i]!))))
      i++
      blocks.push({kind:'code',text:code.join('\n')})
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) { blocks.push({kind:'heading',level:heading[1]!.length,text:heading[2]!}); i++; continue }
    if (RULE.test(line)) { blocks.push({kind:'rule'}); i++; continue }
    if (QUOTE.test(line)) {
      const quoted:string[] = [], from:number[] = []
      for (; i<lines.length&&QUOTE.test(lines[i]!); i++) { quoted.push(lines[i]!.replace(QUOTE,'')); from.push(lineOf(i)) }
      blocks.push({kind:'quote',blocks:parseMarkdown(quoted,depth+1,from)})
      continue
    }
    if (line.includes('|')&&i+1<lines.length&&TABLE_RULE.test(lines[i+1]!)&&cells(line).length===cells(lines[i+1]!).length) {
      const head = cells(line)
      const rows:string[][] = []
      for (i+=2; i<lines.length&&lines[i]!.includes('|'); i++) rows.push(head.map((_,column)=>cells(lines[i]!)[column]??''))
      blocks.push({kind:'table',head,rows})
      continue
    }
    const first = ITEM.exec(line)
    if (first) {
      const base = first[1]!.length
      const ordered = /\d/.test(first[2]!)
      const items:Item[] = []
      while (i<lines.length) {
        const item = ITEM.exec(lines[i]!)
        if (!item||RULE.test(lines[i]!)||item[1]!.length>base+1||item[1]!.length<base||/\d/.test(item[2]!)!==ordered) break
        const content = item[1]!.length+item[2]!.length+1
        const task = /^\[([ xX])\] +(.*)$/.exec(item[3]??'')
        const inner = [task?task[2]!:item[3]??''], from = [lineOf(i)]
        const add = (text:string) => { inner.push(text); from.push(lineOf(i)) }
        for (i++; i<lines.length; i++) {
          const next = lines[i]!
          if (!next.trim()) {
            // An empty line ends the item unless what follows belongs to it.
            const after = lines.slice(i).find(rest=>rest.trim())
            if (after===undefined||indentOf(after)<=base) break
            add('')
          } else if (indentOf(next)>base+1) add(next.slice(Math.min(content,indentOf(next))))
          else if (ITEM.test(next)||startsBlock(next)) break
          else add(next.trimStart())
        }
        items.push({...(task&&{done:task[1]!==' '}),line:from[0]!,blocks:parseMarkdown(inner,depth+1,from)})
        // One empty line may stand between two items.
        if (i+1<lines.length&&!lines[i]!.trim()&&ITEM.test(lines[i+1]!)) i++
      }
      blocks.push({kind:'list',ordered,start:ordered?parseInt(first[2]!):1,items})
      continue
    }
    const text = [line]
    for (i++; i<lines.length&&lines[i]!.trim()&&!startsBlock(lines[i]!)&&!ITEM.test(lines[i]!); i++) text.push(lines[i]!)
    blocks.push({kind:'text',text:text.join('\n')})
  }
  return blocks
}

const startsBlock = (line:string) => FENCE.test(line)||HEADING.test(line)||RULE.test(line)||QUOTE.test(line)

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
// Every part is bounded by characters that it cannot hold itself, so that no text takes long.
const INLINE = /(`+)(?!`)([^]*?[^`])\1(?!`)|!?\[([^\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?: +"[^"\n]*")?\)|\*\*(?=\S)([^*\n]+(?:\*[^*\n]+\*[^*\n]*)*)\*\*|~~(?=\S)([^~\n]+)~~|(?<![*\p{L}\p{N}])\*(?=\S)([^*\n]+)\*(?!\*)|(?<![_\p{L}\p{N}])_(?=\S)([^_\n]+)_(?![_\p{L}\p{N}])|(https?:\/\/[^\s<>()"'`]+[^\s<>()"'`.,:;!?\]])|\\([!-/:-@[-`{-~])/u

function inline(text:string,pages?:PageLinks,depth=0):ReactNode[] {
  const nodes:ReactNode[] = []
  let rest = text
  while (rest) {
    const found = depth>MAX_DEPTH ? null : INLINE.exec(rest)
    const page = pages?.pattern.exec(rest)
    if (page&&(!found||page.index<=found.index)) {
      if (page.index) nodes.push(rest.slice(0,page.index))
      nodes.push(<PageLink link={pages!.byText.get(page[0])!} open={pages!.open}/>)
      rest = rest.slice(page.index+page[0].length)
      continue
    }
    if (!found) { nodes.push(rest); break }
    if (found.index) nodes.push(rest.slice(0,found.index))
    const [all,,code,label,href,bold,gone,star,underline,address,escaped] = found
    if (code!==undefined) nodes.push(<code>{code.trim()||code}</code>)
    else if (href!==undefined) {
      const id = linkedRecord(href)
      nodes.push(id!==undefined ? <RecordLink id={id} source={all}>{label?inline(label,pages,depth+1):href}</RecordLink>
        : SAFE_LINK.test(href) ? <a href={href} target="_blank" rel="noreferrer">{label?inline(label,pages,depth+1):href}</a> : all)
    }
    else if (bold!==undefined) nodes.push(<strong>{inline(bold,pages,depth+1)}</strong>)
    else if (gone!==undefined) nodes.push(<s>{inline(gone,pages,depth+1)}</s>)
    else if (star!==undefined||underline!==undefined) nodes.push(<em>{inline(star??underline!,pages,depth+1)}</em>)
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
  const tick = useContext(Note)?.tick, pages = useContext(Pages)
  return blocks.map((block,i)=>{
    switch (block.kind) {
      case 'heading': {
        // The page has its own first two levels.
        const Tag = (['h3','h4','h5','h6'] as const)[Math.min(block.level,4)-1]!
        return <Tag key={i}>{inline(block.text,pages)}</Tag>
      }
      case 'code': return <div key={i} className="markdown-code"><CopyButton text={block.text} label={t('Copy code')}/><pre><code>{block.text}</code></pre></div>
      case 'quote': return <blockquote key={i}><Blocks blocks={block.blocks}/></blockquote>
      case 'rule': return <hr key={i}/>
      case 'table': return <div key={i} className="markdown-table"><table><thead><tr>{block.head.map((cell,j)=><th key={j}>{inline(cell,pages)}</th>)}</tr></thead>
        <tbody>{block.rows.map((row,j)=><tr key={j}>{row.map((cell,k)=><td key={k}>{inline(cell,pages)}</td>)}</tr>)}</tbody></table></div>
      case 'list': {
        const items = block.items.map((item,j)=>{
          const [first,...others] = item.blocks
          return <li key={j} className={item.done===undefined?undefined:'markdown-task'}>
            {item.done!==undefined && <input type="checkbox" checked={item.done} aria-label={first?.kind==='text'?first.text:t('Checklist item')} readOnly={!tick} disabled={!tick} onChange={tick&&(e=>tick(item.line,e.target.checked))}/>}
            {first?.kind==='text' ? <>{inline(first.text,pages)}<Blocks blocks={others}/></> : <Blocks blocks={item.blocks}/>}
          </li>
        })
        return block.ordered ? <ol key={i} start={block.start}>{items}</ol> : <ul key={i}>{items}</ul>
      }
      case 'text': return <p key={i}>{inline(block.text,pages)}</p>
    }
  })
}

export function Markdown({text,note,pages}:{text:string; note?:NoteActions; pages?:PageActions}) {
  const blocks = useMemo(()=>parseMarkdown(text),[text])
  const links = useMemo(()=>{
    if (!pages?.links.length) return undefined
    const byText = new Map(pages.links.map(link=>[link.raw,link]))
    // The longest first, because one can be the start of another.
    const texts = [...byText.keys()].sort((a,b)=>b.length-a.length).map(raw=>raw.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
    return {pattern:new RegExp(texts.join('|')),byText,open:pages.open}
  },[pages?.links,pages?.open])
  return <Note.Provider value={note}><Pages.Provider value={links}><div className="markdown"><Blocks blocks={blocks}/></div></Pages.Provider></Note.Provider>
}
