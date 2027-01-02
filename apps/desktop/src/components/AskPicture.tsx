import { useEffect, useState } from 'react'
import type { PictureConsent } from '../../../../packages/core/src/models/chatTools'
import type { PictureConsentAnswer } from '../../../../packages/core/src/capture/annotationCropDelivery'
import type { ToolCall } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** What the owner can say right here, with what each one does. All five choices stand in Settings. */
const ANSWERS: readonly [PictureConsentAnswer, MessageKey, MessageKey][] = [
  ['text_only', 'Only the text', 'Only the text on the screen (OCR): the model gets the text, with passwords and other hidden values taken out, and never the picture.'],
  ['always', 'Always', 'Always: the picture goes to a model outside this computer from now on, without asking again. A picture can show what Solum hides in the text, such as a password or a name.'],
  ['this_time', 'This time only', 'This time only: the picture goes with this message alone, and the next message asks again.'],
]

/**
 * A picture of a marked part of a screen would go to a model that is not on this computer. The first time,
 * Solum asks with the picture, the model and the company or computer that gets it; the answer is remembered except
 * "this time only". Nothing is sent before the answer. When the picture of the whole screen goes out beside the marked
 * part (issue 954), the card shows both pictures and says that both go, so the person sees everything the model gets.
 */
export function AskPicture({ callId, picture, model, busy, decide }: { callId: string; picture: PictureConsent; model: string; busy: boolean; decide: (decision: { pictureChoice: PictureConsentAnswer }) => void }) {
  const api = useApi(), { t } = useI18n()
  const [image, setImage] = useState<string>(), [whole, setWhole] = useState<string>(), [problem, setProblem] = useState('')
  /** Both pictures go out when the whole screen is part of this question (issue 954). */
  const both = !!picture.wholeAttachmentId
  useEffect(() => {
    const stop = new AbortController()
    setImage(undefined); setWhole(undefined); setProblem('')
    // The pictures of this open question only: the Timeline and Quick Ask windows may read no other attachment.
    api.pictureQuestion(callId, stop.signal).then(({ dataUrl, wholeDataUrl }) => {
      if (stop.signal.aborted) return
      setImage(dataUrl)
      if (!picture.wholeAttachmentId) return
      // Fail-closed: a whole screen that was promised but not given is never passed over silently.
      if (wholeDataUrl) setWhole(wholeDataUrl)
      else setProblem(t('The picture of the whole screen cannot be used.'))
    }, failure => { if (!stop.signal.aborted) setProblem(errorMessage(failure)) })
    return () => stop.abort()
  }, [api, callId])
  const who = picture.to.kind === 'company' && picture.to.name
    ? t('It goes to {name}, a company outside this computer.', { name: picture.to.name })
    : picture.to.kind === 'computer' && picture.to.name
      ? t('It goes to the computer {name}, which is not this computer.', { name: picture.to.name })
      : t('Solum cannot say where this model runs. It may be outside this computer.')
  const shots = [[whole, 'The whole screen'], [image, 'The part that you marked']] as const
  return <div role="group" aria-label={t('Send the picture of the screen?')} className="ask-picture">
    <div className="ask-picture-what">
      <p><strong>{t('Send the picture of the screen?')}</strong></p>
      <p className="muted">{t(both ? '{model} would get the whole screen and the part that you marked.' : '{model} would get the picture of the part that you marked.', { model })} {who}</p>
    </div>
    {(whole || image) && <div className="ask-picture-shots">{shots.map(([src, of]) => src && <img key={of} src={src} alt={t(of)} title={t(of)}/>)}</div>}
    {problem ? <p role="alert" className="muted">{problem}</p> : !image && <p role="status" className="muted">{t('Loading the picture…')}</p>}
    <div className="actions">{ANSWERS.map(([value, label, explain]) =>
      <button key={value} type="button" className={value === 'this_time' ? 'btn primary' : 'btn'} title={t(explain)} disabled={busy} onClick={() => decide({ pictureChoice: value })}>{t(label)}</button>)}</div>
    <p className="ask-picture-kept">{t('The answer is remembered in Settings → Privacy & Security, except “This time only”.')}</p>
  </div>
}
