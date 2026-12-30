import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { sidebarPresetOf, type SidebarPresetsState } from '../sidebarPresets'
import type { LayoutPresetId } from '../../../../packages/core/src/settings/layoutPresets'

/** Actual built-in presets. The separate full layout editor/import/export is not exposed until its targets work. */
export function SidebarPresetSettings({sidebar}:{sidebar:SidebarPresetsState}) {
  const {t}=useI18n(), [choice,setChoice]=useState<LayoutPresetId>(), [confirm,setConfirm]=useState(false)
  const confirmation=useRef<HTMLButtonElement>(null), trigger=useRef<HTMLButtonElement>(null)
  const current=sidebarPresetOf(sidebar.layout), options=['default','minimal','focus'] as const
  const label=(preset:LayoutPresetId|'custom')=>t(preset==='default'?'Default':preset==='minimal'?'Minimal sidebar':preset==='focus'?'Focused sidebar':'Custom sidebar')
  useEffect(()=>{setChoice(undefined);setConfirm(false)},[current,sidebar.status])
  useEffect(()=>{if(confirm)confirmation.current?.focus()},[confirm])
  const cancel=()=>{setConfirm(false);trigger.current?.focus()}
  const busy=sidebar.status==='loading'||sidebar.status==='saving'
  return <section aria-label={t('Sidebar layout presets')} aria-busy={busy} className="space-y-2">
    <h3 className="font-medium">{t('Sidebar layout presets')}</h3>
    {sidebar.status==='unverified'?<div className="space-y-2"><p role="alert" className="muted">{t('The sidebar layout could not be verified. Refresh before changing it.')}</p><button type="button" className="btn" onClick={()=>void sidebar.reload()}>{t('Refresh')}</button></div>:<>
      {busy?<p role="status" className="muted">{t(sidebar.status==='saving'?'Saving…':'Loading…')}</p>:<p role="status" className="muted">{t('Current sidebar layout: {layout}',{layout:label(current)})}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <select className="field" aria-label={t('Sidebar layout presets')} disabled={busy||confirm} value={choice??current} onChange={e=>setChoice(e.currentTarget.value as LayoutPresetId)}>
          {current==='custom'&&<option value="custom" disabled>{label(current)}</option>}
          {options.map(preset=><option key={preset} value={preset}>{label(preset)}</option>)}
        </select>
        <button type="button" className="btn" ref={trigger} disabled={busy||confirm||!choice||choice===current} onClick={()=>setConfirm(true)}>{t('Apply sidebar layout')}</button>
      </div>
      <p className="muted">{t('Minimal keeps Home, Connections and Security. Focused also shows everyday pages. Settings and usage remain in the footer.')}</p>
      {confirm&&choice&&<div role="group" aria-label={t('Confirm sidebar layout')} className="card space-y-2" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();cancel()}}}>
        <p>{t('Replace the current sidebar layout with {layout}?',{layout:label(choice)})}</p>
        <div className="flex flex-wrap gap-2"><button type="button" className="btn primary" ref={confirmation} onClick={()=>{setConfirm(false);void sidebar.apply(choice)}}>{t('Confirm sidebar layout')}</button><button type="button" className="btn" onClick={cancel}>{t('Cancel')}</button></div>
      </div>}
    </>}
  </section>
}
