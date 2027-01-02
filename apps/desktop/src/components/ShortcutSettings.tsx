import type { ReactNode } from 'react'
import type { SolumSettings } from '../api'
import { DEFAULT_SOLUM_SETTINGS } from '../../../../packages/core/src/settings/settings'
import type { DeviceShortcut } from '../captionsOverlay'
import { useComputer } from '../computer'
import { useI18n, type MessageKey } from '../i18n'
import { isNativeQuickCapture } from '../nativeQuickCapture'
import { isNativeQuickWrite, type QuickWriteStatus } from '../nativeQuickWrite'
import { QuickWriteKeys } from './QuickWriteSettings'
import { ShortcutRecorder } from './ShortcutRecorder'
import { Group, Row } from './settingsParts'

type General = SolumSettings['general']
type ShortcutSetting = { [K in keyof General]: K extends `${string}Shortcut` ? K : never }[keyof General]
export type ChangeGeneral = <F extends keyof General>(key: F, value: General[F]) => Promise<boolean>

/** The yes of this device to a key that works in every app, and what the system said to it. */
type Anywhere = Pick<DeviceShortcut, 'enabled' | 'status' | 'failed' | 'toggle'> & { disabled?: boolean; conflict?: boolean }

export interface QuickAskKey {
  shortcut: string; enabled: boolean; status: DeviceShortcut['status']; error?: string
  changeShortcut: (shortcut: string) => Promise<unknown>; toggle: (on: boolean) => void; open: () => void
}

const problemOf = ({ enabled, status, failed, conflict }: Omit<Anywhere, 'toggle' | 'disabled'>): MessageKey | undefined =>
  conflict ? 'This shortcut conflicts with another Solum or system shortcut.'
    : failed ? 'The device shortcut preference could not be saved.'
      : status === 'release_failed' ? 'The previous shortcut could not be released. Quit Solum to release it.'
        : status === 'fallback' && enabled ? 'The global shortcut is unavailable. The shortcut still works in Solum.' : undefined

/** One key: what it does, whether it also works in other apps, and the keys. */
export function ShortcutRow({ id, name, hint, value, busy, onSave, onClear, anywhere, said, children }: {
  id: string; name: string; hint?: string; value: string; busy: boolean; onSave: (shortcut: string) => Promise<unknown>; anywhere?: Anywhere; children?: ReactNode
  /** For a key that can be switched off. */
  onClear?: () => unknown
  /** What the system said to a key that always works in every app. */
  said?: DeviceShortcut['status']
}) {
  const { t } = useI18n(), everywhere = id + '-anywhere', problem = anywhere ? problemOf(anywhere) : said && problemOf({ enabled: true, status: said, failed: false })
  return <div className="shortcut-row"><Row label={name} id={id} hint={hint}>
    {children}
    {anywhere && <span className="shortcut-anywhere"><label htmlFor={everywhere}>{t('In every app')}</label>
      <button id={everywhere} type="button" role="switch" className="mac-switch" aria-label={t('{name} in every app', { name })} aria-checked={anywhere.enabled} disabled={busy || anywhere.disabled || anywhere.status === 'checking'}
        onClick={() => anywhere.toggle(!anywhere.enabled)}><span/></button></span>}
    <ShortcutRecorder id={id} label={name} value={value} disabled={busy} onSave={onSave} onClear={onClear}/>
  </Row>{problem && <p role="alert" className="shortcut-problem">{t(problem)}</p>}</div>
}

/** The key for speaking, where voice input is and where all keys are. */
export function SpeakKey({ general, busy, change }: { general: General; busy: boolean; change: ChangeGeneral }) {
  const { t } = useI18n()
  return <ShortcutRow id="settings-general-voiceShortcut" name={t('Speak in the chat')} hint={t('Hold it, speak and let go. A short press listens until the next one. It works everywhere in Solum.')}
    value={general.voiceShortcut} busy={busy} onSave={shortcut => change('voiceShortcut', shortcut)}/>
}

