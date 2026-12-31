import { useCallback, useEffect, useRef, useState } from 'react'
import { Smartphone } from 'lucide-react'
import type { DevicesState, HomeNetworkShown } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { QrPicture } from './QrPicture'
import { CopyText, StatusPill, Toggle, errorMessage, stamp, useAction } from './ui'

type Right = DevicesState['devices'][number]['may'][number]
export const RIGHTS = { note:'Write quick notes', today:'See the tasks and events that are due today or overdue', done:'Check off tasks that are due today or overdue',
  ahead:'See the titles and times of the tasks and events of the next two weeks', files:'Send photos, spoken notes and files',
  chat:'Ask your AI through this computer and answer its questions. That uses up your plans, and it can do what a chat in the app can do.',
  records:'Read the records that you choose for it', change:'Change what is written in the records that it may read' } as const satisfies Record<Right,MessageKey>
const ORDER = Object.keys(RIGHTS) as Right[]
type Reads = DevicesState['devices'][number]['reads']
const KINDS = { task:'Tasks', event:'Events', note:'Notes', project:'Projects', artifact:'Artifacts', meeting:'Meetings', mail:'Also what came from mail and messages', capture:'Screen captures' } as const satisfies Record<Reads['kinds'][number],MessageKey>
const KIND_ORDER = Object.keys(KINDS) as Reads['kinds']
const LOOK_MS = 3_000
/** Funnel, the public way of Tailscale, cannot use this port. */
const OUTSIDE = 9443
const serve = (port:number) => `tailscale serve --bg --https=${OUTSIDE} http://127.0.0.1:${port}`

/** Which records a device may read: each kind by itself, and only certain tags when the user wants that. */
function DeviceReads({name,reads,busy,save}:{name:string;reads:Reads;busy:boolean;save:(reads:Reads)=>Promise<boolean>}) {
  const {t} = useI18n(), {kinds,tags} = reads, [text,setText] = useState<string>(), given = text ?? tags?.join(', ') ?? ''
  const row = (what:MessageKey,on:boolean,change:(on:boolean)=>void) => <li key={what} className="flex items-center gap-3"><Toggle label={t('{name} may read: {what}',{name,what:t(what)})} checked={on} disabled={busy} onChange={change}/><span>{t(what)}</span></li>
  return <div role="group" aria-label={t('What {name} may read',{name})} className="space-y-2">
    <h4>{t('What {name} may read',{name})}</h4>
    <ul className="space-y-2">{KIND_ORDER.map(kind=>row(KINDS[kind],kinds.includes(kind),on=>void save({kinds:KIND_ORDER.filter(one=>one===kind?on:kinds.includes(one)),tags})))}
      {row('Only with certain tags',tags!==null,on=>void save({kinds,tags:on?[]:null}))}</ul>
    {tags && <form className="space-y-2" onSubmit={e=>{ e.preventDefault();void save({kinds,tags:given.split(',').map(tag=>tag.trim()).filter(Boolean)}).then(done=>{ if (done) setText(undefined) }) }}>
      <label className="block space-y-1"><span>{t('Tags')}</span>
        <span className="flex gap-2"><input className="field" placeholder={t('Separate with commas')} value={given} disabled={busy} onChange={e=>setText(e.target.value)}/>
          <button className="btn" aria-label={`${t('Save')}: ${t('Tags')}`} disabled={busy||given===tags.join(', ')}>{t('Save')}</button></span></label></form>}
    {(!kinds.some(kind=>kind!=='mail')||tags?.length===0) && <p className="muted">{t('It can read nothing yet.')}</p>}
  </div>
}

