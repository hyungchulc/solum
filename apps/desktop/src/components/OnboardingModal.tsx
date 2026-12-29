import { useState } from 'react'
import { ArrowRight, Check } from 'lucide-react'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { ExclusionEditor } from './SecurityView'
import { AssistantIdentityFields, AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity, normalizeAssistantName } from '../../../../packages/core/src/settings/assistantIdentity'
import { Disclosure, memoryNames, Modal, StatusPill, useAction, type ViewProps } from './ui'

const steps = ['Workspace & Memory','Detected Models','Exclusions & Ready'] as const satisfies readonly MessageKey[]

export function OnboardingModal({data,refresh,defaultModel,close}:ViewProps & {
  defaultModel:string; close:()=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [step,setStep] = useState(0)
  const [initialIdentity] = useState(()=>assistantIdentity(data.settings.general))
  const [identity,setIdentity] = useState(initialIdentity)
  const identityName = normalizeAssistantName(identity.assistantName)
  const [kind,setKind] = useState(data.activeMemorySystem)
  const [model,setModel] = useState(defaultModel)
  const [folder,setFolder] = useState('')
  const {run,busy,error,clear} = useAction(refresh)
  const back = <button type="button" className="btn mr-auto" onClick={()=>{clear();setStep(step-1)}}>{t('Back')}</button>

  return <Modal title={t('Setup Wizard')} close={close} busy={!!busy}>
    <div className="flex items-center gap-3 mb-6"><AssistantAvatar icon={identity.assistantIcon} size={32}/><p className="muted">{t('A workspace that feels like yours.')}</p></div>
    <div className="flex gap-2 mb-4" aria-hidden="true">
      {steps.map((name,i)=><span key={name} className={'h-1 flex-1 rounded-full '+(i<=step?'bg-accent':'bg-subtle')}/>)}
    </div>
    <h2 className="mb-4" aria-live="polite"><span className="muted mr-2">{t('{step} of {steps}',{step:step+1,steps:steps.length})}</span>{t(steps[step])}</h2>
    {step===0 && <div className="space-y-4">
      <fieldset className="space-y-2"><legend>{t('Personal assistant')}</legend><AssistantIdentityFields value={identity} onChange={setIdentity} disabled={!!busy}/></fieldset>
      <div>
        <label>{t('Workspace directory')}<input className="field" value={data.workspaceDir} readOnly/></label>
        <Disclosure title={t('Workspace configuration')}><p className="muted">{t('To change it, restart solumd with SOLUM_WORKSPACE_DIR set to your folder.')}</p></Disclosure>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Memory system')}</legend>
        {data.memoryStatuses.map(({kind:id,name})=><label key={id} className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer memory-choice">
          <input type="radio" name="memory" className="accent-accent" checked={kind===id} onChange={()=>setKind(id)}/>
          <span>{name??memoryNames[id]}<span className="block muted">{t(id==='memory-forest'?'Organize notes automatically by memory layer.':id==='llm-wiki'?'Keep a wiki of linked Markdown pages.':'A memory plugin that you added.')}</span></span>
        </label>)}
      </fieldset>
      <label>{t('Connect an existing memory folder (optional)')}
        <input className="field" value={folder} onChange={e=>setFolder(e.target.value)} placeholder={t('Absolute folder path')}/>
      </label>
    </div>}
    {step===1 && <div className="space-y-2">
      <p className="muted">{t('Choose the default model of this workspace. Solum Local works offline.')}</p>
      {data.models.map(m=><label key={m.id} className="flex items-center gap-3 py-2 border-b">
        <input type="radio" name="model" className="accent-accent" checked={model===m.id} disabled={!m.available} onChange={()=>setModel(m.id)}/>
        <span>{m.name}<span className="block muted">{said(m.note,NOTE_TEXTS,locale)}</span></span>
        <span className="ml-auto"><StatusPill tone={m.available?'success':'neutral'}>{t(m.available?'Available':'Unavailable')}</StatusPill></span>
      </label>)}
    </div>}
    {step<2 && <div className="actions mt-6">{step===1 && back}
      <button className="btn primary" disabled={identityName===undefined||!!busy} onClick={()=>setStep(step+1)}>{t('Next')}<ArrowRight/></button>
    </div>}
    <div hidden={step!==2} className="space-y-4">
      <p className="muted">{t('Review what Solum filters before saving content to {memory}.',{memory:data.memoryStatuses.find(status=>status.kind===kind)?.name??memoryNames[kind]})}</p>
      <ExclusionEditor rules={data.exclusionRules} busy={!!busy} save={async rules=>{
        const ok = await run('finish',async()=>{
          if (identityName===undefined) throw new Error('Invalid assistant name.')
          if (folder.trim()) await api.connect(kind,folder.trim())
          else if (kind!==data.activeMemorySystem) await api.switchMemory(kind)
          await api.saveRules(rules)
          if (model!==defaultModel) await api.updateSettings({models:model==='auto'?{routingMode:'auto'}:{routingMode:'manual',defaultProvider:model}})
          if (identityName!==initialIdentity.assistantName||identity.assistantIcon!==initialIdentity.assistantIcon) await api.updateSettings({general:{...identity,assistantName:identityName}})
        })
        if (ok) close()
      }}>
        {back}
        <button className="btn primary"><Check/>{t(busy?'Saving…':'Finish setup')}</button>
      </ExclusionEditor>
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>
}
