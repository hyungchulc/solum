import type { Bootstrap } from '../api'
import { useI18n } from '../i18n'

/** Solum Local only quotes notes. It is not an AI model, so pickers leave it out. */
export const isAnswerModel = (id: string) => id !== 'solum-local'

/** Empty follows the default of the workspace, which solumd reads when it gets the request. */
export function ModelPicker({models,label,picked,defaultModel,disabled,onChange}:{
  models:Bootstrap['models']; label:string; picked:string; defaultModel:string; disabled:boolean; onChange:(id:string)=>void
}) {
  const {t}=useI18n()
  const name=(id:string)=>id==='auto'?t('Auto'):id==='solum-local'?t('Local search'):models.find(m=>m.id===id)?.name??id
  const shown=models.filter(m=>isAnswerModel(m.id))
  const choice=isAnswerModel(picked)?picked:''
  return <select className="field model-picker" aria-label={label} value={choice} disabled={disabled} onChange={e=>onChange(e.target.value)}>
    <option value="">{t('Workspace default: {model}',{model:name(defaultModel)})}</option>
    {choice&&!shown.some(m=>m.id===choice)&&<option value={choice}>{choice+' · '+t('Unavailable')}</option>}
    {shown.map(m=><option value={m.id} key={m.id} disabled={!m.available}>{name(m.id)}{m.available?'':' · '+t('Unavailable')}</option>)}
  </select>
}

/** solumd refuses every other model while this is on, also when the default changed in the meantime. */
export function OnDeviceSwitch({checked,disabled,onChange}:{checked:boolean; disabled:boolean; onChange:(next:boolean)=>void}) {
  const {t}=useI18n()
  return <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>{t('Only on this computer')}</label>
}
