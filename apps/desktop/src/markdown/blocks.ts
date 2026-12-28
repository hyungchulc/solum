/** The Markdown that notes of records use. No React here. */

export interface ListItem {
  text: string
  depth: number
  ordered: boolean
  /** Only for a checklist. */
  done?: boolean
  /** Counted from 0 in the source. */
  line: number
}
export type Block =
  | {kind:'heading';level:number;text:string}
  | {kind:'code';text:string}
  | {kind:'quote'|'text';lines:string[]}
  | {kind:'list';items:ListItem[]}
  | {kind:'table';head:string[];rows:string[][]}
  | {kind:'rule'}

const FENCE=/^ {0,3}(`{3,}|~{3,})/
const HEADING=/^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/
const ITEM=/^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/
const TASK=/^\[([ xX])\](?:[ \t]+(.*))?$/
const RULE=/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const QUOTE=/^ {0,3}>[ ]?/
const DASHES=/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

const cells=(line:string)=>line.trim().replace(/^\|/,'').replace(/(?<!\\)\|$/,'').split(/(?<!\\)\|/).map(cell=>cell.trim().replaceAll('\\|','|'))

export function parseBlocks(source:string):Block[] {
  const lines=source.replace(/\r\n?/g,'\n').split('\n')
  const blocks:Block[]=[]
  const isTable=(i:number)=>lines[i].includes('|')&&i+1<lines.length&&lines[i+1].includes('|')&&DASHES.test(lines[i+1])
  const starts=(i:number)=>[FENCE,HEADING,ITEM,RULE,QUOTE].some(pattern=>pattern.test(lines[i]))||isTable(i)
  for(let i=0;i<lines.length;) {
    const line=lines[i], heading=HEADING.exec(line), fence=FENCE.exec(line)?.[1]
    if(!line.trim()) {i++;continue}
    if(fence) {
      const code:string[]=[]
      for(i++;i<lines.length;i++) {
        const end=FENCE.exec(lines[i])?.[1]
        if(end&&end[0]===fence[0]&&end.length>=fence.length&&lines[i].trim()===end) break
        code.push(lines[i])
      }
      i++
      blocks.push({kind:'code',text:code.join('\n')})
    } else if(heading) {
      blocks.push({kind:'heading',level:heading[1].length,text:heading[2]}); i++
    } else if(RULE.test(line)) {
      blocks.push({kind:'rule'}); i++
    } else if(QUOTE.test(line)) {
      const quote:string[]=[]
      while(i<lines.length&&QUOTE.test(lines[i])) quote.push(lines[i++].replace(QUOTE,''))
      blocks.push({kind:'quote',lines:quote})
    } else if(isTable(i)) {
      const head=cells(line), rows:string[][]=[]
      for(i+=2;i<lines.length&&lines[i].trim()&&lines[i].includes('|');i++) rows.push(cells(lines[i]))
      blocks.push({kind:'table',head,rows})
    } else if(ITEM.test(line)) {
      const items:ListItem[]=[]
      for(;i<lines.length&&!RULE.test(lines[i]);i++) {
        const found=ITEM.exec(lines[i])
        if(!found) break
        const [,indent,mark,text='']=found, task=TASK.exec(text)
        items.push({text:task?task[2]??'':text,depth:Math.min(6,Math.floor(indent.replaceAll('\t','  ').length/2)),ordered:/\d/.test(mark),line:i,...(task&&{done:task[1]!==' '})})
      }
      blocks.push({kind:'list',items})
    } else {
      const text=[line]
      for(i++;i<lines.length&&lines[i].trim()&&!starts(i);i++) text.push(lines[i])
      blocks.push({kind:'text',lines:text})
    }
  }
  return blocks
}

/** The same text with one box of a checklist ticked or not, and nothing else changed. Null when that line has none. */
export function setTask(source:string,line:number,done:boolean):string|null {
  const parts=source.split(/(\r\n|\r|\n)/)
  const text=parts[line*2]
  if(text===undefined||!TASK.test(ITEM.exec(text)?.[3]??'')) return null
  parts[line*2]=text.replace(/\[[ xX]\]/,done?'[x]':'[ ]')
  return parts.join('')
}

export const recordLink=(id:string)=>'solum://record/'+encodeURIComponent(id)
export function linkedRecord(href:string):string|undefined {
  try {return href.startsWith('solum://record/')?decodeURIComponent(href.slice('solum://record/'.length)):undefined}
  catch {return undefined}
}
