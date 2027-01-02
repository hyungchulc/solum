import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Code, Heading1, Heading2, Heading3, Link2, List, ListChecks, ListOrdered, Minus, Quote, Table2, type LucideIcon } from 'lucide-react'
import type { OneDbRecord } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { pressed } from '../shortcuts'
import { blockKinds, continueLine, insertBlock, insertRecordLink, slashAt, toggleLink, toggleMark, type BlockKind, type Edit } from '../markdown/editing'

/** `words` find a block in both languages, whichever one the app speaks. */
const blocks:Record<BlockKind,{name:MessageKey;icon:LucideIcon;words:string}>={
  h1:{name:'Heading 1',icon:Heading1,words:'h1 title 제목1'},h2:{name:'Heading 2',icon:Heading2,words:'h2 제목2'},h3:{name:'Heading 3',icon:Heading3,words:'h3 제목3'},
  bullets:{name:'Bulleted list',icon:List,words:'bullet list ul 목록'},numbers:{name:'Numbered list',icon:ListOrdered,words:'number ordered ol 번호 목록'},
  tasks:{name:'Checklist',icon:ListChecks,words:'todo task check 할일 체크리스트'},quote:{name:'Quote',icon:Quote,words:'quote 인용'},code:{name:'Code block',icon:Code,words:'code 코드'},
  divider:{name:'Divider',icon:Minus,words:'divider line hr 구분선'},table:{name:'Table',icon:Table2,words:'table 표'},record:{name:'Link to a record',icon:Link2,words:'link record page 링크 기록 연결'},
}
const SHOWN=8

/** How far the start of this character is from the top of the text. A copy of the field with the same text shows it, because a text field does not say. */
function topOf(field:HTMLTextAreaElement,at:number) {
  const style=getComputedStyle(field), copy=document.createElement('div')
  for(const name of ['font','letterSpacing','padding','border','boxSizing','lineHeight'] as const) copy.style[name]=style[name]
  Object.assign(copy.style,{position:'absolute',visibility:'hidden',whiteSpace:'pre-wrap',overflowWrap:'break-word',width:field.offsetWidth+'px'})
  const mark=document.createElement('span')
  mark.textContent='/'
  copy.append(field.value.slice(0,at),mark)
  field.after(copy)
  const top=mark.offsetTop+mark.offsetHeight-field.scrollTop
  copy.remove()
  return Math.min(top,field.offsetHeight)
}

