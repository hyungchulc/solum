import { useEffect, useState } from 'react'
import type { PictureConsent } from '../../../../packages/core/src/models/chatTools'
import type { PictureConsentAnswer } from '../../../../packages/core/src/capture/annotationCropDelivery'
import type { ToolCall } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** The five answers that the owner chose, in that order, with what each one does. */
const ANSWERS: readonly [PictureConsentAnswer, MessageKey, MessageKey][] = [
  ['always', 'Always', 'Always: the picture goes to a model outside this computer from now on, without asking again. A picture can show what Solum hides in the text, such as a password or a name.'],
  ['this_time', 'This time only', 'This time only: the picture goes with this message alone, and the next message asks again.'],
  ['text_only', 'Only the text on the screen (OCR)', 'Only the text on the screen (OCR): the model gets the text, with passwords and other hidden values taken out, and never the picture.'],
  ['local_only', 'Only an AI on this computer', 'Only an AI on this computer: only a model on this computer gets the picture, and neither the picture nor its text goes to a model elsewhere.'],
  ['never', 'Not allowed', 'Not allowed: no model gets the picture of the screen.'],
]

/** One picture that goes out, with what it is of. */
const Picture = ({ src, alt, caption }: { src: string; alt: string; caption: string }) =>
  <figure className="space-y-1">
    <img src={src} alt={alt} className="max-h-48 rounded border" />
    <figcaption className="muted">{caption}</figcaption>
  </figure>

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
  const loading = <p role={problem ? 'alert' : 'status'} className="muted">{problem || t('Loading the picture…')}</p>
  return <div role="group" aria-label={t('Send the picture of the screen?')} className="warning rounded-lg p-3 space-y-2">
    <p>{both ? t('{model} would get the whole screen and the part that you marked.', { model }) : t('{model} would get the picture of the part that you marked.', { model })}</p>
    {!both ? (image ? <img src={image} alt={picture.attachmentName} className="max-h-48 rounded border" /> : loading)
      : !whole && !image ? loading
      : <>
        {whole ? <Picture src={whole} alt={picture.wholeAttachmentName ?? ''} caption={t('The whole screen')} />
          : <p role="alert" className="muted">{problem || t('The picture of the whole screen cannot be used.')}</p>}
        {image ? <Picture src={image} alt={picture.attachmentName} caption={t('The part that you marked')} />
          : <p role={problem ? 'alert' : 'status'} className="muted">{problem || t('Loading the picture…')}</p>}
      </>}
    <p>{who}</p>
    <p>{t('A picture can show what Solum hides in the text, such as a password or a name.')}</p>
    <ul className="space-y-1">
      {ANSWERS.map(([value, label, explain]) => <li key={value}>
        <button type="button" className={value === 'always' ? 'btn danger' : value === 'this_time' ? 'btn primary' : 'btn'} disabled={busy} onClick={() => decide({ pictureChoice: value })}>{t(label)}</button>
        <span className="muted"> {t(explain)}</span>
      </li>)}
    </ul>
    <p className="muted">{t('The answer is remembered in Settings → Privacy & Security, except “This time only”.')}</p>
  </div>
}
