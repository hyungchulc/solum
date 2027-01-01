import { useEffect, useSyncExternalStore } from 'react'
import { Pause, Play, Square } from 'lucide-react'
import { clockOf } from '../../../../packages/core/src/meetings/transcript'
import { useI18n } from '../i18n'
import { useComputer } from '../computer'
import { MICROPHONE_SETTINGS } from '../microphonePermission'
import { MICROPHONE_DENIED, problemOn, recorder, RecorderProblem } from '../recorder'
import { errorMessage } from './ui'

export const useRecorder = () => useSyncExternalStore(recorder.watch, recorder.get)

/** What this window records, on every page, with what is needed to end it. */
export function RecordingBar() {
  const { t } = useI18n()
  const { step, ms, keptMs, quiet, waiting, gapMs, freeBytes, record, own, others, moved } = useRecorder()
  const busy = step !== 'off'
  useEffect(() => {
    if (!busy) return
    // The last seconds would be lost, and nobody would record any more.
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [busy])
  if (!busy) return null
  const words = step === 'starting' ? t('Starting the recording…') : step === 'ending' ? t('Keeping the recording…') : step === 'paused' ? t('Paused. The microphone stays open, and nothing is kept.') : t(own ? 'Recording, begun by itself' : 'Recording')
  const heard = step !== 'recording' || !others ? '' : ' · ' + (others.state !== 'on' ? t('only the microphone') : others.heard ? t('with the sound of {app}', { app: others.app }) : t('nothing heard from {app} yet', { app: others.app }))
  return <div className="recording-bar" role="group" aria-label={t('Recording of {title}', { title: record?.title ?? '' })} data-step={step} data-tauri-drag-region="false">
    <span className="recording-dot" aria-hidden="true"/><span role="status">{words}{heard}{moved === undefined ? '' : ' · ' + (moved ? t('the microphone is now {name}', { name: moved }) : t('another microphone is used now'))}{waiting ? ' · ' + t('waiting for solumd, which does not have the last {time}', { time: clockOf(ms - keptMs) }) : quiet ? ' · ' + t('no sound') : ''}{gapMs ? ' · ' + t('{time} of this recording is missing.', { time: clockOf(gapMs) }) : ''}{freeBytes !== undefined ? ' · ' + t('The disk is almost full. The recording goes on, and is ended and kept before nothing is left.') : ''}</span>
    {step === 'starting' && <button type="button" className="icon" aria-label={t('Cancel')} title={t('Cancel')} onClick={recorder.stop}><Square/></button>}
    {step === 'ending' && waiting && <button type="button" className="btn" onClick={recorder.leaveRest}>{t('End without the rest')}</button>}
    {(step === 'recording' || step === 'paused') && <>
      <span className="recording-time">{clockOf(ms)}</span>
      {step === 'recording' ? <button type="button" className="icon" aria-label={t('Pause the recording')} title={t('Pause the recording')} onClick={recorder.pause}><Pause/></button>
        : <button type="button" className="icon" aria-label={t('Go on recording')} title={t('Go on recording')} onClick={recorder.resume}><Play/></button>}
      <button type="button" className="icon" aria-label={t('End the recording')} title={t('End the recording')} onClick={recorder.stop}><Square/></button>
    </>}
  </div>
}

/** Why there is no recording, or none any more. It stays until it is closed, because nobody may have looked when it happened. */
export function RecordingProblem() {
  const { t } = useI18n(), { system } = useComputer()
  const { step, problem, lostMs, gapMs } = useRecorder()
  const refused = system === 'mac' && problem instanceof RecorderProblem && problemOn(system, problem.key) === MICROPHONE_DENIED
  const words = [problem && (problem instanceof RecorderProblem ? t(problemOn(system, problem.key)) : errorMessage(problem)), problem && lostMs && t('The last {time} may be missing.', { time: clockOf(lostMs) }),
    step === 'off' && gapMs && t('The microphone gave nothing for {time}, such as while the computer slept. That time is not in the recording.', { time: clockOf(gapMs) })].filter(Boolean)
  if (!words.length) return null
  return <div className="refresh-error" role="alert"><span>{words.join(' ')}</span>
    {refused && <a className="btn" href={MICROPHONE_SETTINGS}>{t('Open System Settings')}</a>}
    <button className="btn" onClick={recorder.seen}>{t('Close')}</button></div>
}