/** Plain Markdown, with a menu of blocks behind `/`. */
export function NotesEditor({value:given,change,records,own}:{value:string;change:(text:string)=>void;records:OneDbRecord[];own?:string}) {
  const {t}=useI18n()
  // A text field has one character at the end of a line, and says where the cursor is by that. An imported note can have two.
  const value=given.replace(/\r\n?/g,'\n')
  const field=useRef<HTMLTextAreaElement>(null)
  const list=useRef<HTMLUListElement>(null)
  const composing=useRef(false)
  /** `linking` once a record is to be chosen. What is typed after that finds one. */
  const [menu,setMenu]=useState<{from:number;query:string;top:number;linking:boolean}>()
  const [active,setActive]=useState(0)
  /** Where the menu was closed with Escape. It stays closed there. */
  const closed=useRef(-1)
  useLayoutEffect(()=>{
    const element=field.current!
    element.style.height='auto'
    // In a window that is not open yet, nothing has a height. Its rows give it one then.
    if(element.scrollHeight) element.style.height=element.scrollHeight+2+'px'
  },[value])

  const query=menu?.query.trim().normalize('NFC').toLowerCase()??''
  const items:{key:string;label:string;icon:LucideIcon;pick:()=>void}[]=!menu?[]:menu.linking
    ?records.filter(({id,title})=>id!==own&&title.normalize('NFC').toLowerCase().includes(query)).slice(0,SHOWN)
      .map(record=>({key:record.id,label:record.title,icon:Link2,pick:()=>apply(insertRecordLink(menu.from,field.current!.selectionStart,record))}))
    :blockKinds.filter(kind=>[t(blocks[kind].name),blocks[kind].name,blocks[kind].words].some(text=>text.toLowerCase().includes(query)||text.toLowerCase().replaceAll(' ','').includes(query)))
      .map(kind=>({key:kind,label:t(blocks[kind].name),icon:blocks[kind].icon,pick:()=>{
        if(kind!=='record') {apply(insertBlock(value,menu.from,field.current!.selectionStart,kind));return}
        write({from:menu.from+1,to:field.current!.selectionStart,text:'',select:[menu.from+1,menu.from+1]})
        setActive(0); setMenu({...menu,query:'',linking:true})
      }}))
  const open=!!menu&&(!!items.length||menu.linking)
  // The menu can open below what is in sight of the window around it.
  useEffect(()=>{if(open) list.current?.scrollIntoView?.({block:'nearest'})},[open])
  useEffect(()=>{list.current?.children[active]?.scrollIntoView?.({block:'nearest'})},[active])

  /** As if it was typed, so that undo takes it back. */
  function write({from,to,text,select}:Edit) {
    const element=field.current!
    element.focus()
    element.setSelectionRange(from,to)
    const typed=from===to&&!text||(typeof document.execCommand==='function'&&document.execCommand(text?'insertText':'delete',false,text))
    if(!typed) {
      element.setRangeText(text)
      change(element.value)
    }
    element.setSelectionRange(...select)
  }
  function apply(edit:Edit) {setMenu(undefined);write(edit)}

  /** Follows the text and the cursor. A menu is not opened in the middle of a syllable, and an open one follows it. */
  function follow() {
    const element=field.current!
    const {value:text,selectionStart:cursor,selectionEnd}=element
    const slash=cursor===selectionEnd?slashAt(text,cursor):undefined
    if(!slash) {closed.current=-1;setMenu(undefined);return}
    if(slash.from===closed.current||(!menu&&composing.current)) return
    if(menu?.from===slash.from) {
      if(menu.query!==slash.query) {setActive(0);setMenu({...menu,query:slash.query})}
    } else {setActive(0);setMenu({...slash,top:topOf(element,slash.from),linking:false})}
  }
  function onKeyDown(event:KeyboardEvent<HTMLTextAreaElement>) {
    // While a syllable is made, Enter and the arrows belong to the input method. Safari says so only with the code.
    if(composing.current||isImeEvent(event)) return
    const {selectionStart:from,selectionEnd:to}=event.currentTarget
    if(open) {
      if(event.key==='ArrowDown'||event.key==='ArrowUp') {event.preventDefault();if(items.length) setActive((active+(event.key==='ArrowDown'?1:items.length-1))%items.length);return}
      if((event.key==='Enter'||event.key==='Tab')&&items.length) {event.preventDefault();items[Math.min(active,items.length-1)].pick();return}
      // Not the form around it.
      if(event.key==='Escape') {event.preventDefault();event.stopPropagation();closed.current=menu!.from;setMenu(undefined);return}
    }
    const mark=pressed(event,'bold')?'**':pressed(event,'italic')?'*':pressed(event,'code')?'`':undefined
    if(mark||pressed(event,'link')) {event.preventDefault();event.stopPropagation();write(mark?toggleMark(value,from,to,mark):toggleLink(value,from,to));return}
    if(event.key==='Enter'&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey&&from===to) {
      const next=continueLine(value,from)
      if(next) {event.preventDefault();write(next)}
    }
  }
  return <div className="relative">
    <textarea ref={field} className="field !leading-6 resize-none overflow-hidden" rows={2} aria-label={t('Notes')} placeholder={t('Add notes')} aria-describedby="notes-hint" value={value}
      aria-autocomplete="list" aria-controls={open?'notes-menu':undefined} aria-activedescendant={open&&items.length?'notes-menu-'+Math.min(active,items.length-1):undefined}
      onChange={e=>change(e.target.value)} onSelect={follow} onKeyDown={onKeyDown} onInput={follow}
      onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false;follow()}} onBlur={()=>setMenu(undefined)}/>
    <p id="notes-hint" className="muted mt-1">{t('Type / at the start of a line for headings, lists, tables and links to records.')}</p>
    {open&&<ul ref={list} id="notes-menu" role={items.length?'listbox':'status'} aria-label={items.length?t(menu!.linking?'Records':'Blocks'):undefined} className="absolute z-10 left-2 w-64 max-h-56 overflow-y-auto card !p-1 shadow-lg" style={{top:menu!.top+4}}>
      {items.map(({key,label,icon:Icon,pick},i)=><li key={key} id={'notes-menu-'+i} role="option" aria-selected={i===active} className="flex items-center gap-2 rounded-md px-2 py-1.5 cursor-pointer break-words"
        onMouseMove={()=>setActive(i)} onMouseDown={e=>e.preventDefault()} onClick={pick}><Icon size={16} className="shrink-0"/>{label}</li>)}
      {!items.length&&<li role="none" className="muted p-2">{t('No matching records')}</li>}
    </ul>}
  </div>
}