/** The way in from the network at home. A yes is for the network that is shown, and in another one it is asked for again. */
function HomeWay({home,busy,look,letIn,close}:{home:DevicesState['door']['home'];busy:boolean;look:()=>Promise<HomeNetworkShown[]|undefined>;letIn:(network:string)=>Promise<boolean>;close:()=>void}) {
  const {t,locale} = useI18n(), [found,setFound] = useState<HomeNetworkShown[]>(), here = home&&!home.open&&!home.problem ? home.networks.filter(({yes})=>!yes) : home ? [] : found??[]
  const name = t('In my home network, without Tailscale')
  return <div className="space-y-2">
    <div className="flex items-center gap-3"><Toggle label={name} checked={!!home} disabled={busy} onChange={on=>{ setFound(undefined);if (on) void look().then(setFound); else close() }}/><span>{name}</span></div>
    <p className="muted">{t('Everybody in this network can reach the door, and nobody comes in without your yes.')}</p>
    {home?.open && <p role="status">{t('Open at {addresses}',{addresses:home.at.join(', ')})}</p>}
    {home?.problem && <p role="alert">{errorText(home.problem.error,home.problem.text,locale)}</p>}
    {(home ? !home.open&&!home.problem&&!home.networks.length : found?.length===0) && <p role="status">{t('Solum finds no home network now, so this way is closed.')}</p>}
    {here.map(({id,subnet,router,sure})=><div key={id} role="group" aria-label={t('Network {subnet}, router {router}',{subnet,router})} className="warning rounded-lg p-3 space-y-2">
      {home && <p>{t('Solum does not know this network, so this way is closed here.')}</p>}
      <p className="break-words"><strong>{t('Network {subnet}, router {router}',{subnet,router})}</strong></p>
      <p>{t('Your yes counts only for this network. Say it only where you trust the network. In every other one this way is closed until you say yes there too.')}</p>
      {!sure && <p>{t('Solum cannot tell this router from another one now. In a network with the same numbers this way would be open too.')}</p>}
      <p>{t('Your system may ask whether Solum or node may take connections. Allow it.')}</p>
      <div className="actions">{!home && <button type="button" className="btn" disabled={busy} onClick={()=>setFound(undefined)}>{t('Cancel')}</button>}
        <button type="button" className="btn primary" disabled={busy} onClick={()=>void letIn(id).then(done=>{ if (done) setFound(undefined) })}>{t('Let them in from here')}</button></div></div>)}
  </div>
}

