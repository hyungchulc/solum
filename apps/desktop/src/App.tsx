import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarClock, Database, House, LoaderCircle, PanelLeft, PanelRight, Plug, RefreshCw, Settings2, ShieldCheck, Trees } from 'lucide-react'
import { api, endpoint, type Bootstrap } from './api'
import { accentColors, accentMetadata, useTheme } from './theme'
import { Disclosure, Mark, MetricWidget, SegmentedControl, StatusDot, errorMessage, memoryNames } from './components/ui'
import { HomeView } from './components/HomeView'
import { OneDbView } from './components/OneDbView'
import { MemoryView } from './components/MemoryView'
import { SchedulerView } from './components/SchedulerView'
import { ConnectionsView } from './components/ConnectionsView'
import { SecurityView } from './components/SecurityView'
import { OnboardingModal } from './components/OnboardingModal'

export const navigation = [
  { label: 'Home', icon: House, group: 'Workspace', subtitle: 'A little space to think' },
  { label: 'One DB', icon: Database, group: 'Workspace', subtitle: 'Everything, together' },
  { label: 'Memory', icon: Trees, group: 'Workspace', subtitle: 'Knowledge that stays with you' },
  { label: 'Scheduler', icon: CalendarClock, group: 'Automation', subtitle: 'Your routines, on time' },
  { label: 'Connections', icon: Plug, group: 'Automation', subtitle: 'Models, channels, and services' },
  { label: 'Security', icon: ShieldCheck, group: 'Automation', subtitle: 'You stay in control' },
] as const
const views = { 'One DB': OneDbView, Memory: MemoryView, Scheduler: SchedulerView, Connections: ConnectionsView, Security: SecurityView }
type Page = typeof navigation[number]['label']

