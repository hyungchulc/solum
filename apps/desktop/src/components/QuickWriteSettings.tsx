import { onWindowFocus } from '../windowFocus'
import { useEffect, useState } from 'react'
import { shortcutsClash } from '../../../../packages/core/src/shortcuts/shortcuts'
import type { SolumSettings } from '../api'
import type { QuickWriteEntry } from '../../../../packages/core/src/capture/quickWrite'
import { readDevicePermissions, type PermissionState } from '../devicePermissions'
import { useI18n, type MessageKey } from '../i18n'
import { isNativeQuickWrite, nativeQuickWrite, QUICK_WRITE_SHORTCUTS, quickWriteAccessibility, type QuickWriteShortcut, type QuickWriteStatus } from '../nativeQuickWrite'
import { quickWritePermission, type QuickWriteAccess } from '../quickWritePermission'
import { requestSpeechPermission } from '../speechPermission'
import { useApi } from '../workspace'
import { ShortcutRecorder } from './ShortcutRecorder'
import { Group, Row } from './settingsParts'
import { errorMessage, stamp, StatusPill } from './ui'

const KEYS = {
  dictate: ['Dictate', 'Hold it, speak and let go. The words go to the cursor as you said them. A short press listens until the next one.'],
  write: ['Write for me', 'Hold it and say what you want, such as “reply that Thursday works”. A short press rewrites or answers what you have selected, or drafts a reply to the open conversation.'],
  type: ['Type instead', 'Opens a small field for what you want, for places where you cannot speak.'],
} as const satisfies Record<QuickWriteShortcut, readonly [MessageKey, MessageKey]>
const STATES = { granted: 'Allowed', denied: 'Not allowed', prompt: 'Not asked yet', unknown: 'Unknown', 'not-here': 'Not on this computer' } as const satisfies Record<PermissionState, MessageKey>

interface Props {
  settings: SolumSettings; busy: boolean; status: QuickWriteStatus
  /** The keys of Quick Ask are kept on this device and not in the settings. */
  quickAskShortcut?: string
  change: <F extends keyof SolumSettings['general']>(key: F, value: SolumSettings['general'][F]) => Promise<boolean>
  /** To the list of apps, which captures of the screen go by too. */
  openApps: () => void
}

/** The part of Settings for Quick write. Everywhere but in the Mac app it only says that it is not there. */
export function QuickWriteSettings(props: Props) {
  const { t } = useI18n()
  if (!isNativeQuickWrite()) return <Group title={t('Quick write')}><p className="px-4 py-3 muted">{t('Quick write puts what you say, or what a model writes for you, at the cursor of any app. It works in the Mac app for now.')}</p></Group>
  return <Here {...props}/>
}

function Here({ settings: { general }, busy, status, quickAskShortcut, change, openApps }: Props) {
  const { t } = useI18n()
  const [conflict, setConflict] = useState<QuickWriteShortcut>()
  const toggle = (key: 'quickWrite' | 'quickWriteCleanUp' | 'quickWriteContext' | 'quickWriteHistory', label: MessageKey, hint: MessageKey) => <Row label={t(label)} id={`settings-general-${key}`} hint={t(hint)}>
    <button id={`settings-general-${key}`} type="button" role="switch" className="mac-switch" aria-label={t(label)} aria-checked={general[key]} disabled={busy} onClick={() => void change(key, !general[key])}><span/></button>
  </Row>
  return <Group title={t('Quick write')} hint={t('What a model writes always waits for your look, unless you choose otherwise below. Solum never writes into a password field, into its own windows or into an app on your list, and it uses the pasteboard for a moment and then puts back what was on it.')}>
    {toggle('quickWrite', 'Quick write', 'Puts what you say, or what a model writes for you, at the cursor of any app. Off by default. Its shortcuts can override those of other apps.')}
    {general.quickWrite && <>
      {(Object.keys(KEYS) as QuickWriteShortcut[]).map(action => {
        const [name, hint] = KEYS[action], setting = QUICK_WRITE_SHORTCUTS[action], id = `settings-general-${setting}`
        return <Row key={action} label={t(name)} id={id} hint={t(hint)}>
          <ShortcutRecorder id={id} label={t(name)} value={general[setting]} disabled={busy} onSave={async shortcut => {
            const taken = !!quickAskShortcut && shortcutsClash(shortcut, quickAskShortcut)
            setConflict(taken ? action : undefined)
            return !taken && change(setting, shortcut)
          }}/>
          {conflict === action && <span role="alert" className="muted">{t('This is the shortcut of Quick Ask. Choose another one.')}</span>}
          {status[action] === 'fallback' && <span role="alert" className="muted">{t('macOS or another app has this shortcut. Choose another one.')}</span>}
          {status[action] === 'release_failed' && <span role="alert" className="muted">{t('The previous shortcut could not be released. Quit Solum to release it.')}</span>}
        </Row>
      })}
      <Permissions/>
      {toggle('quickWriteContext', 'Use the open window and my memory', 'For “Write for me” and “Type instead”. The model that you use then also gets the text of the window in front and notes from your memory that fit. You see what it got next to the result.')}
      {toggle('quickWriteCleanUp', 'Clean up dictation', 'A model sets punctuation and leaves out filler words. It gets what you said. When it cannot, you get the words as you said them.')}
      <Row label={t('Look at the text first')} id="settings-general-quickWritePreview" hint={t('For what a model wrote. A short text is one line of up to 280 characters.')}>
        <select id="settings-general-quickWritePreview" aria-label={t('Look at the text first')} value={general.quickWritePreview} disabled={busy} onChange={event => void change('quickWritePreview', event.target.value as 'always' | 'long')}>
          <option value="always">{t('Always')}</option><option value="long">{t('Only when it is long')}</option>
        </select>
      </Row>
      <Row label={t('Apps that Solum stays out of')} hint={t('Quick write neither reads nor writes in the apps that are left out of captures.')}><button type="button" className="btn" disabled={busy} onClick={openApps}>{t('Open the list')}</button></Row>
      {toggle('quickWriteHistory', 'Keep the last 50 texts', 'What you asked for and what was inserted or copied, on this computer only. Not what was selected or in the window, and nothing while Solum is incognito.')}
    </>}
    <History on={general.quickWrite && general.quickWriteHistory}/>
  </Group>
}

