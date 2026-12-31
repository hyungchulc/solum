import {parseMarkdown} from '../../../../packages/core/src/markdown'

const cells=(line:string)=>line.trim().replace(/^\||\|$/g,'').split('|').length
/** A mark that waits for what belongs to it: of a heading, a list, a quote, a line, code or a table. */
const BARE=/^\s*(?:#{1,6}|[-*+_]{1,2}|[-*+] +\[[ xX]?\]?|>|\d{1,9}[.)]|`{1,3}|~{1,3}|!?\[)\s*$/
const TOKEN=/\\[^]|https?:\/\/\S+|(`+)|\*\*|~~|\*|_/g
const wordy=/[\p{L}\p{N}]/u

/** Ends the marks that are still open at the end of a line, as the reader of the Markdown would take them. */
function closeLine(line:string):string {
  // A link whose address is still coming is its text until then. Not in code, and not an index such as list[i.
  const link=/!?\[([^\]\n]*)(\]\([^)\n]*)?$/.exec(line),before=link?line.slice(0,link.index):''
  if(link&&before.split('`').length%2&&(link[2]!==undefined||!wordy.test(before.at(-1)??'')))
    // The number of a source comes whole.
    line=before+(link[2]===undefined&&/^[RMC]?\d*$/.test(link[1]!)?'':link[1]!)
  const open:{mark:string;from:number}[]=[]
  TOKEN.lastIndex=0
  for(let found=TOKEN.exec(line);found;found=TOKEN.exec(line)){
    const [all,code]=found,at=found.index,end=at+all.length
    if(code){
      const rest=line.slice(end),close=new RegExp('(?<!`)'+code+'(?!`)').exec(rest)
      if(close){TOKEN.lastIndex=end+close.index+code.length;continue}
      const text=rest.replace(/`+$/,'')
      if(!text)line=line.slice(0,at)
      else {line=line.slice(0,end)+text;open.push({mark:code,from:at})}
      break
    }
    if(!/^(?:\*\*?|~~|_)$/.test(all))continue
    const before=line[at-1]??' ',next=line[end]
    const begun=open.findIndex(({mark})=>mark===all)
    if(begun>=0&&/\S/.test(before)){open.splice(begun);continue}
    // Half of a mark, or one that has nothing yet.
    if(next===undefined){line=line.slice(0,at);break}
    if(/\S/.test(next)&&(all.length===2||!wordy.test(before)))open.push({mark:all,from:at})
  }
  line=line.trimEnd()
  // Without anything after it, a mark says nothing yet.
  for(let last=open.at(-1);last&&last.from+last.mark.length>=line.length;last=open.at(-1)){line=line.slice(0,last.from).trimEnd();open.pop()}
  return line+open.reverse().map(({mark})=>mark).join('')
}

/** An answer that is still written, as it will look: what its last line has begun is ended, and a mark without its text waits. */
export function closeMarkdown(text:string):string {
  const lines=text.replace(/\r\n?/g,'\n').split('\n'),at=lines.length-1,last=lines[at]!
  let code=false,table=false,known=false
  parseMarkdown(lines,0,undefined,(kind,where)=>{if(kind==='row'&&where.includes(at-1))known=true;if(where.includes(at)){if(kind==='code')code=true;if(kind==='row')table=true}})
  if(code)return /^\s*(?:`{1,2}|~{1,2})$/.test(last)?lines.slice(0,-1).join('\n'):text
  const hidden=last.lastIndexOf('<!--')
  if(hidden>=0&&!last.includes('-->',hidden)&&last.slice(0,hidden).split('`').length%2)return [...lines.slice(0,-1),last.slice(0,hidden)].join('\n')
  const kept=lines.slice(0,-1),head=kept.at(-1),rule=(row:string)=>'|'+' - |'.repeat(cells(row))
  if(!last.trim())return head&&!known&&/^ {0,3}\|.*\|/.test(head)?[...kept,rule(head)].join('\n'):text
  // The first row of a table is one only with the line under it.
  if(!table&&head?.includes('|')&&/^[\s|:-]+$/.test(last)&&/--|\|/.test(last))return [...kept,rule(head)].join('\n')
  if(!table&&/^ {0,3}\|/.test(last)){
    const row=closeLine(last)
    return cells(row)<2?kept.join('\n'):[...kept,row,rule(row)].join('\n')
  }
  if(BARE.test(last))return kept.join('\n')
  return [...kept,closeLine(last)].join('\n')
}