/** Every key that the user can choose, in one list. The keys of Quick Ask and every yes to “In every app” belong to this device. */
export function ShortcutSettings({ general, busy, change, hears, quickAsk, timeline, freeze, note, overApps, quickWriteStatus, showAll }: {
  general: General; busy: boolean; change: ChangeGeneral
  /** Speech can be recognized on this computer. */
  hears: boolean
  quickAsk?: QuickAskKey; timeline?: Anywhere; freeze?: DeviceShortcut['status']; note?: Anywhere; overApps?: { captions: Anywhere; answer: Anywhere }
  quickWriteStatus: QuickWriteStatus
  /** Opens the list of every key in Help. */
  showAll: () => void
}) {
  const { t } = useI18n(), can = useComputer(), native = isNativeQuickCapture()
  const everywhere = native && can.globalKeys
  const row = (setting: ShortcutSetting, name: MessageKey, hint: MessageKey, anywhere?: Anywhere, more?: MessageKey) => <ShortcutRow key={setting} id={'settings-general-' + setting} name={t(name)} hint={t(hint) + (everywhere && more ? ' ' + t(more) : '')}
    value={general[setting]} busy={busy} onSave={shortcut => change(setting, shortcut)} anywhere={everywhere ? anywhere : undefined}/>
  const small = can.smallWindows ? overApps : undefined
  return <>
    <Group title={t('Ask and look back')} hint={native && !can.globalKeys ? t('This system has no key that works in every app. Choose “Write a note or a task” in the menu of the Solum icon in the tray instead.')
      : native ? t('A key works while Solum is in front. With “In every app” it also works in the other apps, before the same keys there.') : undefined}>
      {quickAsk && <ShortcutRow id="quick-ask-shortcut" name={t('Quick Ask')} hint={t('A small window to ask your assistant or open an app.')} value={quickAsk.shortcut} busy={busy || quickAsk.status === 'checking'} onSave={quickAsk.changeShortcut}
        anywhere={{ ...quickAsk, failed: quickAsk.error === 'storage', conflict: quickAsk.error === 'conflict' }}><button type="button" className="btn" onClick={quickAsk.open}>{t('Open')}</button></ShortcutRow>}
      {row('globalShortcut', 'Timeline', 'Goes back to what was on the screen.', timeline)}
      {native && can.system === 'mac' && freeze && <ShortcutRow id="settings-general-freezeShortcut" name={t('Draw and ask')} hint={t('Draw around something on the screen and ask about it. It works in every app.')}
        value={general.freezeShortcut} busy={busy} onSave={shortcut => change('freezeShortcut', shortcut)} onClear={() => change('freezeShortcut', '')} said={freeze}/>}
    </Group>
    <Group title={t('Write down and speak')}>
      {row('quickCaptureShortcut', 'Quick note', 'A small window for a note or a task.', note, general.quickCaptureShortcut !== DEFAULT_SOLUM_SETTINGS.general.quickCaptureShortcut ? undefined
        : can.system === 'mac' ? 'In every app, Command+Shift+C no longer works in Finder.' : 'In every app, Ctrl+Shift+C no longer copies in most terminals.')}
      {hears && <SpeakKey general={general} busy={busy} change={change}/>}
      {isNativeQuickWrite() && general.quickWrite && <QuickWriteKeys general={general} busy={busy} status={quickWriteStatus} quickAskShortcut={quickAsk?.enabled ? quickAsk.shortcut : undefined} change={change}/>}
    </Group>
    <Group title={t('Meetings')}>
      {row('meetingShortcut', 'Record a meeting', 'Starts and ends the recording.')}
      {row('captionsShortcut', 'Live captions', small ? 'Shows and hides them. In every app, they stay in a small window above the one that you use.' : 'Shows and hides them.', small?.captions)}
      {row('answerShortcut', 'Answer to what was said last', small ? 'Looks for an answer and shows it with the captions, so it needs them in every app too.' : 'Looks for an answer and shows it with the captions.', small && { ...small.answer, disabled: !small.captions.enabled })}
    </Group>
    <Group title={t('All keys')}><Row label={t('What else Solum listens to')} hint={t('The keys for the command palette, the sidebar and all that works in one place only.')}>
      <button type="button" className="btn" onClick={showAll}>{t('Show all')}</button></Row></Group>
  </>
}
