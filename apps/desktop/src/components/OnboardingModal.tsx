import { useState } from 'react'
import { ArrowRight, Check } from 'lucide-react'
import { api } from '../api'
import { ExclusionEditor } from './SecurityView'
import { memoryNames, Modal, useAction, type ViewProps } from './ui'

const steps = ['Workspace & Memory','Detected Models','Exclusions & Ready']

export function OnboardingModal({data,refresh,modelId,selectModel,close}:ViewProps & {
  modelId:string; selectModel:(id:string)=>void; close:()=>void
}) {
  const [step,setStep] = useState(0)
  const [kind,setKind] = useState(data.activeMemorySystem)
  const [model,setModel] = useState(modelId)
  const [folder,setFolder] = useState('')
  const {run,busy,error,clear} = useAction(refresh)
  const back = <button type="button" className="btn mr-auto" onClick={()=>{clear();setStep(step-1)}}>Back</button>

  return <Modal title="Setup Wizard" close={close} busy={!!busy}>
    <div className="flex gap-2 mb-4" aria-hidden="true">
      {steps.map((name,i)=><span key={name} className={'h-1 flex-1 rounded-full '+(i<=step?'bg-teal-700':'bg-stone-200')}/>)}
    </div>
    <h2 className="mb-4" aria-live="polite"><span className="muted mr-2">{step+1} of 3</span>{steps[step]}</h2>
    {step===0 && <div className="space-y-4">
      <div>
        <label>Workspace directory<input className="field" value={data.workspaceDir} readOnly/></label>
        <p className="muted mt-1">To change it, restart solumd with <code>SOLUM_WORKSPACE_DIR</code> set to your folder.</p>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-2">Memory system</legend>
        {data.memoryStatuses.map(({kind:id})=><label key={id} className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer has-checked:border-teal-600">
          <input type="radio" name="memory" className="accent-teal-700" checked={kind===id} onChange={()=>setKind(id)}/>
          <span>{memoryNames[id]}<span className="block muted">{id==='memory-forest'?'Organize notes automatically by memory layer.':'Keep a wiki of linked Markdown pages.'}</span></span>
        </label>)}
      </fieldset>
      <label>Connect an existing memory folder (optional)
        <input className="field" value={folder} onChange={e=>setFolder(e.target.value)} placeholder="Absolute folder path"/>
      </label>
    </div>}
    {step===1 && <div className="space-y-2">
      <p className="muted">Choose a preferred chat model. This build generates replies with Solum Local.</p>
      {data.models.map(m=><label key={m.id} className="flex items-center gap-3 py-2 border-b">
        <input type="radio" name="model" className="accent-teal-700" checked={model===m.id} disabled={!m.available} onChange={()=>setModel(m.id)}/>
        <span>{m.name}<span className="block muted">{m.note}</span></span>
        <span className={'ml-auto chip '+(m.available?'good':'')}>{m.available?'Available':'Unavailable'}</span>
      </label>)}
    </div>}
    {step<2 && <div className="actions mt-6">{step===1 && back}
      <button className="btn primary" onClick={()=>setStep(step+1)}>Next<ArrowRight/></button>
    </div>}
    <div hidden={step!==2} className="space-y-4">
      <p className="muted">Review what Solum filters before saving content to {memoryNames[kind]}.</p>
      <ExclusionEditor rules={data.exclusionRules} busy={!!busy} save={async rules=>{
        const ok = await run('finish',async()=>{
          if (folder.trim()) await api.connect(kind,folder.trim())
          else if (kind!==data.activeMemorySystem) await api.switchMemory(kind)
          await api.saveRules(rules)
          selectModel(model)
        })
        if (ok) close()
      }}>
        {back}
        <button className="btn primary"><Check/>{busy?'Saving…':'Finish setup'}</button>
      </ExclusionEditor>
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>
}
