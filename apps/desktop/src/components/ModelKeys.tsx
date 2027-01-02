import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { API_BILLING_TERMS, API_BILLING_TEXT, API_KEY_NAME_MAX, API_VENDORS, apiChoice, apiKeyLabel, type ApiKeyInfo } from '../../../../packages/core/src/models/apiVendors'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { Group } from './settingsParts'
import { StatusPill, errorMessage, stamp, useAction } from './ui'

/** What Setup does with a company: it goes on with one model of it. */
interface ForSetup {
  model:string; pick:(id:string)=>void
  /** A key that is typed and not saved yet, or is being saved or checked. */
  pending:(what?:'typed'|'busy')=>void
}
const CHECKING = 'Checking reads the list of models that your key can use. It asks no model and costs nothing.'

/** With `added`, for one more key, which needs a name to tell it from the others. With `typing`, saving also checks the key. */
function KeyForm({info,added,typing,save,close,busy}:{info:ApiKeyInfo;added?:boolean;typing?:(typed:boolean)=>void;save:(key:string,name:string)=>void;close:()=>void;busy:boolean}) {
  const {t} = useI18n(), {name,keys} = API_VENDORS[info.vendor], [called,setCalled] = useState(''), [key,setKey] = useState(''), [agreed,setAgreed] = useState(false)
  return <form className="space-y-3" aria-label={t('Your key for {name}',{name})} onSubmit={event=>{ event.preventDefault();save(key,called.trim()) }}>
    {added && <label className="block space-y-1"><span>{t('Name of the key')}</span>
      <input className="field" autoFocus required maxLength={API_KEY_NAME_MAX} value={called} disabled={busy} placeholder={t('Such as “Work”')} onChange={event=>setCalled(event.target.value)}/></label>}
    <p><a className="inline-flex items-center gap-1 text-accent hover:underline" href={keys} target="_blank" rel="noreferrer">{t('Make a key at {name}',{name})}<ExternalLink/></a></p>
    <label className="block space-y-1"><span>{t('Your key for {name}',{name})}</span>
      <input className="field" autoFocus={!added} required type="password" autoComplete="off" spellCheck={false} value={key} disabled={busy} onChange={event=>{ setKey(event.target.value);typing?.(!!event.target.value.trim()) }}/></label>
    <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={agreed} disabled={busy} onChange={event=>setAgreed(event.target.checked)}/><span>{t(API_BILLING_TEXT,{name})}</span></label>
    {info.vendor==='gemini-api' && <p className="muted">{t('Without billing switched on for your project there, Google may use what you send to improve its products.')}</p>}
    {typing && <p className="muted">{t(CHECKING)}</p>}
    <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button>
      <button className="btn" disabled={busy||!agreed||!key.trim()||!!added&&!called.trim()}>{t(typing?'Save and check the key':'Save the key')}</button></div>
  </form>
}