/** The way in for the user's own devices: the door, a code for pairing, who waits for a yes, and who has one. */
export function PairedDevices() {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [state,setState] = useState<DevicesState>(), [lost,setLost] = useState('')
  const [asking,setAsking] = useState(false), [port,setPort] = useState(''), [address,setAddress] = useState<string>(), [most,setMost] = useState<string>()
  /** Only here, and only while it is good. */
  const [code,setCode] = useState<{text:string;until?:string}>()
  /** Once it is used, over or replaced, it is not kept either. */
  const good = !!code?.until && code.until===state?.codeUntil
  useEffect(()=>{
    if (!code) return
    const left = good ? Date.parse(code.until!)-Date.now() : 0
    if (!(left>0)) { setCode(undefined);return }
    // Also when solumd does not answer, and so cannot say that the time is over.
    const timer = setTimeout(()=>setCode(undefined),left)
    return ()=>clearTimeout(timer)
  },[code,good])
  /** What is switched off in a question, by its id and the right. All is on until then. */
  const [off,setOff] = useState<ReadonlySet<string>>(new Set())
  /** What the user has done last wins over a look that was on its way. */
  const turn = useRef(0)
  const shown = useCallback((next:DevicesState) => { turn.current++;setState(next);setLost('') },[])
  useEffect(()=>{
    let here = true
    const look = () => {
      if (document.hidden) return
      const mine = ++turn.current
      api.devices().then(next=>{ if (here && turn.current===mine) { setState(next);setLost('') } },failure=>{ if (here && turn.current===mine) setLost(errorMessage(failure)) })
    }
    look()
    const timer = setInterval(look,LOOK_MS)
    document.addEventListener('visibilitychange',look)
    return ()=>{ here = false;clearInterval(timer);document.removeEventListener('visibilitychange',look) }
  },[api])
  const act = (work:()=>Promise<DevicesState>) => run('devices',async()=>shown(await work()))
  if (!state) return lost ? <p role="alert">{lost}</p> : null
  const {door,waiting,wishes,devices} = state, given = address ?? door.address, daily = most ?? String(door.questions), may = (rights:Right[]) => rights.map(right=>t(RIGHTS[right])).join(' · ')
  const chosen = (question:string,rights:Right[]) => rights.filter(right=>!off.has(question+' '+right))
  const question = (id:string,name:string,rights:Right[]) => <ul className="space-y-2">{rights.map(right=>{ const key = id+' '+right;return <li key={right} className="flex items-center gap-3">
    <Toggle label={t('{name} may: {what}',{name,what:t(RIGHTS[right])})} checked={!off.has(key)} disabled={!!busy} onChange={on=>setOff(now=>{ const next = new Set(now);if (on) next.delete(key); else next.add(key);return next })}/><span>{t(RIGHTS[right])}</span></li> })}</ul>
  return <section className="space-y-3">
    <h2>{t('Your phone and other devices')}</h2>
    <article className="card space-y-3" aria-label={t('Your phone and other devices')}>
      <div className="flex items-center gap-2 flex-wrap"><Smartphone className="text-accent"/><h3>{t('Paired devices')}</h3>
        <span className="ml-auto flex items-center gap-2"><StatusPill tone={door.open?'success':door.enabled?'destructive':'neutral'}>{t(door.open?'Devices are let in':door.enabled?'Could not be opened':'No device is let in')}</StatusPill>
          <Toggle label={t('Let devices in')} checked={door.enabled} disabled={!!busy} onChange={on=>{ setPort(String(door.port));setAsking(on);if (!on) void act(()=>api.changeDevices({enabled:false})) }}/></span></div>
      <p>{t('The Solum app for phones is in no store yet. Who builds it can use it now, and a program of your own can come in the same way.')}</p>
      {(lost||error) && <p role="alert">{error||lost}</p>}
      {door.problem && <p role="alert">{errorText(door.problem.error,door.problem.text,locale)}</p>}
      {asking && !door.enabled && <form role="group" aria-label={t('Let devices in?')} className="warning rounded-lg p-3 space-y-2" onSubmit={e=>{ e.preventDefault();void act(()=>api.changeDevices({enabled:true,port:Number(port)})).then(done=>{ if (done) setAsking(false) }) }}>
        <p>{t('Solum then takes requests on another port of this computer. A device can do nothing there until you have said yes to it, and then only what you have allowed, such as to write a quick note or to check off a task. Nothing else of Solum is on that port.')}</p>
        <p>{t('Only programs on this computer reach the port until you lead an address there yourself.')}</p>
        <label className="block space-y-1"><span>{t('Port on this computer')}</span><input className="field" autoFocus inputMode="numeric" required pattern="[0-9]{4,5}" value={port} disabled={!!busy} onChange={e=>setPort(e.target.value)}/></label>
        <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setAsking(false)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy||!/^\d{4,5}$/.test(port)}>{t('Let devices in')}</button></div>
      </form>}
      {door.enabled && <>
        <HomeWay home={door.home} busy={!!busy} look={async()=>{ let found:HomeNetworkShown[]|undefined;await run('devices',async()=>{ found = await api.homeNetworks() });return found }} letIn={network=>act(()=>api.letHomeIn(network))} close={()=>void act(()=>api.closeHome())}/>
        <form className="space-y-2" onSubmit={e=>{ e.preventDefault();void act(()=>api.changeDevices({address:given.trim()})).then(done=>{ if (done) setAddress(undefined) }) }}>
          <p>{t('Lead a private https address to this port, one that only your own devices reach. With Tailscale, this command does it. Never use a public address or Tailscale Funnel for it.')}</p>
          <CopyText text={serve(door.port)}/>
          <label className="block space-y-1"><span>{t('Address of this computer for your devices')}</span>
            <span className="flex gap-2"><input className="field" type="url" spellCheck={false} placeholder={`https://my-mac.tail1234.ts.net:${OUTSIDE}`} value={given} disabled={!!busy} onChange={e=>setAddress(e.target.value)}/>
              <button className="btn" disabled={!!busy||given.trim()===door.address}>{t('Save')}</button></span></label>
        </form>
        <form className="space-y-2" onSubmit={e=>{ e.preventDefault();void act(()=>api.changeDevices({questions:Number(daily)})).then(done=>{ if (done) setMost(undefined) }) }}>
          <label className="block space-y-1"><span>{t('Questions a day from your devices')}</span>
            <span className="flex gap-2"><input className="field" type="number" min={1} max={1000} required value={daily} disabled={!!busy} onChange={e=>setMost(e.target.value)}/>
              <button className="btn" aria-label={`${t('Save')}: ${t('Questions a day from your devices')}`} disabled={!!busy||!daily||Number(daily)===door.questions}>{t('Save')}</button></span></label>
          <p className="muted">{t('In the last 24 hours: {count}. Each one uses up your plans.',{count:door.asked})}</p>
        </form>
        {door.keepsAwake!==undefined && <div className="space-y-1">
          <div className="flex items-center gap-3"><Toggle label={t('Keep this computer awake while devices are let in')} checked={door.awake} disabled={!!busy} onChange={awake=>void act(()=>api.changeDevices({awake}))}/><span>{t('Keep this computer awake while devices are let in')}</span></div>
          <p className="muted" role="status">{t(door.keepsAwake?'Solum keeps this computer awake now, as long as it is on power.':'Only while it is on power. With the lid closed, and when you choose Sleep, it still falls asleep.')}</p></div>}
        <div><button className="btn primary" disabled={!!busy||!door.open||!(door.address||door.home?.open)} onClick={()=>void run('devices',async()=>{ const next = await api.newDeviceCode();shown(next);setCode({text:next.code,until:next.codeUntil}) })}>{t('Pair a device')}</button></div>
        {code && good && <div role="group" aria-label={t('Code for pairing')} className="warning rounded-lg p-3 space-y-2">
          <p>{t('Put this code into the device. It is good once, until {time}. Whoever has it can ask to be let in, and you still have to say yes here.',{time:stamp(code.until!,locale)})}</p>
          <p>{t('Scan the picture, or copy the text.')}</p>
          <QrPicture text={code.text} label={t('QR code for pairing')}/>
          <CopyText text={code.text}/></div>}
      </>}
      <div aria-live="polite" className="space-y-3">{waiting.map(({id,name,check,may:wants})=><div key={id} role="group" aria-label={t('{name} wants to be let in',{name})} className="warning rounded-lg p-3 space-y-2">
        <h4 className="break-words">{t('{name} wants to be let in',{name})}</h4>
        <p>{t('Does the device show this number? If not, or if you do not know the device, say no.')} <strong className="text-lg tabular-nums">{check}</strong></p>
        <p>{t('It could then do this. Switch off what it should not do.')}</p>
        {question(id,name,wants)}
        <div className="actions"><button className="btn" disabled={!!busy} aria-label={t('No, not {name}',{name})} onClick={()=>void act(()=>api.refuseDevice(id))}>{t('No')}</button>
          <button className="btn primary" disabled={!!busy||!chosen(id,wants).length} aria-label={t('Yes, let {name} in',{name})} onClick={()=>void act(()=>api.allowDevice(id,chosen(id,wants)))}>{t('Yes, let it in')}</button></div></div>)}
        {wishes.map(({id,name,may:has,more})=><div key={id} role="group" aria-label={t('{name} wants to do more',{name})} className="warning rounded-lg p-3 space-y-2">
          <h4 className="break-words">{t('{name} wants to do more',{name})}</h4>
          <p>{has.length?t('It may already: {what}',{what:may(has)}):t('It may do nothing now.')}</p>
          <p>{t('It could then do this. Switch off what it should not do.')}</p>
          {question(id,name,more)}
          <div className="actions"><button className="btn" disabled={!!busy} aria-label={t('No, nothing more for {name}',{name})} onClick={()=>void act(()=>api.refuseDeviceWish(id))}>{t('No')}</button>
            <button className="btn primary" disabled={!!busy||!chosen(id,more).length} aria-label={t('Yes, allow it for {name}',{name})} onClick={()=>void act(()=>api.allowDeviceWish(id,chosen(id,more)))}>{t('Yes, allow it')}</button></div></div>)}</div>
      {devices.length ? <ul className="divide-y" aria-label={t('Paired devices')}>{devices.map(({id,name,may:rights,mayNot,since,reads,pairedAt,lastSeenAt})=><li key={id} className="py-3 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-64 space-y-1"><strong className="break-words">{name}</strong>
          <ul className="space-y-2">{ORDER.filter(right=>rights.includes(right)||mayNot.includes(right)).map(right=><li key={right} className="flex items-center gap-3">
            <Toggle label={t('{name} may: {what}',{name,what:t(RIGHTS[right])})} checked={rights.includes(right)} disabled={!!busy} onChange={on=>void act(()=>api.setDeviceRight(id,right,on))}/>
            <span>{t(RIGHTS[right])}{since[right] && <span className="muted"> · {t('Since {time}',{time:stamp(since[right],locale)})}</span>}</span></li>)}</ul>
          {rights.includes('records') && <DeviceReads name={name} reads={reads} busy={!!busy} save={next=>act(()=>api.setDeviceReads(id,next))}/>}
          <p className="muted">{t('Paired: {time}',{time:stamp(pairedAt,locale)})} · {lastSeenAt?t('Last used: {time}',{time:stamp(lastSeenAt,locale)}):t('Not used yet')}</p></div>
        <button className="btn" disabled={!!busy} aria-label={t('End {name}',{name})} title={t('It is cut off at once. To come in again, it has to be paired anew.')} onClick={()=>void act(()=>api.endDevice(id))}>{t('End')}</button></li>)}</ul>
        : <p className="muted">{t('No device is paired.')}</p>}
    </article>
  </section>
}