export default function App() {
  const [page,setPage] = useState<Page>('Home')
  const [setup,setSetup] = useState(false)
  const [data,setData] = useState<Bootstrap>()
  const [error,setError] = useState('')
  const [refreshing,setRefreshing] = useState(false)
  const [preferred,setPreferred] = useState(()=>{ try { return localStorage.getItem('solum.model') ?? '' } catch { return '' } })
  const [sidebarOpen,setSidebarOpen] = useState(true)
  const [inspectorOpen,setInspectorOpen] = useState(()=>window.innerWidth>=1200)
  const [inspector,setInspector] = useState<HTMLElement|null>(null)
  const theme = useTheme()
  const latest = useRef(0)
  const macOverlay = /Mac/.test(navigator.platform) && '__TAURI_INTERNALS__' in window
  const openInspector = useCallback(()=>setInspectorOpen(true),[])

  const refresh = useCallback(async () => {
    const request = ++latest.current
    setError('')
    setRefreshing(true)
    try {
      const state = await api.bootstrap()
      if (request === latest.current) setData(state)
    } catch (e) {
      if (request === latest.current) setError(errorMessage(e))
    } finally {
      if (request === latest.current) setRefreshing(false)
    }
  },[])
  useEffect(()=>{ void refresh() },[refresh])
  useEffect(()=>{
    const onKey = (event:KeyboardEvent) => {
      if (!event.metaKey || !event.altKey || event.ctrlKey || event.shiftKey || event.repeat) return
      // Option changes event.key on macOS; physical codes keep these shortcuts reliable.
      if(event.code==='KeyS') {event.preventDefault();setSidebarOpen(value=>!value)}
      if(event.code==='KeyI') {event.preventDefault();setInspectorOpen(value=>!value)}
    }
    window.addEventListener('keydown',onKey)
    return ()=>window.removeEventListener('keydown',onKey)
  },[])

  if (!data) return <main className="loading-screen">
    <Mark width={40}/>
    {error ? <>
      <h1>Couldn’t load your workspace</h1>
      <p className="muted">Check that solumd is running at {endpoint}.</p>
      <p role="alert">{error}</p>
      <button className="btn primary" onClick={refresh}><RefreshCw/>Retry</button>
    </> : <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>Loading workspace…</p>}
  </main>

  const modelId = data.models.find(m=>m.available && m.id===preferred)?.id ?? data.models.find(m=>m.available)?.id ?? ''
  function selectModel(id:string) {
    setPreferred(id)
    try { localStorage.setItem('solum.model',id) } catch { /* Selection remains available for this session. */ }
  }
  const View = page==='Home' ? null : views[page]
  const props = {data,refresh,inspector,openInspector}
  const current = navigation.find(item=>item.label===page)!
  return <div className="workspace-window" data-macos-overlay={macOverlay}>
    <aside id="workspace-sidebar" className={'sidebar '+(macOverlay?'pt-9':'')} hidden={!sidebarOpen} aria-label="Sidebar">
      <div className="brand" data-tauri-drag-region><Mark width={25}/><span data-tauri-drag-region>Solum</span></div>
      <nav aria-label="Workspace navigation">
        {(['Workspace','Automation'] as const).map(group=><div className="nav-group" key={group}>
          <h2>{group}</h2>
          {navigation.filter(item=>item.group===group).map(({label,icon:Icon})=><button className="source-row" key={label} aria-current={page===label?'page':undefined}
            onClick={()=>{setPage(label);void refresh()}}><Icon/><span>{label}</span></button>)}
        </div>)}
      </nav>
      <footer className="sidebar-footer">
        <SegmentedControl label="Appearance" value={theme.mode} onChange={theme.setMode}
          options={[{value:'light',label:'Light'},{value:'dark',label:'Dark'},{value:'system',label:'System'}]}/>
        <div className="accent-picker" role="group" aria-label="Accent color">
          {accentColors.map(accent=><button key={accent} className="accent-swatch" data-accent={accent}
            aria-label={accentMetadata[accent].label+' accent'} aria-pressed={theme.accent===accent}
            title={accentMetadata[accent].label} onClick={()=>theme.setAccent(accent)}/>) }
        </div>
        <div className="daemon-row"><StatusDot tone={error?'warning':'success'}/><span>{error?'Connection interrupted':'Daemon connected'}</span>
          <button className="icon" aria-label="Setup" title="Setup Wizard" onClick={()=>setSetup(true)}><Settings2/></button>
        </div>
      </footer>
    </aside>
    <div className="workspace-main">
      <header className="unified-toolbar" data-tauri-drag-region data-sidebar-hidden={!sidebarOpen}>
        <button className="icon" title="Toggle sidebar (⌘⌥S)" aria-label="Toggle sidebar" aria-keyshortcuts="Meta+Alt+S" aria-controls="workspace-sidebar" aria-expanded={sidebarOpen} onClick={()=>setSidebarOpen(value=>!value)}><PanelLeft/></button>
        <div className="toolbar-heading" data-tauri-drag-region><h1 data-tauri-drag-region>{page}</h1><span data-tauri-drag-region>{current.subtitle}</span></div>
        <div className="toolbar-actions">
          <button className="icon" aria-label="Refresh workspace" title="Refresh workspace" disabled={refreshing} onClick={refresh}><RefreshCw className={refreshing?'animate-spin':''}/></button>
          <span className="toolbar-divider"/>
          <button className="icon" title="Toggle inspector (⌘⌥I)" aria-label="Toggle inspector" aria-keyshortcuts="Meta+Alt+I" aria-controls="workspace-inspector" aria-expanded={inspectorOpen} onClick={()=>setInspectorOpen(value=>!value)}><PanelRight/></button>
        </div>
      </header>
      <div className="workspace-body">
        <main className="content-canvas" aria-label={page}>
          {error && <div className="refresh-error" role="alert">Couldn’t refresh workspace. {error}<button className="btn" onClick={refresh}>Retry</button></div>}
          <HomeView {...props} visible={page==='Home'} modelId={modelId} selectModel={selectModel}/>
          {View && <View {...props}/>}
        </main>
        <aside id="workspace-inspector" className="inspector" hidden={!inspectorOpen} aria-label="Inspector">
          <header className="inspector-heading"><h2>{page==='Home'?'Live Dashboard':'Workspace'}</h2><StatusDot tone="info"/></header>
          <div ref={setInspector} className="inspector-content" hidden={page!=='Home'}/>
          {page!=='Home'&&<div className="inspector-content space-y-4">
            <Mark width={32}/><h3>Your local workspace</h3><p className="muted">Your ideas, knowledge, and routines in one place.</p>
            <MetricWidget label="Records" value={data.records.length}/>
            <MetricWidget label="Scheduled jobs" value={data.jobs.filter(job=>job.enabled).length} hint="Enabled routines"/>
            <div className="inspector-property"><span>Memory</span><strong>{memoryNames[data.activeMemorySystem]}</strong></div>
            <div className="inspector-property"><span>Model</span><strong>{data.models.find(model=>model.id===modelId)?.name??'None available'}</strong></div>
            <Disclosure title="Workspace details"><p className="break-all font-mono">{data.workspaceDir}</p><p className="mt-2 break-all">{endpoint}</p></Disclosure>
          </div>}
        </aside>
      </div>
    </div>
    {setup && <OnboardingModal {...props} modelId={modelId} selectModel={selectModel} close={()=>setSetup(false)}/>}
  </div>
}
