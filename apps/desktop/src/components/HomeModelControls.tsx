import {useEffect,useState} from 'react'
import {Zap} from 'lucide-react'
import type {Bootstrap,Effort} from '../api'
import {useI18n} from '../i18n'
import {isChoosing} from '../../../../packages/core/src/settings/settings'
import {EffortPicker} from './ModelPicker'
import {effortsFor,MODE_NAMES} from '../modelChoice'

// Named variants are explicitly reported by the daemon. A provider ID or an
// Ollama tag is not itself evidence of other versions or a Fast capability.
type Choice=Bootstrap['models'][number]&{provider?:string;serviceTier?:'fast'}
const variant=(item:Choice)=>!!item.provider&&item.provider!==item.id&&!!item.model
const named=(models:readonly Choice[],provider:string)=>models.filter(item=>variant(item)&&item.provider===provider)
export function providerOfChoice(models:readonly Choice[],id:string):string {
  return models.find(item=>item.id===id)?.provider??id
}
export function availabilityOfChoice(models:readonly Choice[],id:string):boolean {
  return id!=='solum-local'&&models.some(item=>item.id===id&&item.available)
}

/** Both Home surfaces use the exact same draft selection. Menus only project
 * daemon choices; the selected ID is sent unchanged through existing CAS. */
export function HomeModelControls({models,picked,defaultModel,effort,disabled,change}:{
  models:Bootstrap['models'];picked:string;defaultModel:string;effort?:Effort;disabled:boolean;
  change:(selection:{modelId?:string;effort?:Effort})=>void
}) {
  const {t}=useI18n()
  const choices:Choice[]=models
  const id=picked||defaultModel
  const selected=choices.find(c=>c.id===id)
  const provider=providerOfChoice(choices,id)
  const providers=choices.filter(c=>!variant(c)&&c.id!=='solum-local')
  const options=named(choices,provider)
  const standard=options.filter(c=>c.serviceTier!=='fast')
  const sameModel=(a:Choice,b:Choice)=>a.provider===b.provider&&a.model===b.model
  const base=selected?.serviceTier==='fast'?standard.find(c=>sameModel(c,selected)):selected&&variant(selected)?selected:undefined
  const fast=base&&options.find(c=>c.serviceTier==='fast'&&sameModel(c,base)&&c.available)
  const fastOn=selected?.serviceTier==='fast'
  const fastPeer=fastOn?base:fast
  const [confirmation,setConfirmation]=useState<{from:string;to:string}>()
  useEffect(()=>{if(confirmation&&(confirmation.from!==id||confirmation.to!==fast?.id||disabled))setConfirmation(undefined)},[confirmation,id,fast?.id,disabled])
  function choose(next:string) {
    setConfirmation(undefined)
    const supported=effortsFor(models,next||defaultModel)
    change({modelId:next||undefined,effort:effort&&supported.includes(effort)?effort:undefined})
  }
  const canVersion=!!selected&&!isChoosing(provider)&&selected.kind==='cli'
  const name=(item:Choice)=>isChoosing(item.id)?t(MODE_NAMES[item.id]):item.name
  return <div className="home-model-controls" role="group" aria-label={t('Answer model')}>
    <select className="field model-picker home-model-provider" aria-label={t('Chat model')} title={t('Provider')} value={provider==='solum-local'?'__no_ai__':provider} disabled={disabled} onChange={e=>{const next=e.target.value;if(next===''||providers.some(item=>item.id===next&&item.available))choose(next)}}>
      {provider==='solum-local'&&<option value="__no_ai__" disabled>{t('No model')}</option>}
      {provider!=='solum-local'&&!providers.some(item=>item.id===provider)&&<option value={provider} disabled>{selected?.name??provider} · {t('Unavailable')}</option>}
      {providers.map(item=><option key={item.id} value={item.id} disabled={!item.available}>{name(item)}{!item.available?' · '+t('Unavailable'):''}</option>)}
      {picked&&defaultModel!=='solum-local'&&<option value="">{t('Use settings default')}</option>}
    </select>
    {canVersion&&<select key={"version:"+provider} className="field model-picker home-model-version" aria-label={t('Model version')} title={base?.name??selected?.name} value={base?.id??(selected&&variant(selected)?selected.id:'')} disabled={disabled||(!standard.length&&!base)}
      onChange={event=>{const next=event.target.value;if(!next||standard.some(item=>item.id===next&&item.available))choose(next||provider)}}>
      <option value="">{t('Provider chooses model')}</option>
      {!base&&selected&&variant(selected)&&<option value={selected.id} disabled>{selected.name} · {t('Unavailable')}</option>}
      {standard.map(option=><option key={option.id} value={option.id} disabled={!option.available}>{option.name}{option.available?'':' · '+t('Unavailable')}</option>)}
    </select>}
    <EffortPicker key={"effort:"+id} models={models} modelId={id} picked={effort??''} disabled={disabled} onChange={next=>change({modelId:picked||undefined,effort:next||undefined})}/>
    {selected?.available&&fastPeer&&fastPeer.available&&<button type="button" className="btn home-fast-mode" aria-label={t('Fast mode')} aria-pressed={!!fastOn} title={t(fastOn?'Fast mode is on':'Fast mode')} disabled={disabled}
      onClick={()=>{if(fastOn)choose(fastPeer.id);else setConfirmation({from:id,to:fastPeer.id})}}><Zap fill={fastOn?'currentColor':'none'} aria-hidden="true"/><span>{t('Fast')}</span></button>}
    {confirmation&&confirmation.from===id&&confirmation.to===fast?.id&&!disabled&&<div className="home-fast-confirm" role="group" aria-label={t('Turn on Fast mode?')}>
      <p>{t('Fast mode may use your subscription limits faster. This keeps the same selected model.')}</p>
      <button type="button" className="btn" onClick={()=>setConfirmation(undefined)}>{t('Cancel')}</button>
      <button type="button" className="btn" onClick={()=>choose(confirmation.to)}>{t('Turn on Fast mode')}</button>
    </div>}
  </div>
}