/** What the Mac lets it do. Asked again when the user comes back from System Settings. */
function Permissions() {
  const { t } = useI18n()
  const [access, setAccess] = useState<QuickWriteAccess>(), [microphone, setMicrophone] = useState<PermissionState>('unknown'), [problem, setProblem] = useState(''), [speechPane, setSpeechPane] = useState(false)
  const permission = quickWritePermission(access)
  const [accessProblem, setAccessProblem] = useState(false)
  useEffect(() => {
    let live = true, check = 0
    const look = () => {
      const current = ++check
      void quickWriteAccessibility().then(answer => { if (live && current === check) setAccess(answer) })
      void readDevicePermissions().then(all => { if (live) setMicrophone(all.find(({ id }) => id === 'microphone')?.state ?? 'unknown') })
    }
    look();
    const stopFocus = onWindowFocus(look)
    return () => { live = false; stopFocus() }
  }, [])
  const openAccess = async () => {
    setAccessProblem(false)
    if (!await nativeQuickWrite.settings('accessibility').catch(() => false)) setAccessProblem(true)
  }
  const open = (pane: 'microphone' | 'speech') => { setProblem(''); setSpeechPane(false); nativeQuickWrite.settings(pane).catch(failure => setProblem(errorMessage(failure))) }
  const pill = (state: PermissionState) => <StatusPill tone={state === 'granted' ? 'success' : state === 'denied' ? 'warning' : 'neutral'}>{t(STATES[state])}</StatusPill>
  return <>
    <Row label={t(permission.name)} hint={[t('To see what is selected and to insert text. Without it, a text is copied for you to paste.'), permission.steps && t(permission.steps)].filter(Boolean).join(' ')}>
      <StatusPill tone={permission.granted ? 'success' : access?.scope === 'none' ? 'warning' : 'neutral'}>{t(permission.status)}</StatusPill>
      <button type="button" className="btn" onClick={() => void openAccess()}>{t('Open System Settings')}</button>
      {accessProblem && <span role="alert" className="muted">{t('Apple permission or access check could not be completed. Check again in System Settings.')}</span>}
    </Row>
    <Row label={t('Microphone')} hint={t('Only while you hold or have pressed a shortcut. “Type instead” needs none. Language and speech recognition are the ones of voice input.')}>{pill(microphone)}<button type="button" className="btn" onClick={() => open('microphone')}>{t('Open System Settings')}</button>
      <button type="button" className="btn" onClick={() => { setProblem(''); setSpeechPane(false); requestSpeechPermission().then(answer => { if (answer === 'denied' || answer === 'restricted') { setProblem(t('Speech recognition is switched off for Solum. Switch it on in System Settings, and try again.')); setSpeechPane(true) } }, failure => setProblem(errorMessage(failure))) }}>{t('Allow speech recognition')}</button>
      {problem && <span role="alert" className="muted">{problem}</span>}
      {problem && speechPane && <button type="button" className="btn" onClick={() => open('speech')}>{t('Open System Settings')}</button>}</Row>
  </>
}

function History({ on }: { on: boolean }) {
  const { t, locale } = useI18n(), api = useApi()
  const [entries, setEntries] = useState<QuickWriteEntry[]>([]), [problem, setProblem] = useState('')
  useEffect(() => { let live = true; api.quickWrites().then(found => { if (live) setEntries(found.entries) }, failure => { if (live) setProblem(errorMessage(failure)) }); return () => { live = false } }, [api, on])
  if (!entries.length && !problem) return null
  return <div className="p-3 space-y-2">
    {problem && <p role="alert">{problem}</p>}
    {entries.length > 0 && <details><summary>{t('The last texts ({count})', { count: entries.length })}</summary>
      <ul className="space-y-2" aria-label={t('The last texts ({count})', { count: entries.length })}>{entries.map(({ id, at, app, kind, request, result }) => <li key={id} className="border-b py-2">
        <p className="muted">{stamp(at, locale)} · {app} · {t(kind === 'dictate' ? 'Dictated' : 'Written by a model')}</p>
        {request && <p className="muted break-words">{request}</p>}
        <p className="whitespace-pre-wrap break-words">{result}</p>
      </li>)}</ul>
    </details>}
    {entries.length > 0 && <button type="button" className="btn danger" onClick={() => void api.forgetQuickWrites().then(() => setEntries([]), failure => setProblem(errorMessage(failure)))}>{t('Delete the list')}</button>}
  </div>
}
