import type { Bootstrap, Effort, ProfileShort } from '../api'
import { useI18n } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { EFFORT_NAMES, effortsFor, MODE_NAMES } from '../modelChoice'
import { DEFAULT_PROFILE, profileName } from '../profiles'

/** Empty follows the default of the workspace, which solumd reads when it gets the request. */
export function ModelPicker({models,label,picked,defaultModel,disabled,onChange,only,ofProfile=false}:{
  models:Bootstrap['models']; label:string; picked:string; defaultModel:string; disabled:boolean; onChange:(id:string)=>void
  /** The only ones that the profile of the chat uses, and whether the default is that of the profile. */
  only?:string[]; ofProfile?:boolean
}) {
  const {t}=useI18n()
  const name=(id:string)=>isChoosing(id)?t(MODE_NAMES[id]):models.find(m=>m.id===id)?.name??id
  const out=(id:string)=>!!only&&!only.includes(id)&&!isChoosing(id)&&id!=='solum-local'
  return <select className="field model-picker" aria-label={label} value={picked} disabled={disabled} onChange={e=>onChange(e.target.value)}>
    <option value="">{t(ofProfile?'Default of the profile: {model}':'Workspace default: {model}',{model:name(defaultModel)})}</option>
    {picked&&!models.some(m=>m.id===picked)&&<option value={picked}>{picked+' · '+t('Unavailable')}</option>}
    {models.map(m=><option value={m.id} key={m.id} disabled={!m.available||out(m.id)}>{name(m.id)}{!m.available?' · '+t('Unavailable'):out(m.id)?' · '+t('Not in this profile'):''}</option>)}
  </select>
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
