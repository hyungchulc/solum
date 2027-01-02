import { useState } from 'react'
import type { Bootstrap } from '../api'
import { useI18n } from '../i18n'
import { workModel } from '../../../../packages/core/src/settings/settings'
import { MODE_NAMES, modelName } from '../modelChoice'
import { providersOf, type ModelPick } from '../modelPicks'
import { OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'
import { errorMessage } from './ui'
import { LearnConsentDialog, needsLearnConsent, type LearnAnswer, type LearnChoice } from './LearnConsent'

/** With the one thing that has to be known before anything is sent to it. */
export const modelLabel=(id:string,models:Bootstrap['models'],t:ReturnType<typeof useI18n>['t'])=>{
  const model=models.find(m=>m.id===id)
  return modelName(models,id,t)+(model?.learns?' · '+t('May learn from what you send'):'')
}

/** What a `<select>` offers for work that is not the chat: the choice by Solum, and the models of each provider together. */
export function ModelOptions({models,picked}:{models:Bootstrap['models']; picked:string}) {
  const {t}=useI18n(), offered=models.filter(item=>item.available||item.id===picked), has=(id:string)=>offered.some(item=>item.id===id)
  const option=({id,name,available,learns}:ModelPick)=><option key={id} value={id} disabled={!available&&id!==picked}>{name+(learns?' · '+t('May learn from what you send'):'')+(available?'':' · '+t('Unavailable'))}</option>
  return <>
    {has('auto')&&<option value="auto">{t(MODE_NAMES.auto)}</option>}
    {has('solum-local')&&<option value="solum-local">{t('No model')}</option>}
    {picked&&!has(picked)&&<option value={picked}>{picked+' · '+t('Unavailable')}</option>}
    {providersOf(offered).map(({id,name,models:[only,...more]})=>!more.length?option({...only!,name:only!.byProgram?name:`${only!.name} (${name})`})
      :<optgroup key={id} label={name}>{[only!,...more].map(option)}</optgroup>)}
  </>
}

/**
 * For work that is done once: empty follows the default of the workspace, where "Quota" stands for the choice by Solum. What the chat
 * can choose besides, such as an exact version, is not offered here.
 */
export function ModelPicker({models,every=models,label,picked,defaultModel,disabled,onChange,learn}:{
  models:Bootstrap['models']; label:string; picked:string; defaultModel:string; disabled:boolean; onChange:(id:string)=>void
  /** With the exact versions, one of which the default can be. They are not offered here. */
  every?:Bootstrap['models']
  /** When given, picking a model whose terms say that what is sent to it may learn asks first, unless a yes to the current terms is on record. */
  learn?: LearnChoice
}) {
  const {t}=useI18n()
  const standard=workModel(defaultModel), bySolum=standard==='auto'
  const unavailableDefault=standard!=='solum-local'&&!every.find(m=>m.id===standard)?.available
  const [asking,setAsking]=useState<Bootstrap['models'][number]>(), [problem,setProblem]=useState('')
  // A yes that was just kept here, so this picker asks nothing more before the workspace is read again.
  const [kept,setKept]=useState<readonly string[]>([])
  const consent=()=>({...learn?.consent,...Object.fromEntries(kept.map(id=>[id,OPENCODE_TERMS_VERSION]))})
  const choose=(id:string)=>{
    if(!learn||!needsLearnConsent(models,consent(),id)){ onChange(id); return }
    setProblem('');setAsking(models.find(m=>m.id===id))
  }
  const answer=async(how:LearnAnswer)=>{
    const model=asking!
    if(how==='cancel'||!learn){setAsking(undefined);return}
    try{
      if(how==='once') await learn.allowOnce(model.id)
      else { await learn.remember(model.id); setKept(list=>list.includes(model.id)?list:[...list,model.id]) }
      setAsking(undefined);onChange(model.id)
    }catch(failure){setProblem(errorMessage(failure))}
  }
  return <>
    <select className="field model-picker" aria-label={label} value={picked} disabled={disabled} onChange={e=>{
      const id=e.target.value
      if(id===''?!unavailableDefault:models.some(item=>item.id===id&&item.available))choose(id)
    }}>
      <option value="" disabled={unavailableDefault}>{bySolum?t(MODE_NAMES.auto):t('Workspace default: {model}',{model:standard==='solum-local'?t('No model'):modelLabel(standard,every,t)})}{unavailableDefault?' · '+t('Unavailable'):''}</option>
      <ModelOptions models={bySolum?models.filter(({id})=>id!=='auto'):models} picked={picked}/>
    </select>
    {asking&&<LearnConsentDialog model={asking} error={problem||undefined} onChoose={how=>void answer(how)}/>}
  </>
}

/** solumd refuses every other model while this is on, also when the default changed in the meantime. */
export function OnDeviceSwitch({checked,disabled,onChange}:{checked:boolean; disabled:boolean; onChange:(next:boolean)=>void}) {
  const {t}=useI18n()
  return <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>{t('Only on this computer')}</label>
}
