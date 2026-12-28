import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { BarChart3, CalendarClock, Database, House, LoaderCircle, PanelLeft, PanelRight, Plug, RefreshCw, Settings2, ShieldCheck, Trees } from 'lucide-react'
import { api, endpoint, type Bootstrap, type SolumSettings, type SettingsSection } from './api'
import { accentColors, useTheme } from './theme'
import { Disclosure, Mark, MetricWidget, SegmentedControl, StatusDot, errorMessage, memoryNames } from './components/ui'
import { HomeView } from './components/HomeView'
import { OneDbView } from './components/OneDbView'
import { MemoryView } from './components/MemoryView'
import { SchedulerView } from './components/SchedulerView'
import { ConnectionsView } from './components/ConnectionsView'
import { SecurityView } from './components/SecurityView'
import { OnboardingModal } from './components/OnboardingModal'
import { SettingsModal, settingsTabFromUrl, syncSettingsPresentation } from './components/SettingsModal'
import { useI18n, type MessageKey } from './i18n'

const UsageView = lazy(() => import('./components/UsageView').then(module => ({ default: module.UsageView })))

export const navigation = [
  { label: 'Home', icon: House, group: 'Workspace', subtitle: 'A little space to think' },
  { label: 'One DB', icon: Database, group: 'Workspace', subtitle: 'Everything, together' },
  { label: 'Memory', icon: Trees, group: 'Workspace', subtitle: 'Knowledge that stays with you' },
  { label: 'Scheduler', icon: CalendarClock, group: 'Automation', subtitle: 'Your routines, on time' },
  { label: 'Connections', icon: Plug, group: 'Automation', subtitle: 'Models, channels, and services' },
  { label: 'Usage', icon: BarChart3, group: 'Automation', subtitle: 'Usage and routing, at a glance' },
  { label: 'Security', icon: ShieldCheck, group: 'Automation', subtitle: 'You stay in control' },
] as const
const views = { 'One DB': OneDbView, Memory: MemoryView, Scheduler: SchedulerView, Connections: ConnectionsView, Security: SecurityView }
type Page = typeof navigation[number]['label']

