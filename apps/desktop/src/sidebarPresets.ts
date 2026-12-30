import { createContext, useContext, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { apiOf, type Api } from './api'
import { createSidebarPreset, exportLayout, type LayoutPresetId } from '../../../packages/core/src/settings/layoutPresets'
import { readSidebarLayout, serializeSidebarLayout, SIDEBAR_PROTECTED_PAGES, visibleSidebar, type SidebarItem, type SidebarLayout } from '../../../packages/core/src/settings/sidebarLayout'

/** The retired Search view stays retired, and Usage is always reached through the existing footer. */
const stays = ({ target }: SidebarItem) => target.kind !== 'page' || !['search','usage'].includes(target.page)
/** A folded section keeps its heading, so that it can be opened again. One with nothing to show has none. */
export function sidebarSections(layout: SidebarLayout) {
  return visibleSidebar(layout).map(section => ({ ...section, items: section.items.filter(stays) }))
    .filter((section, index) => section.items.length > 0 || (section.collapsed && layout.sections[index]!.items.some(item => !item.hidden && stays(item))))
}

const fallback = createSidebarPreset('default')
const presets = ['default','minimal','focus'] as const
export function sidebarPresetOf(layout: SidebarLayout): LayoutPresetId | 'custom' {
  // A folded section is still a part of the same layout.
  const text = serializeSidebarLayout({ ...layout, sections: layout.sections.map(section => ({ ...section, collapsed: false })) })
  return presets.find(preset => serializeSidebarLayout(createSidebarPreset(preset)) === text) ?? 'custom'
}
/** Never accept an unknown shape as a successful workspace read or write. */
export function sidebarAnswer(value: unknown, expected?: LayoutPresetId): SidebarLayout | undefined {
  if (!value || typeof value !== 'object') return
  const raw = value as Record<string,unknown>
  if (typeof raw.usedDefault !== 'boolean' || (raw.kind !== undefined && raw.kind !== 'sidebar')) return
  if (expected && (raw.kind !== 'sidebar' || raw.presetId !== expected || raw.usedDefault !== (expected === 'default'))) return
  try {
    const layout = readSidebarLayout(raw.layout)
    if (!SIDEBAR_PROTECTED_PAGES.every(page => layout.sections.some(section => section.items.some(item => item.target.kind === 'page' && item.target.page === page)))) return
    if ((raw.usedDefault === true && sidebarPresetOf(layout) !== 'default') || (expected && sidebarPresetOf(layout) !== expected)) return
    return layout
  } catch { return }
}

type State = { scope?: string; client?:Api; layout: SidebarLayout; status: 'loading'|'ready'|'saving'|'unverified' }
/** The one workspace-scoped layout state used by the actual navigation and Settings. No optimistic change. */
export function useSidebarPresets(scope?: string) {
  const client=scope?apiOf(scope):undefined
  const [state, setState] = useState<State>({layout:fallback,status:'loading'})
  const active = useRef<{scope?:string; client?:Api; operation:number; controller?:AbortController; busy:boolean}>({operation:0,busy:false})
  const load = useCallback(async () => {
    const current = active.current
    if (!current.scope || !current.client || current.busy) return
    const key = current.scope, source=current.client, operation = ++current.operation
    current.controller?.abort()
    const controller = new AbortController(); current.controller = controller
    setState(old => ({scope:key,client:source,layout:old.scope===key&&old.client===source?old.layout:fallback,status:'loading'}))
    try {
      const answer = sidebarAnswer(await source.sidebarLayout(controller.signal))
      if (active.current !== current || current.operation !== operation || controller.signal.aborted) return
      if (!answer) throw new Error('unverified layout')
      setState({scope:key,client:source,layout:answer,status:'ready'})
    } catch {
      if (active.current !== current || current.operation !== operation || controller.signal.aborted) return
      setState(old => ({scope:key,client:source,layout:old.scope===key&&old.client===source?old.layout:fallback,status:'unverified'}))
    }
  }, [])
  useLayoutEffect(() => {
    const current = {scope,client,operation:0,busy:false} as typeof active.current
    active.current = current
    setState({scope,client,layout:fallback,status:'loading'})
    if (scope) void load()
    return () => { current.controller?.abort(); if(active.current===current)active.current={operation:0,busy:false} }
  }, [scope,client,load])
  const write = useCallback(async (ask:(client:Api,signal:AbortSignal)=>Promise<unknown>,verify:(answer:unknown)=>SidebarLayout|undefined) => {
    const current=active.current
    if (!scope || !client || current.scope!==scope || current.client!==client || current.busy || state.scope!==scope || state.client!==client || state.status!=='ready') return false
    current.busy=true; const operation=++current.operation
    current.controller?.abort(); const controller=new AbortController(); current.controller=controller
    setState(old=>({...old,status:'saving'}))
    try {
      const answer=verify(await ask(client,controller.signal))
      if(active.current!==current||current.operation!==operation||controller.signal.aborted) return false
      if(!answer) throw new Error('unverified layout')
      setState({scope,client,layout:answer,status:'ready'}); return true
    } catch {
      if(active.current===current && current.operation===operation && !controller.signal.aborted) setState(old=>({...old,status:'unverified'}))
      return false
    } finally { if(active.current===current)current.busy=false }
  },[scope,client,state.scope,state.client,state.status])
  const apply = useCallback((preset:LayoutPresetId) => write((to,signal)=>to.resetSidebarPreset(preset,signal),answer=>sidebarAnswer(answer,preset)),[write])
  /** The whole layout, as it is after one change. It counts once solumd has answered with the same. */
  const save = useCallback((layout:SidebarLayout) => write((to,signal)=>to.saveSidebarLayout(layout,signal),answer=>{
    const saved=sidebarAnswer(answer)
    return saved&&serializeSidebarLayout(saved)===serializeSidebarLayout(layout)?saved:undefined
  }),[write])
  /** A layout from a file, which takes the place of the whole one. */
  const importLayout = useCallback((layout:SidebarLayout) => write((to,signal)=>to.importSidebarLayout(exportLayout('sidebar',layout),signal),answer=>{
    const saved=sidebarAnswer(answer)
    return saved&&serializeSidebarLayout(saved)===serializeSidebarLayout(layout)?saved:undefined
  }),[write])
  return {layout:state.scope===scope&&state.client===client?state.layout:fallback,status:state.scope===scope&&state.client===client?state.status:'loading' as const,apply,save,importLayout,reload:load}
}
export type SidebarPresetsState = ReturnType<typeof useSidebarPresets>
export const SidebarPresetsContext = createContext<SidebarPresetsState|undefined>(undefined)
export const useSidebarPresetsContext = () => useContext(SidebarPresetsContext)
