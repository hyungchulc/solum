const RECORD='solum://record/'
export function linkedRecord(href:string):string|undefined {
  try {return href.startsWith(RECORD)?decodeURIComponent(href.slice(RECORD.length)):undefined}
  catch {return undefined}
}

/** The same text with the box in this line of a checklist ticked or not, and nothing else changed. Null when that line has none. */
export function setTask(source:string,line:number,done:boolean):string|null {
  const parts=source.split(/(\r\n|\r|\n)/)
  const found=/^((?:[ \t]*>)*(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)+)\[[ xX]\](?=[ \t])/.exec(parts[line*2]??'')
  if(!found) return null
  parts[line*2]=found[1]+(done?'[x]':'[ ]')+parts[line*2].slice(found[0].length)
  return parts.join('')
}

/** What takes the place of the text from `from` to `to`, and what is selected after that. */
export interface Edit {from:number;to:number;text:string;select:[number,number]}

export const blockKinds=['h1','h2','h3','bullets','numbers','tasks','quote','code','divider','table','record'] as const
export type BlockKind=typeof blockKinds[number]

/** `|` is where the cursor goes. */
const templates:Record<Exclude<BlockKind,'record'>,string>={
  h1:'# |',h2:'## |',h3:'### |',bullets:'- |',numbers:'1. |',tasks:'- [ ] |',quote:'> |',code:'```\n|\n```',divider:'---\n|',
  table:'¦ | ¦  ¦\n¦ --- ¦ --- ¦\n¦  ¦  ¦',
}

/** The `/` that opens the menu starts a line, and has no other one after it, so that a path does not open it. */
export function slashAt(text:string,cursor:number):{from:number;query:string}|undefined {
  const start=text.lastIndexOf('\n',cursor-1)+1
  const found=/^([ \t]*)\/([^/\n]{0,30})$/.exec(text.slice(start,cursor))
  return found?{from:start+found[1].length,query:found[2]}:undefined
}

export function insertBlock(text:string,from:number,to:number,kind:Exclude<BlockKind,'record'>):Edit {
  const template=templates[kind]
  const cursor=template.indexOf('|')
  let block=template.slice(0,cursor)+template.slice(cursor+1)
  block=block.replaceAll('¦','|')
  // Under a line of text, dashes would make that line a heading elsewhere, and a table would be part of its paragraph.
  const start=text.lastIndexOf('\n',from-1)+1
  const above=start?text.slice(text.lastIndexOf('\n',start-2)+1,start-1):''
  const gap=(kind==='divider'||kind==='table')&&above.trim()?'\n':''
  const at=from+gap.length+cursor
  return {from,to,text:gap+block,select:[at,at]}
}

export function insertRecordLink(from:number,to:number,{id,title}:{id:string;title:string}):Edit {
  const name=title.replace(/\s+/g,' ').replaceAll('[','(').replaceAll(']',')').replace(/[\\*_~`]/g,'\\$&')
  const text=`[${name}](${RECORD}${encodeURIComponent(id)})`
  return {from,to,text,select:[from+text.length,from+text.length]}
}

/** Puts marks around the selection, or takes them away when they are there. */
export function toggleMark(text:string,from:number,to:number,mark:string):Edit {
  const inner=text.slice(from,to), size=mark.length
  // A single * next to another one belongs to bold.
  const alone=(before:string,after:string)=>mark!=='*'||(before!=='*'&&after!=='*')
  if(text.slice(from-size,from)===mark&&text.slice(to,to+size)===mark&&alone(text[from-size-1]??'',text[to+size]??'')) return {from:from-size,to:to+size,text:inner,select:[from-size,to-size]}
  return {from,to,text:mark+inner+mark,select:[from+size,to+size]}
}

export function toggleLink(text:string,from:number,to:number):Edit {
  const inner=text.slice(from,to)
  if(/^https?:\/\/\S+$/.test(inner)) return {from,to,text:`[](${inner})`,select:[from+1,from+1]}
  return {from,to,text:`[${inner}](https://)`,select:[from+inner.length+3,from+inner.length+11]}
}

/** A Korean date, such as `2026. 12. 29.` or `12. 29.`, begins like an item of a numbered list. `1. 12. 29.` is an item with a date. */
const DATE=/^[ \t]*(?:\d{4}\.[ \t]*\d{1,2}\.|\d{1,2}\.[ \t]*\d{1,2}\.(?![ \t]*\d{1,2}\.|\d))/

/** Enter in a list or a quote: the next item, or the end of the list when this one is empty. Undefined for an ordinary new line. */
export function continueLine(text:string,cursor:number):Edit|undefined {
  const start=text.lastIndexOf('\n',cursor-1)+1
  const line=text.slice(start,cursor)
  const found=/^([ \t]*)(?:([-*+])|(\d{1,8})([.)])|(>))[ \t]+(\[[ xX]\][ \t]+)?/.exec(line)
  if(!found||DATE.test(line)) return undefined
  const end=text.indexOf('\n',cursor)
  if(line.length===found[0].length&&!text.slice(cursor,end<0?undefined:end).trim()) return {from:start,to:cursor,text:'',select:[start,start]}
  const [,indent,bullet,number,dot,quote,task]=found
  const next='\n'+indent+(bullet??quote??String(Number(number)+1)+dot)+' '+(task?'[ ] ':'')
  return {from:cursor,to:cursor,text:next,select:[cursor+next.length,cursor+next.length]}
}
