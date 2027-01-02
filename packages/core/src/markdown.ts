/**
 * The Markdown that Solum shows, for the app that draws it and for what changes the text of a model. Both have to agree on what is
 * code, so there is one reader.
 */

/** `line` is where the item starts in the source, counted from 0. */
type Item = {done?:boolean; line:number; blocks:Block[]}
export type Block =
  | {kind:'heading'; level:number; text:string}
  | {kind:'code'; text:string}
  | {kind:'quote'; blocks:Block[]}
  | {kind:'list'; ordered:boolean; start:number; items:Item[]}
  | {kind:'table'; head:string[]; rows:string[][]}
  | {kind:'rule'}
  | {kind:'text'; text:string}

const FENCE = /^ {0,3}(`{3,}|~{3,})[^`]*$/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
/** Not with a Korean date, such as `2026. 12. 29.` or `12. 29.`, which only looks like numbers of a list. `1. 12. 29.` is an item with a date. */
const ITEM = /^( *)(?!\d{4}\. *\d{1,2}\.|\d{1,2}\. *\d{1,2}\.(?! *\d{1,2}\.|\d))([-*+]|\d{1,9}[.)])(?: +(.*))?$/
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/
const QUOTE = /^ {0,3}> ?/
const TABLE_RULE = /^ {0,3}\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/
export const MAX_DEPTH = 8

const cells = (line:string) => line.trim().replace(/^\||(?<!\\)\|$/g,'').split(/(?<!\\)\|/).map(cell=>cell.trim().replaceAll('\\|','|'))
const indentOf = (line:string) => line.length-line.trimStart().length

/** Tells which lines of the source a block of code, a text or a row of a table is made of. Other blocks have one line for each text. */
type Seen = (kind:'code'|'text'|'row',lines:number[])=>void

/** `at` has the line in the whole source of each line here. */
export function parseMarkdown(source:string|string[],depth=0,at?:number[],seen?:Seen):Block[] {
  const lines = typeof source==='string' ? source.replace(/\r\n?/g,'\n').replaceAll('\t','    ').split('\n') : source
  const lineOf = (i:number) => at?.[i]??i
  const saw = (kind:'code'|'text'|'row',from:number,to:number) => seen?.(kind,Array.from({length:to-from},(_,k)=>lineOf(from+k)))
  if (depth>MAX_DEPTH) { saw('text',0,lines.length); return [{kind:'text',text:lines.join('\n')}] }
  const blocks:Block[] = []
  let i = 0
  while (i<lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    const fence = FENCE.exec(line)?.[1]
    if (fence) {
      const code:string[] = [], from = i
      const end = new RegExp('^ {0,3}'+fence[0]+'{'+fence.length+',} *$')
      const indent = indentOf(line)
      // Without an end, the rest is code. An answer can be cut off.
      for (i++; i<lines.length&&!end.test(lines[i]!); i++) code.push(lines[i]!.slice(Math.min(indent,indentOf(lines[i]!))))
      i++
      saw('code',from,Math.min(i,lines.length))
      blocks.push({kind:'code',text:code.join('\n')})
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) { blocks.push({kind:'heading',level:heading[1]!.length,text:heading[2]!}); i++; continue }
    if (RULE.test(line)) { blocks.push({kind:'rule'}); i++; continue }
    if (QUOTE.test(line)) {
      const quoted:string[] = [], from:number[] = []
      for (; i<lines.length&&QUOTE.test(lines[i]!); i++) { quoted.push(lines[i]!.replace(QUOTE,'')); from.push(lineOf(i)) }
      blocks.push({kind:'quote',blocks:parseMarkdown(quoted,depth+1,from,seen)})
      continue
    }
    if (line.includes('|')&&i+1<lines.length&&TABLE_RULE.test(lines[i+1]!)&&cells(line).length===cells(lines[i+1]!).length) {
      const head = cells(line)
      const rows:string[][] = []
      saw('row',i,i+1)
      for (i+=2; i<lines.length&&lines[i]!.includes('|'); i++) saw('row',i,i+1),rows.push(head.map((_,column)=>cells(lines[i]!)[column]??''))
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
        items.push({...(task&&{done:task[1]!==' '}),line:from[0]!,blocks:parseMarkdown(inner,depth+1,from,seen)})
        // One empty line may stand between two items.
        if (i+1<lines.length&&!lines[i]!.trim()&&ITEM.test(lines[i+1]!)) i++
      }
      blocks.push({kind:'list',ordered,start:ordered?parseInt(first[2]!):1,items})
      continue
    }
    const text = [line], from = i
    for (i++; i<lines.length&&lines[i]!.trim()&&!startsBlock(lines[i]!)&&!ITEM.test(lines[i]!); i++) text.push(lines[i]!)
    saw('text',from,i)
    blocks.push({kind:'text',text:text.join('\n')})
  }
  return blocks
}

const startsBlock = (line:string) => FENCE.test(line)||HEADING.test(line)||RULE.test(line)||QUOTE.test(line)

