import { Fragment, type ReactNode } from 'react'

/**
 * Shows a memory page as Markdown. It only builds React elements, so raw HTML in a page stays text and never runs.
 * Wikilinks and links to other pages become buttons that open that page.
 */

export interface PageLinkTarget {
  kind: 'wiki' | 'markdown'
  raw: string
  target: string
  label: string
  path: string | null
  suggestedPath: string
}

interface Props {
  source: string
  links: PageLinkTarget[]
  open: (path: string, exists: boolean) => void
  missingLabel: (name: string) => string
}

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: { text: string; done?: boolean }[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'rule' }
  | { kind: 'text'; lines: string[] }

const FENCE = /^ {0,3}(\x60{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const ITEM = /^\s*([-*+]|\d{1,9}[.)])\s+(.*)$/
const RULE = /^ {0,3}([-*_])(?: *\1){2,}\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    const fence = FENCE.exec(line)?.[1]
    if (fence) {
      const code: string[] = []
      i++
      while (i < lines.length && !(lines[i]!.trimStart().startsWith(fence[0]!.repeat(fence.length)) && FENCE.test(lines[i]!))) code.push(lines[i++]!)
      i++
      blocks.push({ kind: 'code', text: code.join('\n') })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) { blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]! }); i++; continue }
    if (RULE.test(line)) { blocks.push({ kind: 'rule' }); i++; continue }
    if (/^ {0,3}>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^ {0,3}> ?/, ''))
      blocks.push({ kind: 'quote', lines: quote })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!))
      blocks.push({ kind: 'table', head, rows })
      continue
    }
    const item = ITEM.exec(line)
    if (item) {
      const ordered = /\d/.test(item[1]!)
      const items: { text: string; done?: boolean }[] = []
      while (i < lines.length) {
        const next = ITEM.exec(lines[i]!)
        if (!next || /\d/.test(next[1]!) !== ordered) break
        const task = /^\[([ xX])\]\s+(.*)$/.exec(next[2]!)
        items.push(task ? { text: task[2]!, done: task[1] !== ' ' } : { text: next[2]! })
        i++
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }
    const text: string[] = []
    while (i < lines.length && lines[i]!.trim() && !FENCE.test(lines[i]!) && !HEADING.test(lines[i]!) && !ITEM.test(lines[i]!) &&
      !RULE.test(lines[i]!) && !/^ {0,3}>/.test(lines[i]!)) text.push(lines[i++]!)
    blocks.push({ kind: 'text', lines: text })
  }
  return blocks
}

const INLINE = /(!?)\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]|(!?)\[([^\]\n]*)\]\((<?)([^\s)>]+)(>?)(?:\s+"[^"\n]*")?\)|\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|__([^_\n]+)__|(?<![\w*])\*([^*\n]+)\*(?![\w*])|(?<![\w_])_([^_\n]+)_(?![\w_])|~~([^~\n]+)~~|(https?:\/\/[^\s<>()]+)/g

const safeHref = (href: string) => /^(https?:|mailto:)/i.test(href)

function Inline({ text, links, open, missingLabel }: { text: string } & Omit<Props, 'source'>) {
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  const used = new Set<PageLinkTarget>()
  const find = (kind: PageLinkTarget['kind'], raw: string) => {
    const hit = links.find(link => link.kind === kind && link.raw === raw && !used.has(link)) ?? links.find(link => link.raw === raw)
    if (hit) used.add(hit)
    return hit
  }
  const pageLink = (key: number, label: string, hit: PageLinkTarget | undefined, fallback: string) => {
    const exists = !!hit?.path
    const target = hit?.path ?? hit?.suggestedPath ?? fallback
    return <button key={key} type="button" className={'memory-link' + (exists ? '' : ' missing')} data-target={target}
      title={exists ? target : missingLabel(label)} onClick={() => open(target, exists)}>{label}</button>
  }
  for (const m of text.matchAll(INLINE)) {
    const at = m.index!
    if (at > last) out.push(text.slice(last, at))
    last = at + m[0].length
    const key = n++
    const [raw, embed, wiki, , alias, image, label, , href] = m
    if (wiki !== undefined) {
      const shown = alias?.trim() || wiki.trim()
      out.push(embed ? <span key={key} className="muted">{shown}</span> : pageLink(key, shown, find('wiki', raw), wiki.trim()))
    } else if (href !== undefined) {
      if (/\.md$/i.test(href.split('#')[0]!) && !/^[a-z][a-z\d+.-]*:/i.test(href)) {
        out.push(pageLink(key, label || href, find('markdown', raw), href))
      } else if (safeHref(href)) {
        out.push(<a key={key} href={href} target="_blank" rel="noreferrer noopener" className={image ? 'muted' : undefined}>{label || href}</a>)
      } else {
        out.push(<span key={key}>{label || href}</span>)
      }
    } else if (m[10] !== undefined) out.push(<code key={key}>{m[10]}</code>)
    else if (m[11] !== undefined || m[12] !== undefined) out.push(<strong key={key}><Inline text={(m[11] ?? m[12])!} links={links} open={open} missingLabel={missingLabel}/></strong>)
    else if (m[13] !== undefined || m[14] !== undefined) out.push(<em key={key}>{(m[13] ?? m[14])!}</em>)
    else if (m[15] !== undefined) out.push(<del key={key}>{m[15]}</del>)
    else if (m[16] !== undefined) out.push(<a key={key} href={m[16]} target="_blank" rel="noreferrer noopener">{m[16]}</a>)
  }
  if (last < text.length) out.push(text.slice(last))
  return <>{out}</>
}

export function MemoryMarkdown({ source, links, open, missingLabel }: Props) {
  const inline = (text: string, key?: number) => <Inline key={key} text={text} links={links} open={open} missingLabel={missingLabel}/>
  const lines = (list: string[]) => list.map((line, i) => <Fragment key={i}>{i > 0 && <br/>}{inline(line)}</Fragment>)
  return <div className="memory-markdown">
    {parseBlocks(source).map((block, i) => {
      switch (block.kind) {
        case 'heading': {
          const Tag = ('h' + Math.min(6, block.level + 1)) as 'h2'
          return <Tag key={i}>{inline(block.text)}</Tag>
        }
        case 'code': return <pre key={i}><code>{block.text}</code></pre>
        case 'quote': return <blockquote key={i}>{lines(block.lines)}</blockquote>
        case 'rule': return <hr key={i}/>
        case 'list': {
          const items = block.items.map((item, j) => <li key={j} className={item.done !== undefined ? 'task' : undefined}>
            {item.done !== undefined && <input type="checkbox" checked={item.done} readOnly tabIndex={-1}/>}{inline(item.text)}</li>)
          return block.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
        }
        case 'table': return <div key={i} className="memory-table"><table>
          <thead><tr>{block.head.map((cell, j) => <th key={j}>{inline(cell)}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, j) => <td key={j}>{inline(cell)}</td>)}</tr>)}</tbody>
        </table></div>
        default: return <p key={i}>{lines(block.lines)}</p>
      }
    })}
  </div>
}
