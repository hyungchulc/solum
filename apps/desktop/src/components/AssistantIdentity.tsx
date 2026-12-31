import { useEffect, useState } from 'react'
import { Bot, Leaf, Moon, Orbit, Sparkles, Star, Rabbit, Cat, Dog, Panda, Bird, Turtle, Snail, Squirrel, Fish, PawPrint, Flower2, Heart, Cloud } from 'lucide-react'
import type { SolumSettings } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { ASSISTANT_ICONS, ASSISTANT_NAME_LIMIT, assistantIdentity, normalizeAssistantIcon, normalizeAssistantName } from '../../../../packages/core/src/settings/assistantIdentity'
import type { AssistantIcon } from '../../../../packages/core/src/types'
import { Mark } from './ui'

export type Identity = Pick<SolumSettings['general'],'assistantName'|'assistantIcon'>
const iconMap = {sparkles:Sparkles,orbit:Orbit,leaf:Leaf,star:Star,bot:Bot,moon:Moon,rabbit:Rabbit,cat:Cat,dog:Dog,panda:Panda,bird:Bird,turtle:Turtle,snail:Snail,squirrel:Squirrel,fish:Fish,paw:PawPrint,flower:Flower2,heart:Heart,cloud:Cloud}
export const iconLabels: Record<AssistantIcon,MessageKey> = {solum:'Solum icon',sparkles:'Sparkles icon',orbit:'Orbit icon',leaf:'Leaf icon',star:'Star icon',bot:'Robot icon',moon:'Moon icon',rabbit:'Rabbit icon',cat:'Cat icon',dog:'Dog icon',panda:'Panda icon',bird:'Bird icon',turtle:'Turtle icon',snail:'Snail icon',squirrel:'Squirrel icon',fish:'Fish icon',paw:'Paw icon',flower:'Flower icon',heart:'Heart icon',cloud:'Cloud icon'}

/** Only app-bundled icons, never remote SVG, URL or user data. */
export function AssistantAvatar({icon,size=24}:{icon:unknown;size?:number}) {
  const selected=normalizeAssistantIcon(icon)
  const Icon=selected==='solum'?null:iconMap[selected]
  return <span className="assistant-avatar" data-assistant-icon={selected} aria-hidden="true" style={{inlineSize:size,blockSize:size}}>
    {Icon?<Icon aria-hidden="true" size={size} style={{width:size,height:size}}/>:<Mark width={size}/>}
  </span>
}

export function AssistantIdentityFields({value,onChange,disabled=false}:{value:Identity;onChange:(next:Identity)=>void;disabled?:boolean}) {
  const {t}=useI18n()
  const valid=normalizeAssistantName(value.assistantName)!==undefined
  return <div className="assistant-identity-fields space-y-3">
    <div className="flex gap-3 items-center"><AssistantAvatar icon={value.assistantIcon} size={32}/><strong className="min-w-0 break-words" dir="auto">{normalizeAssistantName(value.assistantName)||t('Home')}</strong></div>
    <label>{t('Assistant name')}<input type="text" className="field" value={value.assistantName} placeholder={t('Home')} maxLength={ASSISTANT_NAME_LIMIT*2} aria-invalid={!valid} disabled={disabled} onChange={e=>onChange({...value,assistantName:e.target.value})}/></label>
    {!valid&&<p role="status" className="muted">{t('Use at most 40 characters without control characters.')}</p>}
    <p className="muted">{t('Leave the name empty to keep Home. This only changes what you see in Solum.')}</p>
    <div className="assistant-icon-picker" role="group" aria-label={t('Assistant icon')}>
      {ASSISTANT_ICONS.map(icon=><button type="button" key={icon} title={t(iconLabels[icon])} aria-label={t(iconLabels[icon])} aria-pressed={value.assistantIcon===icon} className="btn assistant-icon-choice" disabled={disabled} onClick={()=>onChange({...value,assistantIcon:icon})}><AssistantAvatar icon={icon} size={20}/></button>)}
    </div>
  </div>
}

export function AssistantIdentitySettings({value,disabled,onSave}:{value:Identity;disabled:boolean;onSave:(next:Identity)=>Promise<boolean>}) {
  const {t}=useI18n()
  const [draft,setDraft]=useState(()=>assistantIdentity(value))
  useEffect(()=>setDraft(assistantIdentity(value)),[value.assistantName,value.assistantIcon])
  const name=normalizeAssistantName(draft.assistantName)
  const changed=name!==value.assistantName||draft.assistantIcon!==value.assistantIcon
  return <div className="space-y-3">
    <AssistantIdentityFields value={draft} onChange={setDraft} disabled={disabled}/>
    <button type="button" className="btn" disabled={disabled||name===undefined||!changed} onClick={()=>{if(name!==undefined)void onSave({...draft,assistantName:name})}}>{t('Save assistant identity')}</button>
  </div>
}
