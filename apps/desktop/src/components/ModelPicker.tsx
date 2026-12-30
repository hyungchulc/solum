import { useState } from 'react'
import type { Bootstrap, Effort, ProfileShort } from '../api'
import { useI18n } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { EFFORT_NAMES, effortsFor, MODE_NAMES } from '../modelChoice'
import { OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'
import { errorMessage } from './ui'
import { LearnConsentDialog, needsLearnConsent, type LearnAnswer, type LearnChoice } from './LearnConsent'
import { DEFAULT_PROFILE, profileName } from '../profiles'

/** With the one thing that has to be known before anything is sent to it. */
export const modelLabel=(id:string,models:Bootstrap['models'],t:ReturnType<typeof useI18n>['t'])=>{
  const model=models.find(m=>m.id===id)
  return (isChoosing(id)?t(MODE_NAMES[id]):model?.name??id)+(model?.learns?' · '+t('May learn from what you send'):'')
}

/** Empty follows the default of the workspace, which solumd reads when it gets the request. */
export function ModelPicker({models,label,picked,defaultModel,disabled,onChange,learn,only,ofProfile=false}:{
  models:Bootstrap['models']; label:string; picked:string; defaultModel:string; disabled:boolean; onChange:(id:string)=>void
  /** When given, picking a model whose terms say that what is sent to it may learn asks first, unless a yes to the current terms is on record. */
  learn?: LearnChoice
  /** The only ones that the profile of the chat uses, and whether the default is that of the profile. */
  only?:string[]; ofProfile?:boolean
}) {
  const {t}=useI18n()
  const unavailableDefault=defaultModel==="grok"&&!models.some(model=>model.id==="grok"&&model.available)
  const name=(id:string)=>modelLabel(id,models,t)
  const out=(id:string)=>!!only&&!only.includes(id)&&!isChoosing(id)&&id!=='solum-local'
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
    <select className="field model-picker" aria-label={label} value={picked} disabled={disabled} onChange={e=>choose(e.target.value)}>
      <option value="" disabled={unavailableDefault}>{t(ofProfile?'Default of the profile: {model}':'Workspace default: {model}',{model:name(defaultModel)})}{unavailableDefault?' · '+t('Unavailable'):''}</option>
      {picked&&!models.some(m=>m.id===picked)&&<option value={picked}>{picked+' · '+t('Unavailable')}</option>}
      {models.map(m=><option value={m.id} key={m.id} disabled={!m.available||out(m.id)}>{name(m.id)}{!m.available?' · '+t('Unavailable'):out(m.id)?' · '+t('Not in this profile'):''}</option>)}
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

/** Which profile the chat goes under. A folder stands for the profile that it is bound to. One that was deleted stays chosen until the user takes another. */
export function ProfilePicker({profiles,picked,goneName,disabled,onChange}:{profiles:ProfileShort[]; picked:string; goneName?:string; disabled:boolean; onChange:(id:string)=>void}) {
  const {t}=useI18n(), gone=picked!==DEFAULT_PROFILE&&!profiles.some(({id})=>id===picked)
  const folders=profiles.flatMap(({id,name,folders})=>folders.map(folder=>({id,name,folder})))
  if(profiles.length<2&&!gone) return null
  return <select className="field model-picker" aria-label={t('Project profile')} value={picked} disabled={disabled} onChange={e=>onChange(e.target.value.replace(/^folder:([^:]+):[^]*$/,'$1'))}>
    {gone&&<option value={picked}>{t('Deleted profile: {name}',{name:goneName??'?'})}</option>}
    {profiles.map(profile=><option key={profile.id} value={profile.id}>{profileName(profile,t)}</option>)}
    {!!folders.length&&<optgroup label={t('By folder')}>{folders.map(({id,name,folder})=><option key={folder} value={`folder:${id}:${folder}`}>{folder} · {name}</option>)}</optgroup>}
  </select>
}
