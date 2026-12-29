import type { Bootstrap } from '../api'
import { useI18n } from '../i18n'

/** Empty follows the default of the workspace, which solumd reads when it gets the request. */
export function ModelPicker({models,label,picked,defaultModel,disabled,onChange}:{
  models:Bootstrap['models']; label:string; picked:string; defaultModel:string; disabled:boolean; onChange:(id:string)=>void
}) {
  const {t}=useI18n()
  const name=(id:string)=>id==='auto'?t('Auto'):models.find(m=>m.id===id)?.name??id
  return <select className="field model-picker" aria-label={label} value={picked} disabled={disabled} onChange={e=>onChange(e.target.value)}>
    <option value="">{t('Workspace default: {model}',{model:name(defaultModel)})}</option>
    {picked&&!models.some(m=>m.id===picked)&&<option value={picked}>{picked+' · '+t('Unavailable')}</option>}
    {models.map(m=><option value={m.id} key={m.id} disabled={!m.available}>{name(m.id)}{m.available?m.learns?' · '+t('May learn from what you send'):'':' · '+t('Unavailable')}</option>)}
  </select>
}

/** solumd refuses every other model while this is on, also when the default changed in the meantime. */
export function OnDeviceSwitch({checked,disabled,onChange}:{checked:boolean; disabled:boolean; onChange:(next:boolean)=>void}) {
  const {t}=useI18n()
  return <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>{t('Only on this computer')}</label>
}
