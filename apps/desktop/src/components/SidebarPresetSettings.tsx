import { useEffect, useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import { saveFile } from '../desktopFiles'
import { useI18n } from '../i18n'
import { sidebarPresetOf, type SidebarPresetsState } from '../sidebarPresets'
import { LAYOUT_IMPORT_MAX_BYTES, validateLayoutImport, type LayoutPresetId } from '../../../../packages/core/src/settings/layoutPresets'
import type { SidebarLayout } from '../../../../packages/core/src/settings/sidebarLayout'
import { useApi } from '../workspace'
import { exportTextOf, readFileText } from './LayoutPresetsCard'
import { useFocusOn } from './settingsParts'
import { useAction } from './ui'

/** The native side saves only the names that it knows: valid_name in desktop_actions.rs. */
export const SIDEBAR_FILE = 'solum-sidebar-layout.json'

/** The built-in presets, and a layout from or to a file. SidebarEditor below them changes single items. */
export function SidebarPresetSettings({sidebar}:{sidebar:SidebarPresetsState}) {
  const {t}=useI18n(), api=useApi(), [choice,setChoice]=useState<LayoutPresetId>(), [confirm,setConfirm]=useState(false)
  /** What was read from a file, until it is confirmed. */
  const [file,setFile]=useState<{name:string;layout:SidebarLayout}>(), [note,setNote]=useState('')
  const moving=useAction(), focusOn=useFocusOn(), chooser=useRef<HTMLInputElement>(null)
  const confirmation=useRef<HTMLButtonElement>(null), trigger=useRef<HTMLButtonElement>(null)
  const current=sidebarPresetOf(sidebar.layout), options=['default','minimal','focus'] as const
  const label=(preset:LayoutPresetId|'custom')=>t(preset==='default'?'Default':preset==='minimal'?'Minimal sidebar':preset==='focus'?'Focused sidebar':'Custom sidebar')
  useEffect(()=>{setChoice(undefined);setConfirm(false);setFile(undefined)},[current,sidebar.status])
  useEffect(()=>{if(confirm||file)confirmation.current?.focus()},[confirm,file])
  const backToFile=()=>focusOn(()=>chooser.current?.disabled?undefined:chooser.current)
  const cancel=()=>{if(file){setFile(undefined);backToFile()}else{setConfirm(false);trigger.current?.focus()}}
  const busy=sidebar.status==='loading'||sidebar.status==='saving', off=busy||!!moving.busy
  const save=(trusted:boolean)=>{
    setNote('')
    void moving.run('export',async()=>{
      const text=exportTextOf(await api.exportSidebarLayout(),'sidebar')
      if(!text)throw new Error(t('The sidebar could not be exported.'))
      const saved=await saveFile(api,SIDEBAR_FILE,new Blob([text],{type:'application/json'}),trusted)
      if(saved)setNote(t('{name} should be in your downloads now.',{name:saved}))
    })
  }
  /** Read here first, so that a file of something else changes nothing. solumd reads it as strictly again. */
  const read=(chosen?:File)=>{
    setNote('')
    if(chosen)void moving.run('import',async()=>{
      try{
        if(chosen.size>LAYOUT_IMPORT_MAX_BYTES)throw new Error('too large')
        const layout=validateLayoutImport('sidebar',await readFileText(chosen))
        setFile({name:chosen.name,layout})
      }catch{backToFile();throw new Error(t('There is no sidebar layout in this file that Solum can use.'))}
    })
  }
  const confirmed=()=>{
    if(file){setFile(undefined);backToFile();void sidebar.importLayout(file.layout).then(saved=>{if(saved)setNote(t('Imported'))})}
    else if(choice){setConfirm(false);void sidebar.apply(choice)}
  }
  return <section aria-label={t('Sidebar layout presets')} aria-busy={busy} className="space-y-2">
    <h3 className="font-medium">{t('Sidebar layout presets')}</h3>
    {sidebar.status==='unverified'?<div className="space-y-2"><p role="alert" className="muted">{t('The sidebar layout could not be verified. Refresh before changing it.')}</p><button type="button" className="btn" onClick={()=>void sidebar.reload()}>{t('Refresh')}</button></div>:<>
      {busy?<p role="status" className="muted">{t(sidebar.status==='saving'?'Saving…':'Loading…')}</p>:<p role="status" className="muted">{t('Current sidebar layout: {layout}',{layout:label(current)})}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <select className="field" aria-label={t('Sidebar layout presets')} disabled={off||confirm||!!file} value={choice??current} onChange={e=>setChoice(e.currentTarget.value as LayoutPresetId)}>
          {current==='custom'&&<option value="custom" disabled>{label(current)}</option>}
          {options.map(preset=><option key={preset} value={preset}>{label(preset)}</option>)}
        </select>
        <button type="button" className="btn" ref={trigger} disabled={off||confirm||!!file||!choice||choice===current} onClick={()=>setConfirm(true)}>{t('Apply sidebar layout')}</button>
      </div>
      <p className="muted">{t('Minimal keeps Home, Connections and Security. Focused also shows everyday pages. Settings and usage remain in the footer.')}</p>
      {(file||(confirm&&choice))&&<div role="group" aria-label={t('Confirm sidebar layout')} className="card space-y-2" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancel()}}}>
        <p>{t('Replace the current sidebar layout with {layout}?',{layout:file?.name??label(choice!)})}</p>
        <div className="flex flex-wrap gap-2"><button type="button" className="btn primary" ref={confirmation} onClick={confirmed}>{t('Confirm sidebar layout')}</button><button type="button" className="btn" onClick={cancel}>{t('Cancel')}</button></div>
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" aria-label={t('Export the sidebar layout')} disabled={off} onClick={event=>{const button=event.currentTarget;focusOn(()=>button.disabled?undefined:button);save(event.nativeEvent.isTrusted)}}><Download/>{t('Export')}</button>
        <label className={'btn'+(off||confirm||file?' upload-disabled':'')}><Upload/>{t('Import')}<input ref={chooser} className="sr-only" type="file" accept=".json,application/json" aria-label={t('Import a sidebar layout')} disabled={off||confirm||!!file}
          onChange={event=>{const chosen=event.currentTarget.files?.[0];event.currentTarget.value='';read(chosen)}}/></label>
      </div>
      <p className="muted">{t('The file holds the order, the names and what each item opens, and none of your records. What is not in this workspace stays in the sidebar as unavailable.')}</p>
      {note&&<p role="status" className="muted">{note}</p>}
      {moving.error&&<p role="alert">{moving.error}</p>}
    </>}
  </section>
}
