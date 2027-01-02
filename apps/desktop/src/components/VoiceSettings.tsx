import { appleConnectionClient } from '../appleConnections'
import { DevicePermissionLink } from './DevicePermissions'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { languageFor, type Language } from '../../../../packages/core/src/languages'
import { useI18n, type MessageKey } from '../i18n'
import { useComputer } from '../computer'
import { TAKEN } from '../macSpeech'
import { MICROPHONE_SETTINGS } from '../microphonePermission'
import { MICROPHONE_DENIED, openMicrophone, problemOn, RecorderProblem } from '../recorder'
import { pickVoice, speaker, SPEEDS } from '../speaker'
import { levelOf } from '../voiceEar'

/** Long enough to say something, and not so long that it is forgotten. */
const TEST_MS = 20_000
/** The same as for a recording: less than this is what a microphone gives that is turned off. */
const SOUND = 0.002

/** Shows that sound comes from the microphone. It looks at how loud it is, and lets go of it at once. */
export function MicrophoneTest() {
  const { t } = useI18n(), { system } = useComputer()
  const [level, setLevel] = useState<number>(), [heard, setHeard] = useState(false), [problem, setProblem] = useState<MessageKey>()
  const run = useRef<{ stop: () => void }>(undefined)
  const stop = () => { run.current?.stop(); run.current = undefined; setLevel(undefined) }
  useEffect(() => () => run.current?.stop(), [])
  const start = () => {
    const closing = new AbortController(), timer = setTimeout(stop, TEST_MS), mine = run.current = { stop: () => { clearTimeout(timer); closing.abort() } }
    setLevel(0); setHeard(false); setProblem(undefined)
    const over = (why?: MessageKey) => { if (run.current === mine) { stop(); setProblem(why) } }
    openMicrophone(samples => {
      if (run.current !== mine) return
      const loud = levelOf(samples)
      // A loud voice is about a third of what fits, so what is quieter gets most of the room.
      setLevel(Math.min(100, Math.round(Math.sqrt(loud / 0.3) * 100))); if (loud > SOUND) setHeard(true)
    }, why => over(TAKEN[why ?? 'gone']), closing.signal, 'voice').catch((error: unknown) => over(error instanceof RecorderProblem ? problemOn(system, error.key) : 'The microphone could not be opened.'))
  }
  const on = level !== undefined
  return <div className="px-4 pb-3">
    <div className="flex flex-wrap gap-2 items-center"><button type="button" className="btn" onClick={on ? stop : start}>{t(on ? 'End the test' : 'Test the microphone')}</button>
      {appleConnectionClient.here()&&<DevicePermissionLink/>}
      {on && <progress className="flex-1" max={100} value={level} aria-label={t('How loud the microphone is')}/>}</div>
    <p className="settings-hint" role="status">{on ? t(heard ? 'Sound arrives.' : 'No sound has arrived yet. Say something.') : problem ? t(problem) : ''}</p>
    {!on && system === 'mac' && problem === MICROPHONE_DENIED && <a className="btn" href={MICROPHONE_SETTINGS}>{t('Open System Settings')}</a>}
  </div>
}

/** What a voice says to be chosen by. */
const SAMPLE: Record<Language, string> = {
  en: 'This is how I sound.', ko: '제 목소리는 이렇습니다.', ja: '私の声はこのように聞こえます。', 'zh-Hans': '我的声音听起来是这样的。', 'zh-Hant': '我的聲音聽起來是這樣的。',
  es: 'Así suena mi voz.', 'pt-BR': 'É assim que eu falo.', fr: 'Voici à quoi ressemble ma voix.', de: 'So klingt meine Stimme.', sv: 'Så här låter min röst.',
}

/** Whether there is a voice for answers in the language that is spoken, and how it sounds. */
export function SpokenAnswerVoice({ language, voice, speed }: { language: string; voice: string; speed: keyof typeof SPEEDS }) {
  const { t, locale } = useI18n(), { voices, reading } = useSyncExternalStore(speaker.watch, speaker.get)
  const own = pickVoice(voices, language), chosen = voices.find(item => item.voiceURI === voice && item.localService === true), found = chosen ?? own, spoken = found && languageFor(found.lang.replace('_', '-'))
  useEffect(() => () => speaker.stop(), [])
  const sample = SAMPLE[spoken ?? (chosen ? 'en' : locale)]
  return <div className="px-4 pb-3">
    {found && <button type="button" className="btn" onClick={() => { if (reading) speaker.stop(); else void speaker.read({ sentences: [sample], language: found.lang, voice: found.voiceURI, speed: SPEEDS[speed] }) }}>{t(reading ? 'Stop' : 'Hear the voice')}</button>}
    <p className="settings-hint" role="status">{t(own ? 'Only voices on this computer are used, so no text is sent away for this.' : 'This computer has no voice of its own for this language, so answers in it are not read aloud. Add one in the settings of your computer.')}</p>
  </div>
}
