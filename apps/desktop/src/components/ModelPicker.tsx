import { useState } from 'react'
import type { Bootstrap, Effort } from '../api'
import { useI18n } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { EFFORT_NAMES, effortsFor, isLanguageModel, MODE_NAMES, modelName, pickable } from '../modelChoice'
import { OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'
import { errorMessage } from './ui'
import { LearnConsentDialog, needsLearnConsent, type LearnAnswer, type LearnChoice } from './LearnConsent'
import { MarkOfModel } from './ProgramBrand'
import { ModelOptionGroups, pickerModelName } from './ModelOptionGroups'

/** With the one thing that has to be known before anything is sent to it. */
export const modelLabel=(id:string,models:Bootstrap['models'],t:ReturnType<typeof useI18n>['t'])=>{
  const model=models.find(m=>m.id===id)
  return (isChoosing(id)?t(MODE_NAMES[id]):modelName(models,id,t))+(model?.learns?' · '+t('May learn from what you send'):'')
}

/** Empty follows the default of the workspace, which solumd reads when it gets the request. */
export function ModelPicker({models,every=models,label,picked,defaultModel,disabled,onChange,learn}:{
  models:Bootstrap['models']; label:string; picked:string; defaultModel:string; disabled:boolean; onChange:(id:string)=>void
  /** With the exact versions, one of which the default can be. They are not offered here. */
  every?:Bootstrap['models']
  /** When given, picking a model whose terms say that what is sent to it may learn asks first, unless a yes to the current terms is on record. */
  learn?: LearnChoice
}) {
  const {t}=useI18n()
  const defaultChoice=every.find(m=>m.id===defaultModel)
  const unavailableDefault=defaultModel!=='solum-local'&&!defaultChoice?.available
  const options=pickable(models).filter(item=>isChoosing(item.id)||isLanguageModel(item)&&(item.available||item.id===picked))
  const withoutModel=models.find(item=>item.id==='solum-local'&&item.available)
  const currentName=every.find(m=>m.id===(picked||defaultModel))?.name
  const defaultName=defaultModel==='solum-local'?t('No model'):defaultChoice?pickerModelName(defaultChoice,t):defaultModel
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
    <span className="program-picker-mark"><MarkOfModel id={picked||defaultModel} name={currentName} size={16}/></span>
    <select className="field model-picker" aria-label={label} value={picked} disabled={disabled} onChange={e=>{
      const id=e.target.value
      if(id===''&&!unavailableDefault||id===withoutModel?.id||options.some(item=>item.id===id&&item.available))choose(id)
    }}>
      <option value="" disabled={unavailableDefault}>{t('Workspace default: {model}',{model:defaultName})}{unavailableDefault?' · '+t('Unavailable'):''}</option>
      {withoutModel&&<option value={withoutModel.id}>{t('No model')}</option>}
      {picked&&picked!==withoutModel?.id&&!options.some(m=>m.id===picked)&&<option value={picked} disabled>{picked+' · '+t('Unavailable')}</option>}
      <ModelOptionGroups models={options}/>
    </select>
    {asking&&<LearnConsentDialog model={asking} error={problem||undefined} onChoose={how=>void answer(how)}/>}
  </>
}

/** How long to think, for this chat alone and apart from the model. Not there for a model that has no such choice. */
export function EffortPicker({models,modelId,picked,disabled,onChange}:{models:Bootstrap['models']; modelId:string; picked:Effort|''; disabled:boolean; onChange:(effort:Effort|'')=>void}) {
  const {t}=useI18n(), efforts=effortsFor(models,modelId)
  if(!efforts.length) return null
  return <select className="field model-picker" aria-label={t('Thinking')} value={efforts.includes(picked as Effort)?picked:''} disabled={disabled} onChange={e=>onChange(e.target.value as Effort|'')}>
    <option value="">{t('Thinking: as set')}</option>{efforts.map(level=><option key={level} value={level}>{t('Thinking: {level}',{level:t(EFFORT_NAMES[level])})}</option>)}
  </select>
}

/** solumd refuses every other model while this is on, also when the default changed in the meantime. */
export function OnDeviceSwitch({checked,disabled,onChange}:{checked:boolean; disabled:boolean; onChange:(next:boolean)=>void}) {
  const {t}=useI18n()
  return <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>{t('Only on this computer')}</label>
}