export default function App() {
  const {t} = useI18n()
  const [settingsTab,setSettingsTab] = useState<SettingsSection | undefined>(()=>settingsTabFromUrl())
  const loaded = useRef(false)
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
  const appearanceSave = useRef(Promise.resolve())
  const appearanceVersion = useRef(0)
  const settingsRef = useRef<SolumSettings | undefined>(undefined)
  const macOverlay = /Mac/.test(navigator.platform) && '__TAURI_INTERNALS__' in window
  const openInspector = useCallback(()=>setInspectorOpen(true),[])

  const refresh = useCallback(async () => {
    const request = ++latest.current
    setError('')
    setRefreshing(true)
    try {
      const state = await api.bootstrap()
      if (request === latest.current) {
        setData(state)
        settingsRef.current = state.settings
        syncSettingsPresentation(state.settings)
        if (!loaded.current) {
          loaded.current = true
          setPage(state.settings.general.defaultLandingView)
          setSidebarOpen(state.settings.appearance.sidebarDefaultOpen)
          setInspectorOpen(state.settings.appearance.inspectorDefaultOpen)
        }
      }
    } catch (e) {
      if (request === latest.current) setError(errorMessage(e))
    } finally {
      if (request === latest.current) setRefreshing(false)
    }
  },[])
  useEffect(()=>{ void refresh() },[refresh])
  useEffect(()=>{
    const onKey = (event:KeyboardEvent) => {
      if(event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && !event.repeat && (event.key===',' || event.code==='Comma')) {
        event.preventDefault(); setSettingsTab(value=>value ? undefined : 'general'); return
      }
      if(event.key==='Escape') setSettingsTab(undefined)
      if (!event.metaKey || !event.altKey || event.ctrlKey || event.shiftKey || event.repeat) return
      // Option changes event.key on macOS; physical codes keep these shortcuts reliable.
      if(event.code==='KeyS') {event.preventDefault();setSidebarOpen(value=>!value)}
      if(event.code==='KeyI') {event.preventDefault();setInspectorOpen(value=>!value)}
    }
    window.addEventListener('keydown',onKey)
    return ()=>window.removeEventListener('keydown',onKey)
  },[])

  function applySettings(settings: SolumSettings) {
    const previousSettings = settingsRef.current
    settingsRef.current = settings
    const usageChanged = previousSettings && (JSON.stringify(previousSettings.models) !== JSON.stringify(settings.models) || JSON.stringify(previousSettings.usage) !== JSON.stringify(settings.usage))
    if (usageChanged && data?.usageSummary) void api.usage().then(snapshot => {
      if (settingsRef.current !== settings) return
      setData(previous => previous ? {...previous, usageSummary: {
        totalRequestsMonth:snapshot.totalRequestsMonth,totalTokensMonth:snapshot.totalTokensMonth,totalCostUsdMonth:snapshot.totalCostUsdMonth,
        monthlyBudgetUsd:snapshot.monthlyBudgetUsd,budgetUsedPct:snapshot.budgetUsedPct,warningTriggered:snapshot.warningTriggered,
        overallProvenance:snapshot.overallProvenance,activeRoutingMode:settings.models.routingMode,
        activeProvider:snapshot.recentDecisions[0]?.selectedProvider,cooldownProviders:snapshot.providers.filter(p=>p.health==='cooldown').map(p=>p.providerId),
      }} : previous)
    }).catch(failure => { if (settingsRef.current === settings) setError(errorMessage(failure)) })
    ++latest.current // Ignore a bootstrap snapshot that started before this save.
    setRefreshing(false)
    setData(previous=>previous ? {...previous, settings, activeMemorySystem:settings.memory.activeSystem,
      exclusionRules:{excludeApps:settings.privacy.excludeApps,excludeNotifications:{apps:settings.privacy.excludeNotificationApps,keywords:settings.privacy.excludeNotificationKeywords}},
      repriseStatus:{...previous.repriseStatus,enabled:settings.connections.repriseCaptureEnabled,config:{...previous.repriseStatus.config,enabled:settings.connections.repriseCaptureEnabled,intervalSeconds:settings.connections.captureIntervalSec}},
    } : previous)
  }
  function saveAppearance(patch: Partial<SolumSettings['appearance']>) {
    if (!data) return
    const version=++appearanceVersion.current
    const previous=settingsRef.current ?? data.settings
    const optimistic={...previous,appearance:{...previous.appearance,theme:theme.mode,accent:theme.accent,density:theme.density,reducedMotion:theme.reducedMotion,...patch}}
    syncSettingsPresentation(optimistic)
    appearanceSave.current=appearanceSave.current.then(async()=>{
      try {
        const result=await api.updateSettings({appearance:patch})
        applySettings(result.settings)
        if(version===appearanceVersion.current) syncSettingsPresentation(result.settings)
      } catch(failure) {
        if(version===appearanceVersion.current) syncSettingsPresentation(settingsRef.current ?? previous)
        setError(errorMessage(failure))
      }
    })
  }

  if (!data) return <main className="loading-screen">
    <Mark width={40}/>
    {error ? <>
      <h1>{t('Couldn’t load your workspace')}</h1>
      <p className="muted">{t('Check that solumd is running at {endpoint}.',{endpoint})}</p>
      <p role="alert">{error}</p>
      <button className="btn primary" onClick={refresh}><RefreshCw/>{t('Retry')}</button>
    </> : <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Loading workspace…')}</p>}
  </main>

  const automatic = preferred === 'auto' || (!preferred && data.usageSummary && data.settings.models.routingMode === 'auto')
  const defaultModel = data.usageSummary ? data.settings.models.defaultProvider : data.models.find(m=>m.available)?.id ?? 'solum-local'
  const modelId = automatic ? 'auto' : data.models.find(m=>m.available && m.id===preferred)?.id ?? defaultModel
  const usage = data.usageSummary
  const usageTone = usage && usage.budgetUsedPct >= 100 ? 'destructive' : usage && (usage.warningTriggered || usage.budgetUsedPct >= data.settings.usage.quotaWarningThresholdPct) ? 'warning' : 'neutral'
  function selectModel(id:string) {
    setPreferred(id)
    try { localStorage.setItem('solum.model',id) } catch { /* Selection remains available for this session. */ }
  }
  const View = page==='Home' || page==='Usage' ? null : views[page]
  const props = {data,refresh,inspector,openInspector}
  const current = navigation.find(item=>item.label===page)!
  return <div className="workspace-window" data-macos-overlay={macOverlay}>
    <aside id="workspace-sidebar" className={'sidebar '+(macOverlay?'pt-9':'')} hidden={!sidebarOpen} aria-label={t('Sidebar')}>
      <div className="brand" data-tauri-drag-region><Mark width={25}/><span data-tauri-drag-region>Solum</span></div>
      <nav aria-label={t('Workspace navigation')}>
        {(['Workspace','Automation'] as const).map(group=><div className="nav-group" key={group}>
          <h2>{t(group)}</h2>
          {navigation.filter(item=>item.group===group).map(({label,icon:Icon})=><button className="source-row" key={label} aria-current={page===label?'page':undefined}
            onClick={()=>{setPage(label);void refresh()}}><Icon/><span>{t(label)}</span></button>)}
        </div>)}
      </nav>
      <footer className="sidebar-footer">
        {data.settings.usage.showCompactIndicator && usage && <button className={'compact-usage status-'+usageTone} aria-label={t('Open usage dashboard')} onClick={()=>setPage('Usage')}>
          <span><BarChart3/>{t(data.settings.models.routingMode==='auto'?'Auto':'Manual')}<strong>{Math.round(usage.budgetUsedPct)}%</strong></span>
          <progress aria-label={t('Budget used')} value={Math.min(100,usage.budgetUsedPct)} max={100}/>
          <small>{t('Usage')}{data.settings.usage.showEstimatedBadges && <> · {t(usage.overallProvenance==='measured'?'Measured':'Estimated')}</>}</small>
        </button>}
        <button className="source-row settings-entry" aria-keyshortcuts="Meta+," onClick={()=>setSettingsTab('general')}><Settings2/><span>{t('Settings')}</span><kbd>⌘,</kbd></button>
        <SegmentedControl label={t('Appearance')} value={theme.mode} onChange={value=>void saveAppearance({theme:value})}
          options={[{value:'light',label:t('Light')},{value:'dark',label:t('Dark')},{value:'system',label:t('System')}]}/>
        <div className="accent-picker" role="group" aria-label={t('Accent color')}>
          {accentColors.map(accent=><button key={accent} className="accent-swatch" data-accent={accent}
            aria-label={t('{color} accent',{color:t((accent[0].toUpperCase()+accent.slice(1)) as MessageKey)})} aria-pressed={theme.accent===accent}
            title={t((accent[0].toUpperCase()+accent.slice(1)) as MessageKey)} onClick={()=>void saveAppearance({accent})}/>) }
        </div>
        <div className="daemon-row"><StatusDot tone={error?'warning':'success'}/><span>{t(error?'Connection interrupted':'Daemon connected')}</span>
          <button className="icon" aria-label={t('Setup')} title={t('Setup Wizard')} onClick={()=>setSetup(true)}><Settings2/></button>
        </div>
      </footer>
    </aside>
    <div className="workspace-main">
      <header className="unified-toolbar" data-tauri-drag-region data-sidebar-hidden={!sidebarOpen}>
        <button className="icon" title={t('Toggle sidebar')+' (⌘⌥S)'} aria-label={t('Toggle sidebar')} aria-keyshortcuts="Meta+Alt+S" aria-controls="workspace-sidebar" aria-expanded={sidebarOpen} onClick={()=>setSidebarOpen(value=>!value)}><PanelLeft/></button>
        <div className="toolbar-heading" data-tauri-drag-region><h1 data-tauri-drag-region>{t(page)}</h1><span data-tauri-drag-region>{t(current.subtitle)}</span></div>
        <div className="toolbar-actions">
          <button className="icon" aria-label={t('Settings')} title={t('Settings')+' (⌘,)'} onClick={()=>setSettingsTab('general')}><Settings2/></button>
          <button className="icon" aria-label={t('Refresh workspace')} title={t('Refresh workspace')} disabled={refreshing} onClick={refresh}><RefreshCw className={refreshing?'animate-spin':''}/></button>
          <span className="toolbar-divider"/>
          <button className="icon" title={t('Toggle inspector')+' (⌘⌥I)'} aria-label={t('Toggle inspector')} aria-keyshortcuts="Meta+Alt+I" aria-controls="workspace-inspector" aria-expanded={inspectorOpen} onClick={()=>setInspectorOpen(value=>!value)}><PanelRight/></button>
        </div>
      </header>
      <div className="workspace-body">
        <main className="content-canvas" aria-label={t(page)}>
          {error && <div className="refresh-error" role="alert">{t('Couldn’t refresh workspace.')} {error}<button className="btn" onClick={refresh}>{t('Retry')}</button></div>}
          <HomeView {...props} visible={page==='Home'} modelId={modelId} selectModel={selectModel}/>
          {View && <View {...props}/>}
          {page==='Usage' && <Suspense fallback={<p role="status">{t('Loading usage…')}</p>}><UsageView {...props} openModelSettings={()=>setSettingsTab('models')}/></Suspense>}
        </main>
        <aside id="workspace-inspector" className="inspector" hidden={!inspectorOpen} aria-label={t('Inspector')}>
          <header className="inspector-heading"><h2>{t(page==='Home'?'Live Dashboard':'Workspace')}</h2><StatusDot tone="info"/></header>
          <div ref={setInspector} className="inspector-content" hidden={page!=='Home'}/>
          {page!=='Home'&&<div className="inspector-content space-y-4">
            <Mark width={32}/><h3>{t('Your local workspace')}</h3><p className="muted">{t('Your ideas, knowledge, and routines in one place.')}</p>
            <MetricWidget label={t('Records')} value={data.records.length}/>
            <MetricWidget label={t('Scheduled jobs')} value={data.jobs.filter(job=>job.enabled).length} hint={t('Enabled routines')}/>
            <div className="inspector-property"><span>{t('Memory')}</span><strong>{memoryNames[data.activeMemorySystem] ? t(memoryNames[data.activeMemorySystem] as MessageKey) : data.memoryBackends.find(backend => backend.id === data.activeMemorySystem)?.schema.name ?? data.activeMemorySystem}</strong></div>
            <div className="inspector-property"><span>{t('Model')}</span><strong>{data.models.find(model=>model.id===modelId)?.name??t('None available')}</strong></div>
            <Disclosure title={t('Workspace details')}><p className="break-all font-mono">{data.workspaceDir}</p><p className="mt-2 break-all">{endpoint}</p></Disclosure>
          </div>}
        </aside>
      </div>
    </div>
    {settingsTab && <SettingsModal data={data} initialTab={settingsTab} close={()=>setSettingsTab(undefined)} onSettings={applySettings} onHarness={harness=>setData(previous=>previous ? {...previous,harness} : previous)}/>}
    {setup && <OnboardingModal {...props} modelId={modelId} selectModel={selectModel} close={()=>setSetup(false)}/>}
  </div>
}
