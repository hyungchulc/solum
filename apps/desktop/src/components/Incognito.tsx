import { useEffect, useRef, useState } from 'react'
import { VenetianMask } from 'lucide-react'
import type { Discarded, IncognitoState } from '../api'
import { formatNumber, useI18n, type SupportedLocale } from '../i18n'
import { useApi } from '../workspace'
import { useComputer } from '../computer'
import { errorMessage, stamp } from './ui'

/** What is in there, in numbers. Nobody can tell from them what it was. */
export function useHeldWords() {
  const { t, locale } = useI18n(), number = (value: number) => formatNumber(locale as SupportedLocale, value)
  return ({ chats, turns, files, unanswered }: Discarded) => [
    t('Chats: {count}', { count: number(chats) }), t('Messages with their answers: {count}', { count: number(turns) }), t('Files: {count}', { count: number(files) }),
    ...(unanswered ? [t('Answers on their way: {count}', { count: number(unanswered) })] : []),
  ].join(' · ')
}

/**
 * On every page for as long as Solum is incognito, and once more after that with what was discarded. The question before leaving is
 * about exactly what solumd holds at that moment: when more has come in, solumd refuses and it is asked again.
 */
export function IncognitoBar({ state, asking, ask, note, seen, left }: {
  state: IncognitoState | undefined
  /** The user wants to leave. */ asking: boolean; ask: (on: boolean) => void
  /** What to say once, such as what had to end. */ note: string; seen: () => void
  left: (state: IncognitoState, discarded: Discarded) => void
}) {
  const api = useApi(), { t, locale } = useI18n(), words = useHeldWords()
  const [shown, setShown] = useState<IncognitoState>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)
  const session = state?.session
  const look = async () => { setShown((await api.incognito()).incognito) }
  useEffect(() => {
    setShown(undefined); setError('')
    if (asking) look().catch(failure => setError(errorMessage(failure)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking, session?.id])
  useEffect(() => { if (shown) cancel.current?.focus() }, [!!shown])
  const leave = async () => {
    if (!shown || busy) return
    setBusy(true); setError('')
    try {
      const { incognito, discarded } = await api.leaveIncognito(shown.mark)
      ask(false); left(incognito, discarded)
    } catch (failure) {
      setError(errorMessage(failure))
      await look().catch(() => {})
    } finally { setBusy(false) }
  }
  return <>
    {session && <div className="incognito-bar" role="region" aria-label={t('Incognito')}>
      <VenetianMask size={18} aria-hidden="true"/>
      {asking ? <>
        <div className="min-w-0 flex-1" role="group" aria-label={t('Leave incognito')}>
          <p><strong>{t('Leave incognito and discard what is in it?')}</strong> {shown && words(shown.holds)}</p>
          <p>{session.restarted && t('Solum has started again since this began, so the chats from before that are gone already.')} {t('What you have typed in the chat since then goes too. It cannot be brought back.')}</p>
          {error && <p role="alert">{error}</p>}
        </div>
        <button ref={cancel} className="btn" disabled={busy} onClick={() => ask(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={busy || !shown} onClick={() => void leave()}>{t('Discard and leave')}</button>
      </> : <>
        <p className="min-w-0 flex-1" role="status"><strong>{t('Incognito since {time}', { time: stamp(session.since, locale) })}</strong> {t('Chats are not saved, nothing is captured or recorded, and jobs, messengers and agents wait. What you save yourself is kept.')}</p>
        <button className="btn" onClick={() => ask(true)}>{t('Leave incognito')}</button>
      </>}
    </div>}
    {note && <div className="refresh-notice" role="status"><VenetianMask size={18} aria-hidden="true"/><span>{note}</span><button className="btn" onClick={seen}>{t('Close')}</button></div>}
  </>
}

/** In Settings. What it says has to be what solumd does: docs/incognito.md has the same list with its reasons. */
export function IncognitoSettings({ state, enter, leave }: { state: IncognitoState | undefined; enter: (reads: boolean) => Promise<unknown>; leave: () => void }) {
  const { t } = useI18n(), { capture } = useComputer(), session = state?.session
  const [reads, setReads] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const reading = session ? session.reads : reads
  const change = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await work() } catch (failure) { setError(errorMessage(failure)) } finally { setBusy(false) }
  }
  return <section className="settings-group"><h3>{t('Incognito')}</h3><div className="settings-group-body">
    <div className="settings-row"><div className="settings-label"><label htmlFor="incognito-session">{t('Incognito for all of Solum')}</label>
      <p>{t('It stays on, also after a restart, until you leave it. Leaving shows how much is discarded.')}</p></div>
      <div className="settings-control"><button id="incognito-session" type="button" role="switch" className="mac-switch" aria-label={t('Incognito for all of Solum')} aria-checked={!!session} disabled={busy}
        onClick={() => session ? leave() : void change(() => enter(reads))}><span/></button></div></div>
    <div className="settings-row"><div className="settings-label"><label htmlFor="incognito-reads">{t('Answers may use my memory and records')}</label>
      <p>{t('Off, a chat gets only what you write and attach in it, and your rules. This holds for the whole time that Solum is incognito.')}</p></div>
      <div className="settings-control"><button id="incognito-reads" type="button" role="switch" className="mac-switch" aria-label={t('Answers may use my memory and records')} aria-checked={reading} disabled={busy}
        onClick={() => session ? void change(() => enter(!reading)) : setReads(!reads)}><span/></button></div></div>
  </div>
    {error && <p role="alert">{error}</p>}
    <p className="settings-hint">{t('Not kept: chats, their files, searches, and what models are asked. They are only in the memory of solumd until you leave.')}</p>
    <p className="settings-hint">{t(capture ? 'Waiting until you leave: capture and OCR, the recording of meetings and their completion, scheduled jobs, messengers, the inbox for agents, changes by agents, Task proposals, imports, and tools of MCP servers.'
      : 'Waiting until you leave: the recording of meetings and their completion, scheduled jobs, messengers, the inbox for agents, changes by agents, Task proposals, imports, and tools of MCP servers.')}</p>
    <p className="settings-hint">{t('Calendars wait too, unless you read one by hand. Plugins run, but they save nothing until you leave.')}</p>
    <p className="settings-hint">{t('Kept: what you save yourself, such as records, notes, memory pages, settings and backups. And for each request to a model the time, how long it took, the model, where that runs, the tokens, the cost and how it ended, because the budget and the list of what left your computer need that.')}</p>
    <p className="settings-hint">{t('When an agent reads something, the log of permissions still has the time and the name of its tool, never what it asked.')}</p>
    <p className="settings-hint">{t('Of the AI programs, only Claude Code and Codex answer in incognito. The others can keep a history of their own that Solum cannot switch off.')}</p>
    <p className="settings-hint">{t('Incognito hides nothing from the provider of a model. What it keeps is its own matter.')}</p>
  </section>
}
