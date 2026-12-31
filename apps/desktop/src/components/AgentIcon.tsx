import { useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { AGENT_ICONS } from '../../../../packages/core/src/adapters/agentIcons'
import type { AssistantIcon } from '../../../../packages/core/src/types'
import { useI18n } from '../i18n'
import { AssistantAvatar, iconLabels } from './AssistantIdentity'
import { errorMessage } from './ui'

const SIZE = 64, MOST_BYTES = 20_000_000
/** Whatever is stored, only a picture that is all there is drawn, and nothing is loaded for it. */
const isPicture = (icon:string) => /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(icon)

const drawn = (icon='') => isPicture(icon) || AGENT_ICONS.includes(icon) ? icon : 'cloud'

export function AgentIcon({icon,size=20}:{icon?:string;size?:number}) {
  const shown = drawn(icon)
  return isPicture(shown) ? <img src={shown} alt="" width={size} height={size} className="rounded shrink-0"/> : <AssistantAvatar icon={shown} size={size}/>
}

/** The middle of the picture, small, made on this computer. The original goes nowhere. */
async function smallPicture(file:File):Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    const side = Math.min(bitmap.width,bitmap.height), canvas = Object.assign(document.createElement('canvas'),{width:SIZE,height:SIZE})
    canvas.getContext('2d')!.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,SIZE,SIZE)
    return canvas.toDataURL('image/png')
  } finally { bitmap.close() }
}

export function AgentIconPicker({icon,choose,busy}:{icon?:string;choose:(icon:string)=>void;busy:boolean}) {
  const {t} = useI18n(), [error,setError] = useState('')
  const pick = async(file?:File) => {
    if (!file) return
    setError('')
    try {
      if (file.size>MOST_BYTES) throw new Error()
      choose(await smallPicture(file))
    } catch (e) { setError((e as Error).message ? errorMessage(e) : t('This picture cannot be used as an icon. Choose another one.')) }
  }
  return <div className="space-y-2">
    <div className="assistant-icon-picker" role="group" aria-label={t('Icon of the agent')}>
      {AGENT_ICONS.map(one=><button type="button" key={one} className="btn assistant-icon-choice" title={t(iconLabels[one as AssistantIcon])} aria-label={t(iconLabels[one as AssistantIcon])} aria-pressed={drawn(icon)===one} disabled={busy} onClick={()=>choose(one)}><AgentIcon icon={one}/></button>)}
    </div>
    <label className={'btn '+(busy?'upload-disabled':'')}><ImagePlus/>{t('Use a picture…')}<input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy} aria-label={t('Use a picture…')} onChange={e=>{ void pick(e.target.files?.[0]);e.target.value='' }}/></label>
    <p className="muted">{t('A picture is made small on this computer. Only the small one is kept, and no agent gets it.')}</p>
    {error && <p role="alert">{error}</p>}
  </div>
}
