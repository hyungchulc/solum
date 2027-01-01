import { useCallback, useEffect, useRef, useState } from 'react'
import { type HarnessVersion } from '../api'
import { useApi } from '../workspace'
import { intlLocale, useI18n } from '../i18n'
import { MAX_RULES_LENGTH, RULE_TASKS, ruleScopes, scopeName } from '../rules'
import { useKeptState } from './Part'
import { errorMessage, SegmentedControl, StatusDot, StatusPill, useAction, type ViewProps } from './ui'

/** Stays mounted, so text that is not saved yet survives a look at another view. */
export function RulesView({data,visible}:ViewProps & {visible:boolean}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [rules,setRules] = useState<HarnessVersion[]>()
  const [scope,setScope] = useState('global')
  const [drafts,setDrafts] = useKeptState<Record<string,string>>('drafts',{})
  const [versions,setVersions] = useState<HarnessVersion[]>([])
  const [model,setModel] = useState('')
  const [kind,setKind] = useState('')
  const [preview,setPreview] = useState<{model:string;prompt:string}>()
  const [failure,setFailure] = useState('')
  const {run,busy,error} = useAction()
  const shown = useRef(scope)
  /** Counts what makes a preview out of date, also while it is on its way. */
  const state = useRef({changes:0,rules:''})
  const outdated = useCallback(()=>{ state.current.changes++; setPreview(undefined) },[])

  const load = useCallback(async(of:string)=>{
    shown.current = of
    try {
      const [current,history] = await Promise.all([api.rules(),api.ruleVersions(of)])
      if (shown.current!==of) return
      const ids = current.rules.map(rule=>rule.id).join()
      if (ids!==state.current.rules) { state.current.rules = ids; outdated() }
      setRules(current.rules); setVersions(history.versions); setFailure('')
    } catch (e) { if (shown.current===of) setFailure(errorMessage(e)) }
  },[outdated])
  // The app loads its data again when its window gets the focus. The rules may have changed elsewhere by then.
  useEffect(()=>{ if (visible) void load(scope) },[visible,scope,load,data])

  const saved = (of:string) => rules?.find(rule=>rule.scope===of)?.text ?? ''
  const scopes = ruleScopes(data.models,(rules??[]).map(rule=>rule.scope))
  const name = (of:string) => scopeName(of,data.models,t)
  const text = drafts[scope] ?? saved(scope)
  const changed = (of:string) => drafts[of]!==undefined && drafts[of].trim()!==saved(of)
  const models = scopes.filter(of=>of!=='global' && of!=='ollama')
  const previewed = models.includes(model) ? model : models[0]
  function edit(next?:string) {
    const {[scope]:_,...others} = drafts
    setDrafts(next===undefined ? others : {...others,[scope]:next}); outdated()
  }
  const choose = (of:string) => { if (of!==scope) { setScope(of); setVersions([]) } }
  const option = (of:string) => ({value:of,label:<>{name(of)}
    {(changed(of)||saved(of)) && <StatusDot tone={changed(of)?'warning':'success'} label={t(changed(of)?'Not saved':'Has rules')}/>}</>})
  const when = (value:string) => new Date(value).toLocaleString(intlLocale(locale),{dateStyle:'medium',timeStyle:'short'})

  return <div className="page" hidden={!visible}>
    {(failure||error) && <p role="alert">{failure||error}</p>}
    <section className="card space-y-4">
      <p className="muted">{t('These rules go to a model with every message, before your text. Rules for one model win over rules for every model. Nothing can replace the rules of Solum itself.')}</p>
      <div className="rules-scopes">
        <SegmentedControl label={t('Rules for')} value={scope} disabled={!!busy} onChange={choose} options={scopes.map(option)}/>
      </div>
      <p className="muted">{t('Rules for a kind of message win over those for a model. Solum guesses the kind from the words of the message, whichever model answers.')}</p>
      <div className="rules-scopes">
        <SegmentedControl label={t('Rules for a kind of message')} value={scope} disabled={!!busy} onChange={choose} options={RULE_TASKS.map(([of])=>option(of))}/>
      </div>
      <p className="rules-builtin">{t("Solum's built-in instructions always apply, even when the rules box is empty. They are built into Solum and cannot be edited here; the rules you write below are added to them.")}</p>
      <label>{t('Rules for {model}',{model:name(scope)})}
        <textarea className="field" rows={10} maxLength={MAX_RULES_LENGTH} disabled={!rules||!!busy} value={text} onChange={e=>edit(e.target.value)} placeholder={t('For example: Answer briefly. Use metric units.')}/></label>
      <div className="flex flex-wrap items-center gap-2">
        {changed(scope) && <StatusPill tone="warning">{t('Not saved')}</StatusPill>}
        <span className="flex-1"/>
        {changed(scope) && <button className="btn" disabled={!!busy} onClick={()=>edit()}>{t('Undo changes')}</button>}
        <button className="btn primary" disabled={!!busy||!changed(scope)} onClick={()=>void run('save',async()=>{ await api.saveStandingRules(scope,text); await load(scope); edit() })}>{t(busy==='save'?'Saving…':'Save rules')}</button>
      </div>
    </section>
    <section className="card space-y-3">
      <h2>{t('What a model gets')}</h2>
      {previewed ? <div className="flex flex-wrap gap-2">
        <select className="field w-auto!" aria-label={t('Model to preview')} value={previewed} onChange={e=>{setModel(e.target.value);outdated()}}>{models.map(of=><option key={of} value={of}>{name(of)}</option>)}</select>
        <select className="field w-auto!" aria-label={t('Kind of message to preview')} value={kind} onChange={e=>{setKind(e.target.value);outdated()}}><option value="">{t('Any kind')}</option>
          {RULE_TASKS.map(([of,label])=><option key={of} value={of}>{t(label)}</option>)}</select>
        <button className="btn" disabled={!!busy} onClick={()=>void run('preview',async()=>{
          const {changes} = state.current
          const {prompt} = await api.previewRules(previewed,Object.fromEntries(Object.entries(drafts).filter(([of])=>changed(of))),kind.replace('task:','')||undefined)
          if (state.current.changes===changes) setPreview({model:previewed,prompt})
        })}>{t('Show')}</button>
      </div> : <p className="muted">{t('No model that takes rules was found. Solum Local does not.')}</p>}
      {preview && <><p className="muted">{t('The exact instructions for {model}, with your changes that are not saved yet.',{model:name(preview.model)})}</p><pre className="rules-text">{preview.prompt}</pre></>}
    </section>
    <section className="card space-y-3">
      <h2>{t('Earlier versions')}</h2>
      {versions.length>1 ? <>{changed(scope) && <p className="muted">{t('Save or undo your changes to restore a version.')}</p>}
        <ul>{versions.map((version,i)=><li key={version.id} className="flex items-start gap-3 py-2 border-b">
          <details className="flex-1 min-w-0"><summary>{when(version.savedAt)}{i===0 && ' · '+t('In use')}{!version.text && ' · '+t('No rules')}</summary>{version.text && <pre className="rules-text mt-2">{version.text}</pre>}</details>
          {i>0 && <button className="btn" aria-label={t('Restore the version of {date}',{date:when(version.savedAt)})} disabled={!!busy||changed(scope)}
            onClick={()=>void run('restore',async()=>{ await api.restoreRules(version.id); edit(); await load(scope) })}>{t('Restore')}</button>}
        </li>)}</ul></> : <p className="muted">{t('Every save is kept here, so you can go back.')}</p>}
    </section>
  </div>
}
