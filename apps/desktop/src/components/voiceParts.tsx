import { appleConnectionClient } from '../appleConnections'
import { DevicePermissionLink } from './DevicePermissions'
import { useEffect, useState } from 'react'
import type { ConversationTurn } from '../../../../packages/core/src/db/conversations'
import { SPOKEN } from '../../../../packages/core/src/captions/captions'
import type { Api, Bootstrap } from '../api'
import { packagedDaemonUnavailable, watchManagedDaemon } from '../daemonConnection'
import { useI18n } from '../i18n'
import { WHY_NOT, type Mac } from '../macSpeech'
import { MICROPHONE_SETTINGS } from '../microphonePermission'
import { MICROPHONE_DENIED } from '../recorder'
import { requestSpeechPermission, SPEECH_SETTINGS } from '../speechPermission'
import type { TalkNote } from '../talk'
import type { Elsewhere, VoiceNote } from '../voice'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** What the two buttons for speaking share: one message, and a conversation. */

/** How often solumd is asked whether it is still there while Solum listens. */
const ALIVE_MS = 3000

export const spokenLanguage = ({ general, appearance }: Bootstrap['settings'], locale: keyof typeof SPOKEN) => general.voiceLanguage || appearance.captionSpoken || SPOKEN[locale]
export const macOf = (data: Bootstrap, api: Api): Mac | undefined => data.speaksHere ? { api, incognito: !!data.incognito?.session } : undefined
/** Private mode cannot take a name out of a sound. */
export const elsewhereOf = ({ settings: { privacy, general } }: Bootstrap, onDevice: boolean): Elsewhere => onDevice || privacy.privateMode ? 'never' : general.voiceElsewhere ? 'allowed' : 'ask'

/** How far the chat of Home is. */
export interface ChatNow {
  last?: ConversationTurn; count: number
  /** Something waits for the yes of the user. */
  asking: boolean
  /** A message is on its way, is being answered, or waits for the end of another answer. */
  running: boolean
}

/** Nobody listens for a solumd that cannot get it. */
export function useAlive(on: boolean, gone: () => void) {
  const api = useApi()
  useEffect(() => {
    if (!on) return
    let asking = false
    const timer = setInterval(() => {
      if (asking) return
      asking = true
      api.incognito().catch(gone).finally(() => { asking = false })
    }, ALIVE_MS)
    const unwatch = watchManagedDaemon(() => { if (packagedDaemonUnavailable()) gone() })
    return () => { clearInterval(timer); unwatch() }
  }, [on, gone, api])
}

/** The yes of macOS, or the way to it in its settings. Its question comes only after this press, and takes the window away for that. */
export function SpeechHelp({ note, tell }: { note?: TalkNote | VoiceNote; tell: (note: VoiceNote) => void }) {
  const { t } = useI18n(), [failure, setFailure] = useState('')
  useEffect(() => setFailure(''), [note])
  if (appleConnectionClient.here() && (note === WHY_NOT.permission || note === WHY_NOT.denied || note === WHY_NOT.restricted)) return <DevicePermissionLink/>
  const permit = async () => {
    setFailure('')
    try {
      const answer = await requestSpeechPermission()
      if (answer === 'prompt') setFailure(t('macOS has no answer yet. Try again.'))
      else tell(answer === 'granted' ? 'Solum may recognize speech on this Mac now. Hold the button and speak.' : WHY_NOT[answer])
    } catch (problem) { setFailure(errorMessage(problem)) }
  }
  return <>
    {note === WHY_NOT.permission && <> <button type="button" className="btn" onClick={() => void permit()}>{t('Allow speech recognition')}</button></>}
    {note === WHY_NOT.denied && <> <a className="btn" href={SPEECH_SETTINGS}>{t('Open System Settings')}</a></>}
    {note === MICROPHONE_DENIED && <> <a className="btn" href={MICROPHONE_SETTINGS}>{t('Open System Settings')}</a></>}
    {failure && <span role="alert" className="block">{failure}</span>}
  </>
}

/** What helps when nobody could listen: the yes of the user, or the one of macOS. */
export function VoiceHelp({ note, asks, refresh, forget, tell }: { note?: TalkNote | VoiceNote; asks?: boolean; refresh: () => Promise<void>; forget: () => void; tell: (note: VoiceNote) => void }) {
  const { t } = useI18n(), api = useApi()
  const [failure, setFailure] = useState('')
  useEffect(() => setFailure(''), [note])
  const allow = async () => {
    setFailure('')
    try { await api.updateSettings({ general: { voiceElsewhere: true } }); await refresh(); forget() } catch (problem) { setFailure(errorMessage(problem)) }
  }
  return <>
    {asks && <> <button type="button" className="btn" onClick={() => void allow()}>{t('Allow it for voice input')}</button></>}
    <SpeechHelp note={note} tell={tell}/>
    {failure && <p role="alert">{failure}</p>}
  </>
}
