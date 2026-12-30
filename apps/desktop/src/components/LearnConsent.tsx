import { useEffect, useRef } from 'react'
import type { Bootstrap, SettingsPatch } from '../api'
import { useI18n } from '../i18n'
import { said } from '../i18n/said'
import { useApi } from '../workspace'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { hasLearnConsent, OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'

/** The three answers before a model whose terms say that what is sent to it may learn is used. */
export type LearnAnswer = 'cancel' | 'once' | 'always'

/** What a picker needs to ask, and to keep the answer. */
export interface LearnChoice {
  /** The yes on record: model id to the version of the terms it was given for. */
  consent: Record<string, string>
  /** One request to this model may go out without a stored yes. Nothing is kept. */
  allowOnce: (modelId: string) => Promise<unknown>
  /** Keeps the yes for this model, for the terms as they are now. */
  remember: (modelId: string) => Promise<unknown>
}

/** Whether picking this model has to ask first: its terms say that what is sent to it may learn, and no yes to the current terms stands for it. */
export function needsLearnConsent(models: Bootstrap['models'], consent: Record<string, string> | undefined, id: string): boolean {
  return !!models.find((model) => model.id === id)?.learns && !hasLearnConsent(consent, id)
}

/** Ties the answers to the settings of the workspace: a kept yes goes to models.learnsConsent for the current version of the terms. */
export function useLearnChoice(data: Bootstrap, refresh?: () => Promise<unknown>): LearnChoice {
  const api = useApi()
  return {
    consent: data.settings?.models?.learnsConsent ?? {},
    allowOnce: (modelId) => api.allowLearnOnce(modelId),
    remember: async (modelId) => {
      await api.updateSettings({ models: { learnsConsent: { [modelId]: OPENCODE_TERMS_VERSION } } } as SettingsPatch)
      await refresh?.()
    },
  }
}

/**
 * The question before a model whose terms say that what is sent to it may be used to improve it is used. Cancel keeps the old choice.
 * "Use once" lets one request go out without a stored yes. "Don't ask again for this model" keeps the yes for this model and the terms
 * as they are now; a later version of the terms asks again.
 */
export function LearnConsentDialog({ model, onChoose, error }: { model: Bootstrap['models'][number]; onChoose: (answer: LearnAnswer) => void; error?: string }) {
  const { t, locale } = useI18n()
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => { cancel.current?.focus() }, [])
  return <div className="learn-consent-backdrop">
    <section className="learn-consent" role="dialog" aria-modal="true" aria-labelledby="learn-consent-title" aria-describedby="learn-consent-body"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onChoose('cancel') } }}>
      <h3 id="learn-consent-title">{t('{model} may learn from what you send', { model: model.name })}</h3>
      <p id="learn-consent-body">{t('What you send to this model, with the notes and records that go along, may be used to improve it. OpenCode says so in the terms for this model.')}</p>
      <p className="muted">{said(model.note, NOTE_TEXTS, locale)}</p>
      <p className="muted">{t('“Don’t ask again for this model” is kept for the terms as they are now. When OpenCode changes its terms, Solum asks again. You can take it back in Settings → Models.')}</p>
      {error && <p role="alert" className="muted">{error}</p>}
      <div className="actions">
        <button ref={cancel} type="button" className="btn" onClick={() => onChoose('cancel')}>{t('Cancel')}</button>
        <button type="button" className="btn" onClick={() => onChoose('once')}>{t('Use once')}</button>
        <button type="button" className="btn primary" onClick={() => onChoose('always')}>{t('Don’t ask again for this model')}</button>
      </div>
    </section>
  </div>
}
