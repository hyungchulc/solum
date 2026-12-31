import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import type { Bootstrap, Conversation, ConversationTurn, QueuedMessage } from '../api'
import { useI18n } from '../i18n'
import { errorText } from '../i18n/said'
import { inEnglish } from '../../../../packages/core/src/texts'
import { useApi } from '../workspace'
import { ChatAnswer } from './ChatAnswer'
import { ChatImport, chatOrigins, dayOf } from './ChatImport'
import { ConversationList } from './ConversationList'
import { Row } from './settingsParts'
import { dialogPart } from './Part'
import { errorMessage, Modal, stamp } from './ui'

/** An imported chat can have thousands. */
const AT_ONCE = 50

/** The doors to the chats that Home does not show. */
export function OlderChats({ data }: { data: Bootstrap }) {
  const { t } = useI18n()
  const [shown, setShown] = useState<'chats' | 'import'>()
  const close = () => setShown(undefined), incognito = !!data.incognito?.session
  return <>
    <Row label={t('Older chats')} hint={t('Home is one conversation. Chats from before that, and those that you import from ChatGPT or Claude, are here to read, search, rename and delete.')}>
      <button type="button" className="btn" disabled={incognito} title={incognito ? t('Not while Solum is incognito.') : undefined} onClick={() => setShown('import')}>{t('Import chats')}</button>
      <button type="button" className="btn" onClick={() => setShown('chats')}>{t('Show older chats')}</button>
    </Row>
    {/* Escape closes the window on top and not Settings below it. The dialog sees that by itself. */}
    {shown && <div onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}>
      {shown === 'import' ? <ChatImport workspace={data.workspaceDir} done={() => {}} close={close}/> : <OlderChatsWindow data={data} incognito={incognito} close={close}/>}</div>}
  </>
}

export const OlderChatsWindow = dialogPart(function OlderChatsWindow({ data, incognito, close }: { data: Bootstrap; incognito: boolean; close: () => void }) {
  const { t } = useI18n()
  const [reading, setReading] = useState<string>()
  const from = useRef<HTMLElement>(null)
  useEffect(() => { if (!reading) from.current?.focus() }, [reading])
  return <Modal title={t('Older chats')} close={close}>
    {/* The list stays, with what was searched for. */}
    <div hidden={!!reading}><ConversationList workspace={data.workspaceDir} forest={data.forestTakes === 'asked'} incognito={incognito}
      open={(id, button) => { from.current = button; setReading(id) }}/></div>
    {reading && <ReadChat key={reading} id={reading} data={data} back={() => setReading(undefined)}/>}
  </Modal>
})

/** One chat by itself, at one of its turns. It can also be the one on Home. */
export const ReadChatWindow = dialogPart(function ReadChatWindow({ id, turn, data, close }: { id: string; turn: number; data: Bootstrap; close: () => void }) {
  const { t } = useI18n()
  return <Modal title={t('Chat')} close={close}><ReadChat id={id} turn={turn} data={data}/></Modal>
})

/** Only to read. Home is the one place to write in. */
function ReadChat({ id, turn, data, back }: { id: string; /** Where to begin, instead of at the start. */ turn?: number; data: Bootstrap; back?: () => void }) {
  const { t, locale } = useI18n(), api = useApi()
  const [chat, setChat] = useState<{ conversation: Conversation; turns: ConversationTurn[]; queue?: QueuedMessage[] }>()
  const [failed, setFailed] = useState(''), [count, setCount] = useState(AT_ONCE)
  useEffect(() => {
    let live = true
    api.conversation(id).then(found => { if (live) setChat(found) }, failure => { if (live) setFailed(errorMessage(failure)) })
    return () => { live = false }
  }, [api, id])
  const at = chat?.turns.findIndex(one => one.id === turn) ?? -1, first = useRef<HTMLDivElement>(null)
  useEffect(() => { first.current?.scrollIntoView?.({ block: 'start' }) }, [at])
  const nameOf = (model: string) => data.models.find(({ id }) => id === model)?.name ?? model
  const { conversation, turns = [], queue = [] } = chat ?? {}, shown = Math.max(count, at + 1)
  return <section aria-label={conversation?.title ?? t('Older chats')}>
    {back && <button type="button" className="btn" autoFocus onClick={back}><ArrowLeft/>{t('Back')}</button>}
    {failed && <p role="alert">{failed}</p>}
    {conversation && <div className="chat-thread-inner">
      <h3 className="break-words">{conversation.title}</h3>
      <p className="muted">{conversation.importedFrom ? `${chatOrigins[conversation.importedFrom]} · ${dayOf(conversation.updatedAt, locale)}` : stamp(conversation.updatedAt, locale)}{back && ' · ' + t('This chat can only be read. To go on with something from it, copy it to Home.')}</p>
      {turns.slice(0, shown).map((turn, index) => <div key={turn.id ?? index} ref={index === at ? first : undefined} className="space-y-4">
        {(turn.message || !!turn.files.length) && <div className="message-user">{turn.message}{turn.files.map((file, at) => <div key={at} className="muted mt-1">{file.name}</div>)}</div>}
        {(!turn.imported || turn.reply || !!turn.context.length) && <ChatAnswer answer={turn} modelName={nameOf} models={data.models} records={data.records}/>}
      </div>)}
      {turns.length > shown && <button type="button" className="btn" onClick={() => setCount(shown + AT_ONCE)}>{t('Show more')}</button>}
      {turns.length <= shown && queue.map(({ id, message, files, state, reason }) => <div key={'queued-' + id}>
        <div className="message-user">{message}{files.map(file => <div key={file.id} className="muted mt-1">{file.name}</div>)}</div>{state === 'held' && <p className="muted">{t('Not sent: {reason}', { reason: typeof reason === 'object' ? errorText(inEnglish(reason), reason, locale) : reason ?? '' })}</p>}</div>)}
    </div>}
  </section>
}
