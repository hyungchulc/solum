import { useState } from 'react'
import { type Bootstrap, type HarnessVersion } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { scopeName } from '../rules'
import { Disclosure, errorMessage, stamp } from './ui'

/** What an answer was written with, also after the rules have changed. Loaded only when the user opens it. */
export function RulesUsed({ids,models}:{ids:number[]; models:Bootstrap['models']}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [versions,setVersions] = useState<HarnessVersion[]>()
  const [error,setError] = useState('')
  async function load() {
    try { setVersions((await api.usedRules(ids)).versions); setError('') } catch (e) { setError(errorMessage(e)) }
  }
  return <Disclosure title={t('Your rules in this answer ({count})',{count:ids.length})} onOpen={open=>{ if (open&&!versions) void load() }}>
    {error ? <p role="alert">{error}</p> : versions?.map(version=><div key={version.id}>
      <p className="muted">{t('Rules for {model}',{model:scopeName(version.scope,models,t)})} · {stamp(version.savedAt,locale)}</p><p className="plain-text">{version.text}</p></div>)}
  </Disclosure>
}
