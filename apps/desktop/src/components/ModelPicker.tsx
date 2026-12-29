import type { Bootstrap, Effort } from '../api'
import { useI18n } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { EFFORT_NAMES, effortsFor, MODE_NAMES } from '../modelChoice'

/** With the one thing that has to be known before anything is sent to it. */
export const modelLabel=(id:string,models:Bootstrap['models'],t:ReturnType<typeof useI18n>['t'])=>{
  const model=models.find(m=>m.id===id)
  return (isChoosing(id)?t(MODE_NAMES[id]):model?.name??id)+(model?.learns?' · '+t('May learn from what you send'):'')
}

/** Empty follows the default of the workspace, which solumd reads when it gets the request. */
export function ModelPicker({models,label,picked,defaultModel,disabled,onChange}:{
  models:Bootstrap['models']; label:string; picked:string; defaultModel:string; disabled:boolean; onChange:(id:string)=>void
}) {
  const {t}=useI18n()
  const name=(id:string)=>modelLabel(id,models,t)
  return <select className="field model-picker" aria-label={label} value={picked} disabled={disabled} onChange={e=>onChange(e.target.value)}>
    <option value="">{t('Workspace default: {model}',{model:name(defaultModel)})}</option>
    {picked&&!models.some(m=>m.id===picked)&&<option value={picked}>{picked+' · '+t('Unavailable')}</option>}
    {models.map(m=><option value={m.id} key={m.id} disabled={!m.available}>{name(m.id)}{m.available?'':' · '+t('Unavailable')}</option>)}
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
