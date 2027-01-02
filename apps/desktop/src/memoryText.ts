import { FRONT_MATTER } from '../../../packages/core/src/markdown'

/** A page as it is read and written here: its name apart from its text. */
export interface PageText { title: string; text: string }

/** The heading at the top of a page, with the blank lines around it. */
const HEADING = /^(\n*)(#[ \t]+([^\n]*\S)[ \t]*)(\n+|$)/
const COMMENTS = /^(?:\s*<!--[^]*?-->[ \t]*(?:\n|$))*/

/** What stands above the heading for other programs. It stays with the text, so that it can be changed and is not lost. */
function topOf(source: string): string {
  const front = FRONT_MATTER.exec(source)?.[0] ?? ''
  return front + COMMENTS.exec(source.slice(front.length))![0]
}

/** Without a heading at its top, the page has no name of its own. Lines end with \n here. */
export function takeApart(source: string): PageText {
  const top = topOf(source), found = HEADING.exec(source.slice(top.length))
  return found ? { title: found[3]!, text: top + source.slice(top.length + found[0].length) } : { title: '', text: source }
}

/** The page with this name and this text. What is the same as in `before` stays as it is written there. */
export function putTogether({ title, text }: PageText, before = ''): string {
  const name = title.replace(/\s+/g, ' ').trim()
  if (!name) return text
  const top = topOf(text), body = text.slice(top.length)
  const [, above = top && '\n', line = '', was, below = ''] = HEADING.exec(before.slice(topOf(before).length)) ?? []
  return top + above + (title === was ? line : '# ' + name) + (below || (body ? '\n\n' : '\n')) + body
}

/** What somebody reads of a text. */
export const readable = (text: string) => text.slice(topOf(text).length)
