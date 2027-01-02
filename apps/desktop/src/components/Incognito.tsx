import { useEffect, useRef, useState } from 'react'
import { VenetianMask } from 'lucide-react'
import type { Discarded, IncognitoState } from '../api'
import { formatNumber, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { useApi } from '../workspace'
import { useComputer } from '../computer'
import { Group, Row } from './settingsParts'
import { Disclosure, errorMessage, stamp } from './ui'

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
  const groups: readonly (readonly [MessageKey, ...MessageKey[]])[] = [
    ['Not kept', 'Chats, their files, searches, and what models are asked. They are gone when you leave.'],
    ['Waits until you leave', capture ? 'The recording of the screen and of meetings, jobs, Tasks, messengers, calendars, the inbox for agents, changes by agents, imports, and your tools.'
      : 'The recording of meetings, jobs, Tasks, messengers, calendars, the inbox for agents, changes by agents, imports, and your tools.', 'You can still read a calendar by hand. Plugins run, but they save nothing.'],
    ['Kept', 'What you save yourself, such as records, notes, memory pages, settings and backups.',
      'Of each request to a model when it was, how long it took, the model and where that runs, how much it used and how it ended, never its words. Your usage and the list of what left this computer need that.',
      'When an agent reads something, the time and the name of its tool, never what it asked.'],
  ]
  const toggle = (id: string, label: string, on: boolean, turn: () => void) => <button id={id} type="button" role="switch" className="mac-switch" aria-label={label} aria-checked={on} disabled={busy} onClick={turn}><span/></button>
  return <Group title={t('Incognito')} hint={t('Nothing of what you ask is kept, and everything that runs by itself waits until you leave.')}>
    <Row label={t('Incognito for all of Solum')} id="incognito-session" hint={t('It stays on, also after a restart, until you leave it. Leaving shows how much is discarded.')}>
      {toggle('incognito-session', t('Incognito for all of Solum'), !!session, () => session ? leave() : void change(() => enter(reads)))}</Row>
    <Row label={t('Answers may use my memory and records')} id="incognito-reads" hint={t('Off, a chat gets only what you write and attach in it, and your rules. This holds for the whole time that Solum is incognito.')}>
      {toggle('incognito-reads', t('Answers may use my memory and records'), reading, () => session ? void change(() => enter(!reading)) : setReads(!reads))}</Row>
    {error && <p role="alert">{error}</p>}
    <div className="settings-disclosures"><Disclosure title={t('What is kept and what waits')}>
      <div className="space-y-3">
        {groups.map(([name, ...lines]) => <div key={name} className="space-y-1"><h4>{t(name)}</h4>{lines.map(line => <p key={line} className="muted">{t(line)}</p>)}</div>)}
        <p className="muted">{t('Of the AI programs, only Claude Code and Codex answer in incognito. The others can keep a history of their own that Solum cannot switch off.')}</p>
        <p className="muted">{t('Incognito hides nothing from the provider of a model. What it keeps is its own matter.')}</p>
      </div>
    </Disclosure></div>
  </Group>
}