function Company({info,changed,setup}:{info:ApiKeyInfo;changed:(keys:ApiKeyInfo[])=>void|Promise<void>;setup?:ForSetup}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction(), {vendor,slot,models,chosen,hasKey,ready,checkedAt} = info, name = apiKeyLabel(info)
  const [open,setOpen] = useState<'key'|'add'|'remove'|undefined>(setup&&!hasKey?'key':undefined), [typed,setTyped] = useState(false)
  const act = (what:string,call:()=>Promise<ApiKeyInfo[]>) => run(what,async()=>{ await changed(await call());setOpen(undefined);setTyped(false) })
  const check = () => act('check',()=>api.checkModelKey(slot)), save = (key:string) => act('save',()=>api.saveModelKey(slot,key,API_BILLING_TERMS))
  const pending = setup?.pending, waits = busy?'busy':typed?'typed':undefined
  useEffect(()=>{ pending?.(waits);return ()=>pending?.() },[pending,waits])
  /** The one that Setup has added here. Another choice takes its place, and one that was there before stays. */
  const mine = useRef<string>(undefined), picked = setup?.model.startsWith(slot+'/')?setup.model.slice(slot.length+1):''
  const start = (id:string) => {
    const others = chosen.filter(one=>one!==mine.current)
    void act('choose',()=>api.chooseKeyModels(slot,[...others,id])).then(done=>{ if (!done) return;mine.current = others.includes(id)?undefined:id;setup!.pick(`${slot}/${id}`) })
  }
  // One that the company lists no more stays in sight, or nobody could take it out.
  const all = [...models,...chosen.filter(id=>!models.some(model=>model.id===id)).map(id=>({id,name:t('{name}: not offered any more',{name:id})}))]
  return <article className="settings-list space-y-3" aria-label={name}>
    <div className="settings-list-head"><h4>{name}</h4>
      <StatusPill tone={ready&&checkedAt?'success':'neutral'}>{t(!hasKey?'No key':!ready?'Your yes is needed again':checkedAt?'Key checked':'Key not checked yet')}</StatusPill>
      <span className="ml-auto flex gap-2 flex-wrap">
        {ready && <button type="button" className="btn" disabled={!!busy} aria-label={t('Check the key for {name}',{name})} onClick={()=>void check()}>{t(busy==='check'?'Checking':'Check the key')}</button>}
        {!open && <button type="button" className="btn" disabled={!!busy} aria-label={t(hasKey?'Replace the key for {name}':'Add a key for {name}',{name})} onClick={()=>setOpen('key')}>{t(hasKey?'Replace':'Add a key')}</button>}
        {!open && !setup && hasKey && slot===vendor && <button type="button" className="btn" disabled={!!busy} aria-label={t('Add another key for {name}',{name})} onClick={()=>setOpen('add')}>{t('Add another')}</button>}
        {!open && hasKey && <button type="button" className="btn" disabled={!!busy} aria-label={t('Remove the key for {name}',{name})} onClick={()=>setOpen('remove')}>{t('Remove')}</button>}
      </span></div>
    {open==='key' && <KeyForm info={info} busy={!!busy} close={()=>{ setOpen(undefined);setTyped(false) }} typing={setup&&setTyped} save={key=>void save(key).then(saved=>{ if (saved&&setup) void check() })}/>}
    {open==='add' && <KeyForm info={info} added busy={!!busy} close={()=>setOpen(undefined)} save={(key,called)=>void act('add',()=>api.addModelKey(vendor,called,key,API_BILLING_TERMS))}/>}
    {open==='remove' && <div role="group" aria-label={t('Remove the key for {name}',{name})} className="space-y-2"><p>{t('Solum forgets this key and stops what uses it now. The key itself stays valid until you delete it at {name}.',{name})}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setOpen(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn danger" disabled={!!busy} onClick={()=>void act('remove',()=>api.removeModelKey(slot))}>{t('Remove the key')}</button></div></div>}
    {ready && !checkedAt && !open && <p className="muted">{t(CHECKING)}</p>}
    {setup && ready && checkedAt && !open && (models.length ? <label className="block space-y-1"><span>{t('Model to start with')}</span>
      <select className="field" value={picked} disabled={!!busy} onChange={event=>{ if (event.target.value) start(event.target.value) }}>
        <option value="" disabled>{t('Choose a model')}</option>{models.map(model=><option key={model.id} value={model.id}>{model.name??model.id}</option>)}</select></label>
      : <p role="status">{t('{name} lists no model for this key that writes text.',{name})}</p>)}
    {!setup && ready && checkedAt && <fieldset className="space-y-1" disabled={!!busy}><legend className="mb-1">{t('Models of {name} to have in Solum',{name})}</legend>
      <div className="max-h-60 overflow-auto space-y-1">{all.map(model=><label key={model.id} className="flex items-center gap-2"><input type="checkbox" checked={chosen.includes(model.id)}
        onChange={event=>void act('choose',()=>api.chooseKeyModels(slot,event.target.checked?[...chosen,model.id]:chosen.filter(id=>id!==model.id)))}/><span className="break-words min-w-0">{model.name??model.id}</span></label>)}</div>
      {!all.length && <p className="muted">{t('{name} lists no model for this key that writes text.',{name})}</p>}
      <p className="muted">{t('List read {time}',{time:stamp(checkedAt,locale)})}</p></fieldset>}
    {error && <p role="alert">{error}</p>}
  </article>
}

/** The user's own keys, as solumd says that they are. */
export function useModelKeys() {
  const api = useApi(), [keys,setKeys] = useState<ApiKeyInfo[]>(), [error,setError] = useState('')
  useEffect(()=>{
    let here = true
    void api.modelKeys().then(found=>{ if (here) setKeys(found) },failure=>{ if (here) setError(errorMessage(failure)) })
    return ()=>{ here = false }
  },[api])
  return {keys,setKeys,error}
}

/** The second way to a model beside the programs: the official API of its company, with a key of the user's own. */
export function ModelKeys({changed}:{changed?:()=>void|Promise<void>}) {
  const {t} = useI18n(), {keys,setKeys,error} = useModelKeys()
  return <Group title={t('Your own API keys')} hint={t('Only if you have an account for developers at one of these companies: you need none for the programs above. A key stays in the secure storage of this computer and goes only to its own company. Solum chooses such a model by itself only when you add it under “Programs that Solum may choose”. Most of these companies do not report what an answer has cost, so the monthly budget in dollars does not see it. Set a limit in tokens below, and a spending limit at the company.')}>
    {keys?.map(info=><Company key={info.slot} info={info} changed={next=>{ setKeys(next);void changed?.() }}/>)}
    {error && <p role="alert">{error}</p>}
  </Group>
}

/** The same in Setup, for one company at a time, and Setup goes on with a model of it. */
export function SetupKey({model,pick,gone,pending,changed}:ForSetup & {gone:()=>void;changed:()=>unknown}) {
  const {t} = useI18n(), {keys,setKeys,error} = useModelKeys(), [slot,setSlot] = useState(''), [waits,setWaits] = useState<'typed'|'busy'>(), info = keys?.find(one=>one.slot===slot)
  const now = useRef(model);now.current = model
  useEffect(()=>pending(waits),[pending,waits])
  const next = async (all:ApiKeyInfo[]) => {
    setKeys(all);await changed()
    // Without its key, or with another one, Setup cannot go on with it.
    const of = apiChoice(now.current)
    if (of&&!all.some(one=>one.slot===of.slot&&one.ready&&one.chosen.includes(of.model))) gone()
  }
  return <div className="space-y-3">
    <p className="muted">{t('For somebody with an account for developers at one of these companies. The company bills you for each use. The key stays in the secure storage of this computer and goes only to its own company.')}</p>
    {keys && <label className="block space-y-1"><span>{t('Company of the key')}</span>
      <select className="field" value={slot} disabled={!!waits} onChange={event=>setSlot(event.target.value)}><option value="" disabled>{t('Choose a company')}</option>{keys.map(one=><option key={one.slot} value={one.slot}>{apiKeyLabel(one)}</option>)}</select></label>}
    {info && <Company key={slot} info={info} changed={next} setup={{model,pick,pending:setWaits}}/>}
    {error && <p role="alert">{error}</p>}
  </div>
}
