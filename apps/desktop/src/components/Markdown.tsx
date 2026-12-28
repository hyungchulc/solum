import { Fragment, type ReactNode } from 'react'
import { linkedRecord, parseBlocks, type ListItem } from '../markdown/blocks'
import type { OneDbRecord } from '../api'
import { useI18n } from '../i18n'

const INLINE=/\\([\\`*_{}[\]()#+\-.!|~>])|`([^`\n]+)`|\[((?:\\.|[^\]\\\n])*)\]\(<?([^\s)<>]+)>?(?:[ \t]+"[^"\n]*")?\)|\*\*(?=\S)(.+?)(?<=\S)\*\*|~~(?=\S)(.+?)(?<=\S)~~|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<!\w)_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g

/**
 * Notes as they look. It makes React elements only, so HTML in a note stays text and nothing in it runs. A picture from
 * elsewhere is not loaded, because that would tell its server that the note was opened.
 */
export function Markdown({source,records,open,tick}:{
  source:string; records:OneDbRecord[]
  /** Left out while opening another record would lose something. */
  open?:(record:OneDbRecord)=>void
  /** Left out while a box cannot be ticked. */
  tick?:(line:number,done:boolean)=>void
}) {
  const {t}=useI18n()
  function inline(text:string):ReactNode[] {
    const out:ReactNode[]=[]
    let last=0
    for(const found of text.matchAll(INLINE)) {
      if(found.index>last) out.push(text.slice(last,found.index))
      const key=found.index
      last=key+found[0].length
      const [all,escaped,code,label,href,bold,struck,starred,scored,address]=found
      if(escaped!==undefined) out.push(escaped)
      else if(code!==undefined) out.push(<code key={key}>{code}</code>)
      else if(href!==undefined) {
        const id=linkedRecord(href), record=records.find(item=>item.id===id)
        if(record) out.push(<button key={key} type="button" className="text-accent underline underline-offset-2 text-left" disabled={!open} title={open?undefined:t('Save your changes before you open it.')} onClick={()=>open?.(record)}>{label?inline(label):record.title}</button>)
        else if(/^(https?:\/\/|mailto:)/i.test(href)) out.push(<a key={key} href={href} target="_blank" rel="noreferrer noopener">{label?inline(label):href}</a>)
        else out.push(<span key={key} className="muted" title={id===undefined?href:t('This record is not in One DB.')}>{label?inline(label):href}</span>)
      }
      else if(bold!==undefined) out.push(<strong key={key}>{inline(bold)}</strong>)
      else if(struck!==undefined) out.push(<del key={key}>{inline(struck)}</del>)
      else if(starred!==undefined||scored!==undefined) out.push(<em key={key}>{inline(starred??scored)}</em>)
      else out.push(<a key={key} href={address??all} target="_blank" rel="noreferrer noopener">{all}</a>)
    }
    if(last<text.length) out.push(text.slice(last))
    return out
  }
  const lines=(list:string[])=>list.map((line,i)=><Fragment key={i}>{i>0&&<br/>}{inline(line)}</Fragment>)
  /** The items from `from` on that are at least as deep as `depth`, with the deeper ones inside. */
  function list(items:ListItem[],from:number,depth:number):[ReactNode,number] {
    const {ordered}=items[from], out:ReactNode[]=[]
    let i=from
    while(i<items.length&&items[i].depth>=depth) {
      const item=items[i], inside:ReactNode[]=[]
      if(item.ordered!==ordered) break
      i++
      while(i<items.length&&items[i].depth>item.depth) {
        const [part,next]=list(items,i,item.depth+1)
        inside.push(<Fragment key={i}>{part}</Fragment>)
        i=next
      }
      out.push(<li key={item.line} className={item.done===undefined?undefined:'task'}>
        {item.done===undefined?inline(item.text):<label><input type="checkbox" checked={item.done} disabled={!tick} onChange={e=>tick?.(item.line,e.target.checked)}/><span className={item.done?'line-through text-tertiary':undefined}>{inline(item.text)}</span></label>}{inside}</li>)
    }
    return [ordered?<ol>{out}</ol>:<ul>{out}</ul>,i]
  }
  function lists(items:ListItem[]) {
    const out:ReactNode[]=[]
    for(let i=0;i<items.length;) {const [part,next]=list(items,i,items[i].depth);out.push(<Fragment key={i}>{part}</Fragment>);i=next}
    return out
  }
  return <div className="markdown">{parseBlocks(source).map((block,i)=>{
    switch(block.kind) {
      case 'heading': {const Tag=('h'+Math.min(6,block.level+2)) as 'h3';return <Tag key={i}>{inline(block.text)}</Tag>}
      case 'code': return <pre key={i}><code>{block.text}</code></pre>
      case 'quote': return <blockquote key={i}>{lines(block.lines)}</blockquote>
      case 'rule': return <hr key={i}/>
      case 'list': return <Fragment key={i}>{lists(block.items)}</Fragment>
      case 'table': return <div key={i} className="overflow-x-auto"><table><thead><tr>{block.head.map((cell,j)=><th key={j}>{inline(cell)}</th>)}</tr></thead>
        <tbody>{block.rows.map((row,r)=><tr key={r}>{block.head.map((_,j)=><td key={j}>{inline(row[j]??'')}</td>)}</tr>)}</tbody></table></div>
      default: return <p key={i}>{lines(block.lines)}</p>
    }
  })}</div>
}
