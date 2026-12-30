import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { API_BILLING_TERMS, API_BILLING_TEXT, API_KEY_NAME_MAX, API_VENDORS, apiKeyLabel, type ApiKeyInfo } from '../../../../packages/core/src/models/apiVendors'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { Group } from './settingsParts'
import { StatusPill, errorMessage, stamp, useAction } from './ui'

/** With `added`, for one more key, which needs a name to tell it from the others. */
function KeyForm({info,added,save,close,busy}:{info:ApiKeyInfo;added?:boolean;save:(key:string,name:string)=>void;close:()=>void;busy:boolean}) {
  const {t} = useI18n(), {name,keys} = API_VENDORS[info.vendor], [called,setCalled] = useState(''), [key,setKey] = useState(''), [agreed,setAgreed] = useState(false)
  return <form className="space-y-3" aria-label={t('Your key for {name}',{name})} onSubmit={event=>{ event.preventDefault();save(key,called.trim()) }}>
    {added && <label className="block space-y-1"><span>{t('Name of the key')}</span>
      <input className="field" autoFocus required maxLength={API_KEY_NAME_MAX} value={called} disabled={busy} placeholder={t('Such as “Work”')} onChange={event=>setCalled(event.target.value)}/></label>}
    <p><a className="inline-flex items-center gap-1 text-accent hover:underline" href={keys} target="_blank" rel="noreferrer">{t('Make a key at {name}',{name})}<ExternalLink/></a></p>
    <label className="block space-y-1"><span>{t('Your key for {name}',{name})}</span>
      <input className="field" autoFocus={!added} required type="password" autoComplete="off" spellCheck={false} value={key} disabled={busy} onChange={event=>setKey(event.target.value)}/></label>
    <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={agreed} disabled={busy} onChange={event=>setAgreed(event.target.checked)}/><span>{t(API_BILLING_TEXT,{name})}</span></label>
    {info.vendor==='gemini-api' && <p className="muted">{t('Without billing switched on for your project there, Google may use what you send to improve its products.')}</p>}
    <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button>
      <button className="btn" disabled={busy||!agreed||!key.trim()||!!added&&!called.trim()}>{t('Save the key')}</button></div>
  </form>
}

function Company({info,changed}:{info:ApiKeyInfo;changed:(keys:ApiKeyInfo[])=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction(), {vendor,slot,models,chosen,hasKey,ready,checkedAt} = info, name = apiKeyLabel(info)
  const [open,setOpen] = useState<'key'|'add'|'remove'>()
  const act = (what:string,call:()=>Promise<ApiKeyInfo[]>) => run(what,async()=>{ changed(await call());setOpen(undefined) })
  // One that the company lists no more stays in sight, or nobody could take it out.
  const all = [...models,...chosen.filter(id=>!models.some(model=>model.id===id)).map(id=>({id,name:t('{name}: not offered any more',{name:id})}))]
  return <article className="settings-list space-y-3" aria-label={name}>
    <div className="flex items-center gap-2 flex-wrap"><h4>{name}</h4>
      <StatusPill tone={ready&&checkedAt?'success':'neutral'}>{t(!hasKey?'No key':!ready?'Your yes is needed again':checkedAt?'Key checked':'Key not checked yet')}</StatusPill>
      <span className="ml-auto flex gap-2 flex-wrap">
        {ready && <button type="button" className="btn" disabled={!!busy} aria-label={t('Check the key for {name}',{name})} onClick={()=>void act('check',()=>api.checkModelKey(slot))}>{t(busy==='check'?'Checking':'Check the key')}</button>}
        {!open && <button type="button" className="btn" disabled={!!busy} aria-label={t(hasKey?'Replace the key for {name}':'Add a key for {name}',{name})} onClick={()=>setOpen('key')}>{t(hasKey?'Replace':'Add a key')}</button>}
        {!open && hasKey && slot===vendor && <button type="button" className="btn" disabled={!!busy} aria-label={t('Add another key for {name}',{name})} onClick={()=>setOpen('add')}>{t('Add another')}</button>}
        {!open && hasKey && <button type="button" className="btn" disabled={!!busy} aria-label={t('Remove the key for {name}',{name})} onClick={()=>setOpen('remove')}>{t('Remove')}</button>}
      </span></div>
    {open==='key' && <KeyForm info={info} busy={!!busy} close={()=>setOpen(undefined)} save={key=>void act('save',()=>api.saveModelKey(slot,key,API_BILLING_TERMS))}/>}
    {open==='add' && <KeyForm info={info} added busy={!!busy} close={()=>setOpen(undefined)} save={(key,called)=>void act('add',()=>api.addModelKey(vendor,called,key,API_BILLING_TERMS))}/>}
    {open==='remove' && <div role="group" aria-label={t('Remove the key for {name}',{name})} className="space-y-2"><p>{t('Solum forgets this key and stops what uses it now. The key itself stays valid until you delete it at {name}.',{name})}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setOpen(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn danger" disabled={!!busy} onClick={()=>void act('remove',()=>api.removeModelKey(slot))}>{t('Remove the key')}</button></div></div>}
    {ready && !checkedAt && !open && <p className="muted">{t('Checking reads the list of models that your key can use. It asks no model and costs nothing.')}</p>}
    {ready && checkedAt && <fieldset className="space-y-1" disabled={!!busy}><legend className="mb-1">{t('Models of {name} to have in Solum',{name})}</legend>
      <div className="max-h-60 overflow-auto space-y-1">{all.map(model=><label key={model.id} className="flex items-center gap-2"><input type="checkbox" checked={chosen.includes(model.id)}
        onChange={event=>void act('choose',()=>api.chooseKeyModels(slot,event.target.checked?[...chosen,model.id]:chosen.filter(id=>id!==model.id)))}/><span className="break-words min-w-0">{model.name??model.id}</span></label>)}</div>
      {!all.length && <p className="muted">{t('{name} lists no model for this key that writes text.',{name})}</p>}
      <p className="muted">{t('List read {time}',{time:stamp(checkedAt,locale)})}</p></fieldset>}
    {error && <p role="alert">{error}</p>}
  </article>
}

/** The second way to a model beside the programs: the official API of its company, with a key of the user's own. */
export function ModelKeys({changed}:{changed?:()=>void|Promise<void>}) {
  const api = useApi(), {t} = useI18n(), [keys,setKeys] = useState<ApiKeyInfo[]>(), [error,setError] = useState('')
  useEffect(()=>{
    let here = true
    void api.modelKeys().then(found=>{ if (here) setKeys(found) },failure=>{ if (here) setError(errorMessage(failure)) })
    return ()=>{ here = false }
  },[api])
  return <Group title={t('Your own API keys')} hint={t('Only if you have an account for developers at one of these companies: you need none for the programs above. A key stays in the secure storage of this computer and goes only to its own company. Auto uses such a model only when you put it in its list. Most of these companies do not report what an answer has cost, so the monthly budget in dollars does not see it. Set a limit in tokens below, and a spending limit at the company.')}>
    {keys?.map(info=><Company key={info.slot} info={info} changed={next=>{ setKeys(next);void changed?.() }}/>)}
    {error && <p role="alert">{error}</p>}
  </Group>
}