// Every part is bounded by characters that it cannot hold itself, so that no text takes long.
export const INLINE = /(`+)(?!`)([^]*?[^`])\1(?!`)|!?\[([^\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?: +"[^"\n]*")?\)|\*\*(?=\S)([^*\n]+(?:\*[^*\n]+\*[^*\n]*)*)\*\*|~~(?=\S)([^~\n]+)~~|(?<![*\p{L}\p{N}])\*(?=\S)([^*\n]+)\*(?!\*)|(?<![_\p{L}\p{N}])_(?=\S)([^_\n]+)_(?![_\p{L}\p{N}])|(https?:\/\/[^\s<>()"'`]+[^\s<>()"'`.,:;!?\]])|\\([!-/:-@[-`{-~])/u

/** Where code within a line begins and ends, with its marks. */
function codeIn(text:string,offset=0,depth=0):[number,number][] {
  const found:[number,number][] = []
  for (let at = 0; at<text.length&&depth<=MAX_DEPTH;) {
    const match = INLINE.exec(text.slice(at))
    if (!match) break
    const [all,,code,label,,bold,gone,star,underline] = match, start = at+match.index, inner = label||bold||gone||star||underline
    if (code!==undefined) found.push([offset+start,offset+start+all.length])
    else if (inner) found.push(...codeIn(inner,offset+start+all.indexOf(inner),depth+1))
    at = start+all.length
  }
  return found
}

/** Code ranges in the original source, including their delimiters. */
function markdownCodeRanges(source:string):[number,number][] {
  const parts = source.split(/(\r\n|\r|\n)/), starts:number[] = []
  for (let i = 0, at = 0; i<parts.length; at += parts[i]!.length, i++) if (i%2===0) starts.push(at)
  const whole = (line:number) => parts[line*2]??'', kept:[number,number][] = [], read = new Set<number>()
  parseMarkdown(source,0,undefined,(kind,lines)=>{
    const from = starts[lines[0]!]!, last = lines.at(-1)!, to = starts[last]!+whole(last).length
    lines.forEach(line=>read.add(line))
    if (kind==='code') kept.push([from,to])
    else if (kind==='text') kept.push(...codeIn(source.slice(from,to),from))
    else {
      let at = from
      for (const cell of source.slice(from,to).split(/(?<!\\)\|/)) { kept.push(...codeIn(cell,at)); at += cell.length+1 }
    }
  })
  starts.forEach((start,line)=>{ if (!read.has(line)) kept.push(...codeIn(whole(line),start)) })
  return kept.sort(([a],[b])=>a-b)
}

/** The same Markdown with `change` made to everything but its code. */
export function changeProse(source:string,change:(text:string)=>string):string {
  let changed = '', at = 0
  for (const [from,to] of markdownCodeRanges(source)) { changed += change(source.slice(at,from))+source.slice(from,to); at = to }
  return changed+change(source.slice(at))
}


/** Hide complete HTML comments in the rendered view only. Source line breaks
 * remain intact for editable checklists; an escaped opener or code is literal.
 * Other HTML is still displayed inertly by the React renderer. */
export function hideMarkdownComments(source:string):string {
  if (!source.includes('<!--')) return source
  let ranges=markdownCodeRanges(source), cursor=0, output='', previous=0, rangeIndex=0, reparses=0
  const hidden:[number,number][]=[]
  while (cursor<source.length) {
    const from=source.indexOf('<!--',cursor)
    if (from<0) break
    cursor=from+4
    while (rangeIndex<ranges.length && ranges[rangeIndex]![1]<=from) rangeIndex++
    const range=ranges[rangeIndex]
    if (range && range[0]<=from) { cursor=range[1]; continue }
    let slashes=0
    for(let at=from-1;at>=0&&source[at]==='\\';at--) slashes++
    if (slashes%2 || source[from+4]==='>' || source.slice(from+4,from+6)==='->') continue
    const end=source.indexOf('-->',cursor)
    if (end<0) break
    const to=end+3, comment=source.slice(from,to)
    output+=source.slice(previous,from)+comment.replace(/[^\r\n]/g,'')
    previous=cursor=to
    // If Markdown-looking content inside this comment affected code parsing,
    // recompute the subsequent ranges from the masked source. Preserve offsets.
    // Bound reparses for deliberately adversarial text; keep the remainder visible.
    hidden.push([from,to])
    let overlap=rangeIndex
    while (overlap<ranges.length && ranges[overlap]![1]<=to) overlap++
    if (ranges[overlap] && ranges[overlap]![0]<to) {
      if (++reparses>16) break
      let masked='', at=0
      for(const [start,end] of hidden) { masked+=source.slice(at,start)+source.slice(start,end).replace(/[^\r\n]/g,' '); at=end }
      ranges=markdownCodeRanges(masked+source.slice(at)); rangeIndex=0
    }
  }
  return output+source.slice(previous)
}


/** The words of one line without its marks. A link keeps its address, and code stays as it is. */
function plainInline(text:string,depth=0):string {
  let plain = ''
  for (let at = 0; at<text.length;) {
    const match = depth<=MAX_DEPTH ? INLINE.exec(text.slice(at)) : null
    if (!match) return plain+text.slice(at)
    const [all,,code,label,address,bold,gone,star,underline,url,sign] = match, inner = bold??star??underline
    plain += text.slice(at,at+match.index)
    if (code!==undefined) plain += code
    else if (label!==undefined) { const words = plainInline(label,depth+1); plain += !address||words===address ? words : words ? `${words} (${address})` : address }
    // Without its marks, what was struck out would stand there like what counts.
    else if (gone!==undefined) plain += `~~${plainInline(gone,depth+1)}~~`
    else plain += inner!==undefined ? plainInline(inner,depth+1) : url??sign??all
    at += match.index+all.length
  }
  return plain
}

function plainBlocks(blocks:Block[]):string {
  return blocks.map((block,i)=>{
    // A list belongs to the line before it, and a heading to what follows.
    const before = blocks[i-1]?.kind, between = !i?'':before==='heading'||before==='text'&&block.kind==='list'?'\n':'\n\n'
    const indented = (text:string,by:string) => text.split('\n').join('\n'+by)
    switch (block.kind) {
      case 'code': return between+block.text
      case 'rule': return between+'———'
      case 'quote': return between+plainBlocks(block.blocks).split('\n').map(line=>('> '+line).trimEnd()).join('\n')
      case 'list': return between+block.items.map(({done,blocks:item},n)=>{
        const mark = done!==undefined ? done?'☑':'☐' : block.ordered ? `${block.start+n}.` : '•'
        return `${mark} ${indented(plainBlocks(item),'   ')}`
      }).join('\n')
      case 'table': {
        const head = block.head.map(cell=>plainInline(cell))
        // Each row by itself: what it is about first, and then every value with the name of its column.
        return between+(block.rows.length?block.rows:[block.head]).map(row=>{
          const [first='',...rest] = row.map(cell=>plainInline(cell))
          const values = rest.flatMap((value,n)=>!value?[]:[head.length>2&&head[n+1]?`${head[n+1]}: ${value}`:value])
          return '• '+[first,values.join(', ')].filter(Boolean).join(' – ')
        }).join('\n')
      }
      default: return between+plainInline(block.text)
    }
  }).join('')
}

/** The same text for a place that shows no Markdown, such as a messenger. */
export const plainMarkdown = (source:string):string => plainBlocks(parseMarkdown(hideMarkdownComments(source)))

/** How much of a text is read for what it says first, and how long that can be. */
const FIRST = {read:8000,least:12,most:160}
/** What a page can begin with for other programs, such as its tags. */
export const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n(?:[^]*?\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/
/** A link with its address, or to a page by its name. */
const LINK = /!?\[([^\]\n]*)\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*(?: +"[^"\n]*")?\)|!?\[\[([^\]|#\\\n]+)(?:#[^\]|\\\n]*)?(?:\\?\|([^\]\n]*))?\]\]/g
/** Not after "e.g." where a small letter follows, and not within a date such as `2026. 12. 29.`. */
const SENTENCE = /[^]+?(?:(?:[!?…]|\D\.(?!\s+[\p{Ll}\d])|\d\.(?=\s+\p{Lu}|\s*$))["'”’)\]]*(?=\s|$)|[。！？]["'”’」』）]*|$)/gu

/** What stands before the words of a line of a list or a quote. */
const MARKER = /^\s*(?:>\s*)*(?:(?:•|\d+\.)\s+)?(?:[☐☑]\s+)?/
const withNames = (source:string) => source.replace(LINK,(_,label,page,alias)=>label??alias??page)

/** Some lines of a page as they read, without marks and with their links by the names. */
export const plainText = (source:string):string => plainMarkdown(withNames(source))

/** The same as one line of words. */
export const plainLine = (source:string):string => plainText(source).split('\n').map(line=>line.replace(MARKER,'').trim()).filter(Boolean).join(' ')

/** What a text says first, in one line without marks: a sentence, and the next one too where that is only a word or two. */
export function firstSentence(source:string):string {
  const start = withNames(hideMarkdownComments(source.slice(0,FIRST.read).replace(FRONT_MATTER,'')).replace(/<!--[^]*$/,''))
  for (const block of parseMarkdown(start)) {
    if (block.kind==='heading'||block.kind==='code'||block.kind==='rule') continue
    const lines = plainBlocks([block]).split('\n').map(line=>(block.kind==='text'?line:line.replace(MARKER,'')).trim()).filter(Boolean)
    let said = ''
    for (const sentence of (block.kind==='text'?[lines.join(' ')]:lines).flatMap(line=>line.match(SENTENCE)??[])) {
      said += (!said?'':/\p{P}$/u.test(said)?' ':' · ')+sentence.trim()
      if (said.length>=FIRST.least) break
    }
    if (said.length>FIRST.most) said = said.slice(0,FIRST.most).replace(/\s+\S{0,20}$/,'')+'…'
    if (said) return said
  }
  return ''
}
