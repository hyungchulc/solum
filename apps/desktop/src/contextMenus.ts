/** What the right-click menus of the app offer (#950), apart from how they are drawn. */
import type { MessageKey } from './i18n'
import type { ContextMenuItem } from './contextMenu'
import { insertRecordLink } from './markdown/editing'
import { buildQuickCaptureRecord, type QuickCaptureRecord } from '../../../packages/core/src/capture/quickCapture'

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

/** Copies text for the user. A clipboard that is refused does nothing here; the thing that was copied is still on the screen. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard?.writeText(text); return true } catch { return false }
}

/** A link to a record that opens it in Solum, the same Markdown link that writing a record link puts into a note. */
export const recordLink = (record: { id: string; title: string }): string => insertRecordLink(0, 0, record).text

/** The lines of a message as a quote, for a reply. */
export const quoted = (text: string): string => text.split(/\r?\n/).map(line => ('> ' + line).trimEnd()).join('\n')

/** A task from a message: its first line is the title, the rest is the body, as in Quick capture. */
export const taskFromText = (text: string): QuickCaptureRecord | null => buildQuickCaptureRecord({ type: 'task', text })

/**
 * A memory page is named by its first level-one heading, or by its file when it has none. This is the same page with that heading
 * changed; a page without one gets it at the top. Code blocks are left as they are, so a `# comment` in one is not the title.
 */
export function withMemoryTitle(content: string, title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  const crlf = content.includes('\r\n')
  const lines = (crlf ? content.replaceAll('\r\n', '\n') : content).split('\n')
  let inCode = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (/^\s*(?:```|~~~)/.test(line)) { inCode = !inCode; continue }
    if (!inCode && /^#[ \t]+./.test(line)) {
      lines[index] = '# ' + clean
      return (crlf ? lines.join('\n').replaceAll('\n', '\r\n') : lines.join('\n'))
    }
  }
  const body = (crlf ? content.replaceAll('\r\n', '\n') : content).trimStart()
  const next = body ? '# ' + clean + '\n\n' + body : '# ' + clean + '\n'
  return crlf ? next.replaceAll('\n', '\r\n') : next
}

/** The menu of a message in Home: Copy, Reply, and making a task of it. `reply` and `makeTask` are left out where there is nowhere to do them. */
export function messageMenuItems({ t, text, onCopy, onReply, onMakeTask }: {
  t: Translate; text: string
  onCopy?: () => void
  /** Puts the message in the field to answer it. */
  onReply?: (text: string) => void
  onMakeTask?: (text: string) => void
}): ContextMenuItem[] {
  const items: ContextMenuItem[] = [{ id: 'copy', label: t('Copy'), disabled: !text.trim(), run: () => { if (onCopy) onCopy(); else void copyText(text) } }]
  if (onReply) items.push({ id: 'reply', label: t('Reply'), disabled: !text.trim(), run: () => onReply(text) })
  if (onMakeTask) items.push({ id: 'task', label: t('Make a task of it'), disabled: !text.trim(), run: () => onMakeTask(text) })
  return items
}
