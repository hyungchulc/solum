import {useState} from 'react'
import {Database,Server} from 'lucide-react'
import {ONE_FILE_PLUGIN} from '../../../../packages/core/src/pluginSource'
import type {Api,Bootstrap} from '../api'
import {useI18n} from '../i18n'
import {useApi} from '../workspace'
import {GuideLink} from './ui'

const mem0AddressExample = 'http://localhost:8888'

export const memoryServices = [
  {kind:'custom:mem0',name:'Mem0',Icon:Server,description:'Experimental. Use your own Mem0 server. Its embedding model may charge for pages and searches.'},
  {kind:'custom:one-file',name:'SQLite',Icon:Database,description:'Keep pages in one local database in this workspace. No account or service fees.'},
] as const
export type MemoryJob = (replace?:string)=>ReturnType<Api['addMemoryPlugin']>
export type RegisterMemory = (job:MemoryJob,name:string,place?:string)=>Promise<boolean>
type Props = {busy:boolean;register:RegisterMemory}

export function MemoryServiceAction({service,busy,register}:Props & {service:typeof memoryServices[number]}) {
  const api=useApi(), {t}=useI18n(), [open,setOpen]=useState(false)
  const connect=()=>{
    if(service.kind==='custom:mem0'){setOpen(true);return}
    void register(async replace=>{
      const plugin=await api.lookAtMemoryPlugin(ONE_FILE_PLUGIN)
      if(plugin.id!=='one-file'||plugin.replaces!==undefined)throw new Error(t('This memory was connected again meanwhile. Look at it once more, then switch.'))
      return api.addMemoryPlugin(ONE_FILE_PLUGIN,undefined,plugin.digest,replace)
    },service.name)
  }
  if(!open)return <button type="button" className="btn" disabled={busy} aria-label={t('Connect {name}',{name:service.name})} onClick={connect}>{t('Connect')}</button>
  return <form className="basis-full space-y-3" aria-label={t('Connect {name}',{name:service.name})} autoComplete="off" onSubmit={event=>{
    event.preventDefault()
    const form=event.currentTarget,fields=new FormData(form)
    if(!fields.has('consent'))return
    const address=String(fields.get('address')).trim(),user=String(fields.get('user')).trim(),key=String(fields.get('key'))
    form.querySelector<HTMLInputElement>('input[name="key"]')!.value=''
    void register(replace=>api.connectMem0({address,user,key,consent:true},replace),service.name,address).then(ok=>{if(ok)setOpen(false)})
  }}>
    <p>{t('Use HTTPS or a server on this computer. Hosted Mem0 uses a different API.')} <GuideLink file="memory-mem0.md"/></p>
    <label className="block">{t('Address of the server')}<input className="field" type="url" name="address" placeholder={mem0AddressExample} required maxLength={2048} spellCheck={false} disabled={busy}/></label>
    <div className="flex flex-wrap gap-2">
      <label className="flex-1">{t('Mem0 user ID')}<input className="field" name="user" required pattern="\S+" defaultValue="solum" maxLength={128} spellCheck={false} disabled={busy}/></label>
      <label className="flex-1">{t('Server API key (optional)')}<input className="field" type="password" name="key" autoComplete="new-password" maxLength={1024} disabled={busy}/></label>
    </div>
    <label className="flex items-start gap-2"><input type="checkbox" name="consent" required disabled={busy} className="mt-1 accent-accent"/>
      {t('Allow Solum to check this server and list my pages. Pages I save and words I search here go to the server and its embedding model.')}</label>
    <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>setOpen(false)}>{t('Cancel')}</button>
      <button className="btn primary" disabled={busy}>{t('Connect {name}',{name:service.name})}</button></div>
  </form>
}

/** Setup and Settings already list registered systems separately. */
export function MemoryServices({memoryStatuses,...props}:Props & Pick<Bootstrap,'memoryStatuses'>) {
  const {t}=useI18n()
  return <>{memoryServices.filter(service=>!memoryStatuses.some(status=>status.kind===service.kind)).map(service=>
    <article key={service.kind} className="card flex flex-wrap items-center gap-3" aria-label={service.name}>
      <service.Icon className="text-accent shrink-0"/>
      <div className="min-w-0 flex-1"><h3>{service.name}</h3><p className="muted">{t(service.description)}</p></div>
      <MemoryServiceAction service={service} {...props}/>
    </article>)}</>
}
