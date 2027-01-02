import { onWindowFocus } from './windowFocus'
import { useSubscriptionQuotas } from './useSubscriptionQuotas'
import type { AnswerPlace } from './answerSources'
import { Fragment, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Captions as CaptionsIcon, BarChart3, CalendarClock, ChevronDown, ChevronRight, CircleHelp, Database, History, House, LoaderCircle, PanelLeft, PanelRight, Pin, Plug, RefreshCw, ScrollText, Search, Settings2, ShieldCheck, SquarePen, Trees, Users } from 'lucide-react'
import { api, apiOf, endpoint, RecoveryNeeded, showWorkspace, WorkspaceGone, type WaitingRecovery, type Bootstrap, type IncognitoEnded, type IncognitoState, type LiveActivity, type SolumSettings, type SettingsSection } from './api'
import { usesManagedDaemon } from './daemonConnection'
import { openedConnection } from './openedConnection'
import { WorkspaceApi } from './workspace'
import { IncognitoBar, useHeldWords } from './components/Incognito'
import { UpdateNotice } from './components/Updates'
import { CaptureNotice } from './components/ScreenRecording'
import { OfflineNotice } from './components/OfflineNotice'
import { RecoveryScreen, RecoveryNotice } from './components/RecoveryScreen'
import { useTheme } from './theme'
import { Mark, SegmentedControl, StatusDot, errorMessage } from './components/ui'
import { OpenReport, Part } from './components/Part'
import { Dialogs, Pages } from './components/Parts'
import { KeptWords } from './components/KeptWords'
import { ExampleNotice } from './components/Examples'
import { DefaultsNotice } from './components/DefaultsNotice'
import { diskText, WorkspaceFacts } from './components/WorkspaceFacts'
import { LayoutDashboard, Maximize2, X } from 'lucide-react'
import { FirstScreen } from './components/FirstScreen'
import { HomeView } from './components/HomeView'
import { speakSoon } from './components/VoiceInput'
import { voiceSpeech } from './speech'
import { CompactUsage } from './components/CompactUsage'
import { SentView } from './components/SentView'
import { SearchView, type SearchWords } from './components/SearchView'
import { PageWindow, type WindowPage } from './components/PageWindow'
import { RunView } from './components/PipelineEditor'
import { RecordForm } from './components/RecordForm'
import { OneDbView } from './components/OneDbView'
import { MemoryView } from './components/MemoryView'
import { RulesView } from './components/RulesView'
import { SchedulerView } from './components/SchedulerView'
import { ConnectionsView } from './components/ConnectionsView'
import { SecurityView } from './components/SecurityView'
import { NoticeCenter, showWindow, type NoticePage } from './components/NoticeCenter'
import { AfterStop, type WayOn } from './components/AfterStop'
import { recoveryPlace } from './components/RecoveryPanel'
import { OnboardingModal } from './components/OnboardingModal'
import { nativeSetupAvailable,setNativeSetupWindow } from './setupWindow'
import { usePermissionNavigation } from './usePermissionNavigation'
import { AssistantAvatar } from './components/AssistantIdentity'
import { assistantIdentity } from '../../../packages/core/src/settings/assistantIdentity'
import { triedModel } from './triedModel'
import { SettingsModal, settingsTabFromUrl, syncSettingsPresentation, type SettingsTab } from './components/SettingsModal'
import { CommandPalette, type PaletteActions, type PaletteMode } from './components/CommandPalette'
import { isImeEvent, paletteShortcut } from './commandPalette'
import { ariaKeys, isApplePlatform, pressed, shownKeys, speakKeys, type ShortcutId } from './shortcuts'
import { formatShortcut } from '../../../packages/core/src/shortcuts/shortcuts'
import { anyComputer, ComputerHere } from './computer'
import type { HelpPlace } from './help'
import { QuickCapture, quickCaptures } from './components/QuickCapture'
import { isNativeQuickCapture, nativeCapturePreference, nativeQuickCapture, nativeTimelinePreference, nativeTimeline, registerDrawShortcut, type NativeCaptureStatus } from './nativeQuickCapture'
import { answerDevice, captionsDevice, useDeviceShortcut, useGlobalShortcut } from './captionsOverlay'
import { publishTrayLabels, trayLabels } from './nativeTray'
import { onAppMenu } from './nativeMenu'
import { momentOf, Timeline, type Moment } from './components/Timeline'
import { canDrawAndAsk, nativeTimelineWindow } from './nativeTimelineWindow'
import { useQuickWriteShortcuts } from './nativeQuickWrite'
import {isNativeQuickAsk,nativeQuickAsk,quickAskPreference,quickAskShortcutPreference,validQuickAskShortcut} from './nativeQuickAsk'
import { MeetingNotice } from './components/MeetingNotice'
import { MeetingsView } from './components/MeetingsView'
import { Captions } from './components/Captions'
import { HelpWindow } from './components/HelpWindow'
import { RecordingBar, RecordingProblem } from './components/RecordingBar'
import { PluginWindow } from './components/AppPlugins'
import { emptyLiveActivity, RunningIndicator } from './components/LiveActivity'
import { microphone } from './microphone'
import { recorder } from './recorder'
import type { OneDbIntent } from './components/OneDbView'
import { useI18n, type MessageKey } from './i18n'
import { SidebarPresetsContext, sidebarSections, useSidebarPresets } from './sidebarPresets'
import { sidebarTarget, type SidebarCommand } from './sidebarItems'
import { widgetsForChat } from './widgets'
import { setSidebarSectionCollapsed, type SidebarTarget } from '../../../packages/core/src/settings/sidebarLayout'
import { defaultModelOf } from "../../../packages/core/src/settings/settings"

const UsageView = lazy(() => import('./components/UsageView').then(module => ({ default: module.UsageView })))

export const navigation = [
  { label: 'Home', icon: House, group: 'Workspace', subtitle: 'A little space to think' },
  { label: 'One DB', icon: Database, group: 'Workspace', subtitle: 'Everything, together' },
  { label: 'Memory', icon: Trees, group: 'Workspace', subtitle: 'Knowledge that stays with you' },
  { label: 'Meetings', icon: Users, group: 'Workspace', subtitle: 'What was said, and by whom' },
  { label: 'Scheduler', icon: CalendarClock, group: 'Automation', subtitle: 'Your routines, on time' },
  { label: 'Rules', icon: ScrollText, group: 'Automation', subtitle: 'How models work for you' },
  { label: 'Connections', icon: Plug, group: 'Automation', subtitle: 'Models, channels, and services' },
  { label: 'Usage', icon: BarChart3, group: 'Automation', subtitle: 'What is left, and what you have used' },
  { label: 'Security', icon: ShieldCheck, group: 'Automation', subtitle: 'You stay in control' },
] as const
/** Above the sections of the sidebar, which are the user's own. */
const firstScreen = { label: 'Dashboard', icon: LayoutDashboard, subtitle: 'What goes on, right now' } as const
/** Opened from the command palette, and in no list of views: nobody needs it to ask something (#506). */
const searchPage = { label: 'Search', icon: Search, subtitle: 'What your words are in' } as const
export type Page = typeof navigation[number]['label'] | typeof firstScreen.label | typeof searchPage.label
/** How soon this window sees what another one did. */
const INCOGNITO_MS = 5000
/** Below these widths, a panel lies over the content instead of beside it. The same as in index.css. */
const overlays = { sidebar: '(max-width: 640px)', inspector: '(max-width: 900px)' }
const over = (panel: keyof typeof overlays) => window.matchMedia(overlays[panel]).matches
/** What is meant of a page that something leads to: one job of the Scheduler, or a page of the memory. */
interface PartOfPage { job?: string; memory?: { path: string; instance?: string; line?: number } }

export default function App() {
  const {t,locale} = useI18n()
  const [usageTab,setUsageTab] = useState<'usage'|'sent'>('usage')
  const [settingsTab,setSettingsTab] = useState<SettingsTab | undefined>(()=>settingsTabFromUrl())
  /** Settings were opened for the models of Ollama. */
  const [settingsPlace,setSettingsPlace] = useState<string>()
  useEffect(()=>{if(!settingsTab)setSettingsPlace(undefined)},[settingsTab])
  const loaded = useRef(false)
  // Undefined until the settings are read: neither Home nor the Dashboard is drawn before the workspace says which one is first (#939).
  const [page,setPage] = useState<Page | undefined>(undefined)
  /** The chat of Home beside the first screen. It is the same one, only in another place. */
  const [chatBeside,setChatBeside] = useState(false)
  const chatButton = useRef<HTMLButtonElement>(null)
  const [timelineDraftNotice,setTimelineDraftNotice] = useState<'unsynced'|'expired'>()
  /** The saved view that is open in One DB. A click in the sidebar changes `start`, so that One DB starts again from what is saved. */
  const [oneDb,setOneDb] = useState<{view?:string;start:number}>({start:0})
  /** 'connect' when somebody came for an AI, so that the one that is signed in gets chosen. */
  const [setup,setSetup] = useState<false|'again'|'connect'>(false)
  const [firstRun,setFirstRun] = useState(false)
  const firstRunNow = useRef(true)
  const setupWindowRequested=useRef(false)
  const setupWindowQueue=useRef(Promise.resolve())
  /** The workspace whose first-run Setup was already offered in this window. */
  const offeredSetup = useRef('')
  const [data,setData] = useState<Bootstrap>()
  const sidebarPresets = useSidebarPresets(data?.settings.general.onboardingCompleted&&!firstRun?data.workspaceKey:undefined)
  const [waiting,setWaiting] = useState<WaitingRecovery>()
  const [activity,setActivity] = useState<LiveActivity>(emptyLiveActivity)
  const programs=(data?.models??[]).filter(model=>model.kind==='cli'&&model.available)
  const quotaStatus=useSubscriptionQuotas(data?.workspaceKey,!!data?.settings.general.onboardingCompleted,
    programs.filter(model=>['codex','agy'].includes(model.id)).map(model=>model.id),
    JSON.stringify(programs.map(({id,account})=>[id,account])))
  const [error,setError] = useState('')
  /** What went wrong with a command after the palette was closed. */
  const [commandError,setCommandError] = useState('')
  const [refreshing,setRefreshing] = useState(false)
  // Only for the chat that is open, and never stored: a forgotten choice could send later chats to another provider.
  const [picked,setPicked] = useState('')
  const [sidebarOpen,setSidebarOpen] = useState(true)
  const [inspectorOpen,setInspectorOpen] = useState(()=>window.innerWidth>=1200)
  const inspectorToggle = useRef<HTMLButtonElement>(null)
  const [inspector,setInspector] = useState<HTMLElement|null>(null)
  /** The commands that solumd has not answered yet. They go on when the palette is closed, and none starts twice. */
  const inFlight = useRef<ReadonlySet<string>>(new Set())
  const [running,setRunning] = useState(inFlight.current)
  const [palette,setPalette] = useState<PaletteMode>()
  const [help,setHelp] = useState<HelpPlace>()
  const helpNow = useRef(false)
  const helpReturn = useRef<HTMLElement|null>(null)
  /** The heading of the view on the screen. Choosing a view moves focus here, so the next Tab starts in the new view. */
  const heading = useRef<HTMLHeadingElement>(null)
  const [oneDbIntent,setOneDbIntent] = useState<OneDbIntent>()
  /** What was pressed somewhere lies over the page that is shown: another page, or one job of it, and a record. `back` is for what the palette has opened: it is gone when its window closes, so the focus cannot go back to it. */
  const [pageWindow,setPageWindow] = useState<PartOfPage & {page:WindowPage;back:HTMLElement|null}>()
  const [recordWindow,setRecordWindow] = useState<{intent:OneDbIntent;back:HTMLElement|null}>()
  const [memoryPage,setMemoryPage] = useState<PartOfPage['memory']>()
  const [searchWords,setSearchWords] = useState<SearchWords>(), [beforeSearch,setBeforeSearch] = useState<Page>('Home')
  /** Where a source of an answer leads, a new object each time. */
  const [meetingPlace,setMeetingPlace] = useState<{id:string;ms:number}>(), [timelineStart,setTimelineStart] = useState<Moment>()
  const paletteReturn = useRef<HTMLElement|null>(null)
  const paletteNow = useRef<PaletteMode>(undefined)
  /** How often quick capture was asked for since it was closed. The keyboard handler reads the ref. */
  const [capture,setCapture] = useState(0)
  const [nativeCaptureEnabled,setNativeCaptureEnabled] = useState(()=>nativeCapturePreference.enabled())
  const [nativeCaptureStatus,setNativeCaptureStatus] = useState<NativeCaptureStatus>('inactive')
  const [nativeCapturePreferenceFailed,setNativeCapturePreferenceFailed] = useState(false)
  const toggleNativeCapture = (enabled:boolean) => {
    const saved=nativeCapturePreference.setEnabled(enabled)
    setNativeCaptureEnabled(saved&&enabled)
    setNativeCapturePreferenceFailed(!saved)
  }
  const nativeOpening=useRef(false)
  const captureNow = useRef(0)
  /** What a command of a plugin has left the user with. */
  const [pluginWindow,setPluginWindow] = useState<Pick<Parameters<typeof PluginWindow>[0],'plugin'|'show'>>()
  const [nativeTimelineEnabled,setNativeTimelineEnabled] = useState(()=>nativeTimelinePreference.enabled())
  const [nativeTimelineStatus,setNativeTimelineStatus] = useState<NativeCaptureStatus>('inactive')
  const [nativeTimelinePreferenceFailed,setNativeTimelinePreferenceFailed] = useState(false)
  const nativeTimelineActive=useRef(false)
  const toggleNativeTimeline = (enabled:boolean) => {
    const saved=nativeTimelinePreference.setEnabled(enabled)
    // Ignore any already queued native event as soon as consent is withdrawn.
    if (!enabled||!saved) nativeTimelineActive.current=false
    setNativeTimelineEnabled(saved&&enabled)
    setNativeTimelinePreferenceFailed(!saved)
  }
  const [quickAskEnabled,setQuickAskEnabled]=useState(()=>quickAskPreference.enabled())
  const [quickAskShortcut,setQuickAskShortcut]=useState(()=>quickAskShortcutPreference.get())
  const [quickAskStatus,setQuickAskStatus]=useState<NativeCaptureStatus>('inactive')
  const [quickAskError,setQuickAskError]=useState<'conflict'|'storage'>()
  const otherShortcuts=Object.entries(data?.settings.general??{}).flatMap(([key,value])=>key.endsWith('Shortcut')&&typeof value==='string'?[value]:[])
  const quickAskValid=validQuickAskShortcut(quickAskShortcut,otherShortcuts)!==null
  const changeQuickAskShortcut=async(value:string)=>{
    const next=validQuickAskShortcut(value,otherShortcuts)
    if(!next){setQuickAskError('conflict');return false}
    const saved=quickAskShortcutPreference.set(next,otherShortcuts)
    if(saved){setQuickAskShortcut(next);setQuickAskError(undefined)}
    else setQuickAskError('storage')
    return saved
  }
  const toggleQuickAsk=(enabled:boolean)=>{
    if(enabled&&!quickAskValid){setQuickAskError('conflict');return}
    const saved=quickAskPreference.setEnabled(enabled)
    setQuickAskEnabled(saved&&enabled);setQuickAskError(saved?undefined:'storage')
  }
  const openQuickAsk=()=>{
    if(!isNativeQuickAsk()||!data?.settings.general.onboardingCompleted||firstRunNow.current)return
    setSettingsTab(undefined)
    void nativeQuickAsk.open().catch(failure=>setCommandError(errorMessage(failure)))
  }
  const [timeline,setTimeline] = useState(false)
  const [captions,setCaptions] = useState(false)
  const [answer,setAnswer] = useState(0)
  /** Both only while the small window can show what they do. Without it, a key pressed in another app would do something unseen. */
  const can=data?.computer??anyComputer
  usePermissionNavigation(data, !data?.settings.general.onboardingCompleted || !!waiting || firstRun || !!setup || !!settingsTab, () => {
    setSettingsPlace('device-permissions')
    setSettingsTab('privacy')
  })
  const openCaptureSettings = useCallback(() => {
    setSettingsPlace('capture-switch')
    setSettingsTab('privacy')
  }, [])
  useEffect(() => {
    if (!can.capture || !data?.settings.general.onboardingCompleted || waiting || firstRun || setup) return
    window.addEventListener('solum:capture-settings', openCaptureSettings)
    return () => window.removeEventListener('solum:capture-settings', openCaptureSettings)
  }, [can.capture, data?.settings.general.onboardingCompleted, waiting, firstRun, setup, openCaptureSettings])
  const overApps=can.globalKeys&&can.smallWindows&&!!data&&!waiting&&!firstRun&&!data.incognito?.session
  const nativeCaptions=useDeviceShortcut(captionsDevice,data?.settings.general.captionsShortcut,overApps)
  const nativeAnswer=useDeviceShortcut(answerDevice,data?.settings.general.answerShortcut,overApps&&nativeCaptions.enabled)
  // Also while Solum is incognito, where it says why there is no picture (#954).
  const nativeDraw=useGlobalShortcut(registerDrawShortcut,can.system==='mac'&&data&&!waiting&&!firstRun?data.settings.general.freezeShortcut:undefined)
  const openDraw=()=>{ void nativeTimelineWindow.openFreeze().catch(failure=>setCommandError(errorMessage(failure))) }
  const [meeting,setMeeting] = useState<string>()
  /** How often the user wanted to see again what the last crash has cut off. */
  const [stopAsked,setStopAsked] = useState(0)
  /** The run that a notice has led to. */
  const [shownRun,setShownRun] = useState<{jobId:string;runId:string}>()
  /** The name of the meeting that was just recorded. It is only offered, because the user may be writing something by now. */
  const [kept,setKept] = useState('')
  /** The keyboard handler takes the newest one from here. */
  const toggleMeeting = useRef(()=>{})
  /** The same for the key for speaking, where no microphone button is in view. */
  const speakInChat = useRef((_since?:number)=>{})
  /** A click in the menu bar, and whether it said to go incognito or to leave. */
  const incognitoFromTray = useRef<(on:boolean)=>Promise<void>>(async()=>{})
  const incognitoTurn = useRef<Promise<unknown>>(Promise.resolve())
  const timelineNow = useRef(false)
  const timelineOverDialog = useRef(false)
  const [leaving,setLeaving] = useState(false)
  const [incognitoNote,setIncognitoNote] = useState('')
  const heldWords = useHeldWords()
  const theme = useTheme()
  const latest = useRef(0)
  const recordsSnapshot = useRef<Bootstrap|undefined>(undefined)
  const checking = useRef<number|undefined>(undefined)
  const checkedAt = useRef(0)
  const appearanceSave = useRef(Promise.resolve())
  const appearanceVersion = useRef(0)
  const settingsRef = useRef<SolumSettings | undefined>(undefined)
  const workspace = useRef('')
  const workspaceFolder = useRef('')
  const macOverlay = /Mac/.test(navigator.platform) && '__TAURI_INTERNALS__' in window
  const openInspector = useCallback(()=>setInspectorOpen(true),[])

  const loadWorkspace = useCallback(async (quiet:boolean) => {
    if(quiet&&checking.current!==undefined)return
    const request = ++latest.current
    const previous = recordsSnapshot.current
    checking.current=request
    if(!quiet){setError('');setRefreshing(true)}
    try {
      const state = await api.bootstrap(previous,quiet)
      if (request === latest.current) {
        checkedAt.current=Date.now()
        if(quiet&&state===previous)return
        recordsSnapshot.current=state.recordsRevision?state:undefined
        showWorkspace(state.workspaceKey)
        setData(state)
        setWaiting(undefined)
        if(!quiet||state.activity!==previous?.activity)setActivity(state.activity ?? emptyLiveActivity())
        if (workspace.current !== state.workspaceKey) { setChatBeside(false); setTimelineDraftNotice(undefined); setPicked(''); setMemoryPage(undefined); setSearchWords(undefined); setMeeting(undefined); setShownRun(undefined); setKept(''); setOneDbIntent(undefined); setPageWindow(undefined); setRecordWindow(undefined); setPluginWindow(undefined); setOneDb(({start})=>({start:start+1})) }
        workspace.current = state.workspaceKey
        workspaceFolder.current = state.workspaceDir
        settingsRef.current = state.settings
        if(!quiet||state.settings!==previous?.settings)syncSettingsPresentation(state.settings)
        if (!loaded.current) {
          loaded.current = true
          setPage(state.settings.general.defaultLandingView)
          setSidebarOpen(state.settings.appearance.sidebarDefaultOpen && !over('sidebar'))
          setInspectorOpen(state.settings.appearance.inspectorDefaultOpen && !over('inspector'))
        }
        if (offeredSetup.current !== state.workspaceKey) {
          offeredSetup.current = state.workspaceKey
          firstRunNow.current = !state.settings.general.onboardingCompleted
          setFirstRun(firstRunNow.current)
          setSetup(false)
          if(firstRunNow.current)setSettingsTab(undefined)
        }
      }
    } catch (e) {
      if(request!==latest.current)return
      if(e instanceof RecoveryNeeded){
        // The old workspace must not stay live while no DB is open. Stop
        // retained hotkeys/overlays and invalidate old callbacks immediately;
        // neither a pending setup nor a previously approved model is revived.
        firstRunNow.current=true
        nativeTimelineActive.current=false
        settingsRef.current=undefined
        workspace.current='';workspaceFolder.current=''
        recordsSnapshot.current=undefined
        loaded.current=false;offeredSetup.current=''
        timelineNow.current=false;captureNow.current=0;paletteNow.current=undefined;helpNow.current=false
        toggleMeeting.current=()=>{};incognitoFromTray.current=async()=>{}
        showWorkspace(undefined)
        if(e.waiting.workspaceKey)showWorkspace(e.waiting.workspaceKey)
        setData(undefined);setWaiting(e.waiting);setActivity(emptyLiveActivity())
        setFirstRun(false);setSetup(false);setSettingsTab(undefined);setPalette(undefined);setHelp(undefined)
        setTimeline(false);setCapture(0);setCaptions(false);setMeeting(undefined);setMemoryPage(undefined);setSearchWords(undefined)
        setPicked('');setKept('');setTimelineDraftNotice(undefined);setOneDbIntent(undefined);setPageWindow(undefined);setRecordWindow(undefined);setShownRun(undefined)
        setCommandError('')
      }else if(!quiet||!previous)setError(errorMessage(e))
      else checkedAt.current=Date.now()
    } finally {
      if(checking.current===request)checking.current=undefined
      if (!quiet&&request===latest.current)setRefreshing(false)
    }
  },[])
  const refresh = useCallback(()=>loadWorkspace(false),[loadWorkspace])
  useEffect(()=>{
    void refresh()
    const resume=()=>{
      const age=Date.now()-checkedAt.current
      if(recordsSnapshot.current?.resumeRevision&&age>=0&&age<60_000)return
      void loadWorkspace(true)
    }
    const stopFocus=onWindowFocus(resume)
    // Detect an uninstalled program even if the user stays in this window.
    const timer=setInterval(()=>{
      if(document.visibilityState!=='hidden'&&recordsSnapshot.current?.resumeRevision&&Date.now()-checkedAt.current>=50_000)
        void loadWorkspace(true)
    },5_000)
    return ()=>{stopFocus();clearInterval(timer)}
  },[loadWorkspace,refresh])
  useEffect(()=>{
    if (!data?.workspaceKey) return
    const here = apiOf(data.workspaceKey)
    let live = true, seq = 0, current: AbortController | undefined
    const look = async () => {
      // One look at a time, and only the newest one counts, so a slow answer never lands over a newer one.
      if (current) return
      const controller = current = new AbortController(), mine = ++seq
      const timeout = setTimeout(() => controller.abort(), 5000)
      try {
        const next = await here.activity(controller.signal)
        // Every view is drawn again with a new one, so what is the same as before stays the same object.
        if (live && mine === seq) setActivity(before => JSON.stringify(before)===JSON.stringify(next) ? before : next)
      } catch {
        // With no answer nothing is known to be running, so counts from before do not stay up.
        if (live && mine === seq) setActivity(before => JSON.stringify(before)===JSON.stringify(emptyLiveActivity()) ? before : emptyLiveActivity())
      } finally {
        clearTimeout(timeout)
        if (current === controller) current = undefined
      }
    }
    void look()
    const again = () => { if (document.visibilityState !== 'hidden') void look() }
    const timer = setInterval(again, 1500)
    document.addEventListener('visibilitychange', again)
    return () => { live = false; current?.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', again) }
  },[data?.workspaceKey])
  useEffect(()=>{
    // A window that gets narrow would otherwise hide its content behind panels that were beside it.
    const close = ([['sidebar',setSidebarOpen],['inspector',setInspectorOpen]] as const).map(([panel,set])=>{
      const query = window.matchMedia(overlays[panel])
      const onChange = () => { if (query.matches) set(false) }
      query.addEventListener('change',onChange)
      return () => query.removeEventListener('change',onChange)
    })
    return () => close.forEach(stop=>stop())
  },[])
  useEffect(()=>{
    const onKey = (event:KeyboardEvent) => {
      if(firstRunNow.current)return
      const hit = (id:ShortcutId) => !isImeEvent(event) && pressed(event,id,settingsRef.current?.general)
      if (hit('quickCapture')) {
        // Also over another dialog: it takes nothing away there. A key that is held down opens it once.
        event.preventDefault()
        if (!event.repeat) openCapture()
        return
      }
      if (hit('timeline')) {
        event.preventDefault()
        if (!nativeTimelineActive.current && !event.repeat) toggleTimelineFromShortcut()
        return
      }
      if (settingsRef.current && speakKeys(settingsRef.current.general) && hit('speak')) {
        // The microphone button that is in view has taken it already.
        const taken = event.defaultPrevented
        event.preventDefault()
        if (!taken && !event.repeat && !document.querySelector('dialog[open]')) speakInChat.current(event.timeStamp)
        return
      }
      if (canDrawAndAsk() && hit('freeze')) {
        event.preventDefault()
        if (!nativeDraw.active.current && !event.repeat) openDraw()
        return
      }
      if (hit('meeting')) {
        event.preventDefault()
        if (!event.repeat) toggleMeeting.current()
        return
      }
      if (hit('captions')) {
        event.preventDefault()
        if (!event.repeat && !nativeCaptions.active.current) setCaptions(open=>!open)
        return
      }
      if (hit('answer')) {
        event.preventDefault()
        // It opens the captions first, because there one chooses who hears what.
        if (!event.repeat && !nativeAnswer.active.current) askForAnswer()
        return
      }
      const paletteMode = paletteShortcut(event)
      if (paletteMode && !isImeEvent(event)) {
        // Works from every view and while typing, and the same shortcut closes the palette again.
        event.preventDefault()
        // Not over another dialog: a record that is being edited there would lose its text.
        if (event.repeat || !paletteNow.current && document.querySelector('dialog[open]')) return
        if (paletteNow.current===paletteMode) closePalette()
        else openPalette(paletteMode)
        return
      }
      if(hit('settings')) {
        // Also a key that is held down: what the page leaves goes to the menu of the Mac app, which would open it again.
        event.preventDefault();if(event.repeat)return
        const settings=document.querySelector('dialog.settings-window[open]');if(settings)settings.dispatchEvent(new Event('solum:settings-close-request'));else setSettingsTab('general');return
      }
      if (hit('help') && !document.activeElement?.closest('input,textarea,select,[contenteditable]')) {
        event.preventDefault()
        if (!event.repeat) openHelp('shortcuts')
        return
      }
      // Escape inside the palette belongs to the palette, not to Settings behind it.
      if(hit('close') && !paletteNow.current && !captureNow.current && !helpNow.current) {const settings=document.querySelector('dialog.settings-window[open]');if(settings){event.preventDefault();settings.dispatchEvent(new Event('solum:settings-close-request'))}}
      if (event.repeat) return
      if(hit('sidebar')) {event.preventDefault();setSidebarOpen(value=>!value)}
      if(hit('inspector') && inspectorToggle.current) {event.preventDefault();inspectorToggle.current.click()}
    }
    const toggleTimelineFromShortcut=()=>{
      showTimeline(!timelineNow.current)
    }
    const nativeTimelineToggle=()=>{
      if(!firstRunNow.current&&nativeTimelineActive.current) toggleTimelineFromShortcut()
    }
    const askForAnswer=()=>{ setCaptions(true);setAnswer(count=>count+1) }
    const captionsFromAnywhere=()=>{ if(!firstRunNow.current&&nativeCaptions.active.current) setCaptions(open=>!open) }
    const answerFromAnywhere=()=>{ if(!firstRunNow.current&&nativeAnswer.active.current) askForAnswer() }
    const nativeFallback=()=>{if(!firstRunNow.current)setCapture(++captureNow.current)}
    window.addEventListener('keydown',onKey)
    window.addEventListener('solum:quick-capture-fallback',nativeFallback)
    window.addEventListener('solum:native-timeline-toggle',nativeTimelineToggle)
    window.addEventListener('solum:native-captions',captionsFromAnywhere)
    window.addEventListener('solum:native-answer',answerFromAnywhere)
    const trayTimeline=()=>{if(!firstRunNow.current)showTimeline(true)}
    // Its own small window, as with the key that works in every app. This one stays as it is.
    const trayNote=()=>{if(!firstRunNow.current)void nativeQuickCapture.open().catch(nativeFallback)}
    window.addEventListener('solum:tray-open-note',trayNote)
    const trayRefresh=()=>{ void refresh() }
    window.addEventListener('solum:tray-open-timeline',trayTimeline)
    window.addEventListener('solum:tray-refresh',trayRefresh)
    const trayIncognito=(event:Event)=>{if(!firstRunNow.current)void incognitoFromTray.current((event as CustomEvent<boolean>).detail)}
    window.addEventListener('solum:tray-incognito',trayIncognito)
    window.addEventListener('solum:tray-end-recording',recorder.stop)
    return ()=>{window.removeEventListener('solum:tray-end-recording',recorder.stop);window.removeEventListener('solum:tray-incognito',trayIncognito);window.removeEventListener('solum:tray-open-note',trayNote);window.removeEventListener('solum:native-captions',captionsFromAnywhere);window.removeEventListener('solum:native-answer',answerFromAnywhere);window.removeEventListener('keydown',onKey);window.removeEventListener('solum:quick-capture-fallback',nativeFallback);window.removeEventListener('solum:native-timeline-toggle',nativeTimelineToggle);window.removeEventListener('solum:tray-open-timeline',trayTimeline);window.removeEventListener('solum:tray-refresh',trayRefresh)}
  },[])

  // Not during Setup, like the keys. Settings that are open stay as they are.
  useEffect(()=>onAppMenu({
    settings:()=>{if(!firstRunNow.current)setSettingsTab(tab=>tab??'general')},
    help:()=>{if(!firstRunNow.current)openHelp('basics:models')},
    shortcuts:()=>{if(!firstRunNow.current)openHelp('shortcuts')},
  }),[])

  const shownKey=data?.workspaceKey
  useEffect(()=>{
    if(shownKey===undefined) return
    // Another window can go incognito or leave it, and nobody may have to press anything here to see that.
    const timer=setInterval(()=>{
      // A window that listens has to know it also while nobody looks at it.
      if(document.visibilityState==='hidden'&&!microphone.used()) return
      const asked=latest.current
      apiOf(shownKey).incognito().then(({incognito})=>{ if(asked===latest.current) showIncognito(incognito) },()=>{})
    },INCOGNITO_MS)
    return ()=>clearInterval(timer)
  },[shownKey])
  const incognitoSince=data?.incognito?.session?.id
  useEffect(()=>{
    // Going in and coming out. solumd has ended a recording already, and the microphone closes here at once, not with the next piece that
    // is refused. The captions end too: who listens on, or again, is for the user to say, and what was said in there goes no further.
    microphone.end('incognito')
    if(incognitoSince===undefined) setLeaving(false)
  },[incognitoSince])
  useEffect(()=>{
    if(!nativeSetupAvailable()||(!firstRun&&!setupWindowRequested.current))return
    setupWindowRequested.current=firstRun
    setupWindowQueue.current=setupWindowQueue.current.then(()=>setNativeSetupWindow(firstRun)).catch(()=>{})
  },[firstRun])

  const quickCaptureShortcut=data?.settings.general.quickCaptureShortcut
  useEffect(()=>{
    if(!isNativeQuickCapture()||!quickCaptureShortcut&&!waiting)return
    void nativeQuickCapture.register(can.globalKeys&&!waiting&&!firstRun&&nativeCaptureEnabled?quickCaptureShortcut??null:null,setNativeCaptureStatus)
  },[quickCaptureShortcut,nativeCaptureEnabled,firstRun,waiting?.workspaceKey,can.globalKeys])
  const [timelineAttempt, retryTimeline] = useState(0)
  const [askAttempt, retryAsk] = useState(0)
  const [dismissedShortcut, dismissShortcut] = useState<string>()
  const timelineShortcut=data?.settings.general.globalShortcut
  useEffect(()=>{
    if(!isNativeQuickCapture()||!timelineShortcut&&!waiting)return
    void nativeTimeline.register(can.globalKeys&&!waiting&&!firstRun&&nativeTimelineEnabled?timelineShortcut??null:null,status=>{
      nativeTimelineActive.current=!firstRunNow.current&&status==='active'
      setNativeTimelineStatus(status)
    })
  },[timelineShortcut,nativeTimelineEnabled,firstRun,waiting?.workspaceKey,can.globalKeys,timelineAttempt])
  const quickAskReady=!!data?.settings.general.onboardingCompleted&&!firstRun
  useEffect(()=>{
    if(!isNativeQuickAsk())return
    void nativeQuickAsk.register(quickAskReady&&quickAskEnabled&&quickAskValid?quickAskShortcut:null,setQuickAskStatus)
  },[quickAskReady,quickAskEnabled,quickAskShortcut,quickAskValid,askAttempt])
  const failedShortcut = nativeTimelineStatus === 'fallback' && nativeTimelineEnabled && timelineShortcut
    ? {key: 'timeline-' + timelineShortcut, name: t('Timeline'), retry: () => retryTimeline(n => n + 1)}
    : quickAskStatus === 'fallback' && quickAskEnabled && quickAskValid
      ? {key: 'ask-' + quickAskShortcut, name: t('Quick Ask'), retry: () => retryAsk(n => n + 1)}
      : undefined
  useEffect(() => { if (!failedShortcut) dismissShortcut(undefined) }, [failedShortcut?.key])
  const quickWriteStatus=useQuickWriteShortcuts(data?.settings.general,quickAskReady&&!waiting)
  useEffect(()=>{
    if(!isNativeQuickCapture())return
    void publishTrayLabels(trayLabels(key=>t(key))).catch(()=>{})
  },[locale])
  const openCapture = () => {
    const local=quickCaptures.get(workspace.current)
    // If a native-open failure left a local draft, finish it here before trying another webview.
    if(!isNativeQuickCapture()||captureNow.current||local.text||local.tags||local.dueDate||local.saving||quickCaptures.before(workspaceFolder.current,workspace.current)){setCapture(++captureNow.current);return}
    if(nativeOpening.current)return
    nativeOpening.current=true
    void nativeQuickCapture.open().catch(()=>setCapture(++captureNow.current)).finally(()=>{nativeOpening.current=false})
  }
  const showTimeline = (open: boolean) => {
    if(open && usesManagedDaemon() && isApplePlatform()){
      void nativeTimelineWindow.open().catch(failure=>setCommandError(errorMessage(failure)));return
    }
    // A record would replace the editor underneath and discard its unfinished work.
    timelineOverDialog.current = open && !!document.querySelector('dialog[open]')
    timelineNow.current = open;setTimeline(open);setTimelineStart(undefined)
  }
  const closeCapture = () => { captureNow.current = 0;setCapture(0) }
  function openPalette(mode: PaletteMode) {
    setCommandError('')
    if (!paletteNow.current) paletteReturn.current = document.activeElement as HTMLElement | null
    paletteNow.current = mode
    setPalette(mode)
  }
  /** What was opened meanwhile keeps the focus (a record dialog, the search field, or the heading of the view that was chosen). */
  const giveBack = (target?: HTMLElement|null) => requestAnimationFrame(()=>{
    const active = document.activeElement
    const fellBack = !active || active === document.body || active === document.documentElement
    if (target?.isConnected && !document.querySelector('dialog[open]') && fellBack) target.focus()
  })
  function closePalette() {
    const target = paletteReturn.current
    paletteReturn.current = null
    paletteNow.current = undefined
    setPalette(undefined)
    giveBack(target)
  }
  function openHelp(place: HelpPlace) {
    // The palette closes when it has opened this, so what had the focus before it gets it back.
    if (!helpNow.current) helpReturn.current = paletteNow.current ? paletteReturn.current : document.activeElement as HTMLElement | null
    helpNow.current = true
    setHelp(place)
  }
  function closeHelp() {
    const target = helpReturn.current
    helpReturn.current = null
    helpNow.current = false
    setHelp(undefined)
    requestAnimationFrame(()=>{ if (target?.isConnected && !helpNow.current) target.focus() })
  }
  async function once(key: string, work: () => Promise<unknown>) {
    if (inFlight.current.has(key)) throw new Error(t('This is still running.'))
    setRunning(inFlight.current = new Set([...inFlight.current,key]))
    try { await work() }
    finally { setRunning(inFlight.current = new Set([...inFlight.current].filter(other=>other!==key))) }
  }
  /** After choosing another view, focus its heading unless something else was given focus in the same turn. */
  const focusHeading = () => {
    // A palette that closes gives the focus back to where it was opened from.
    const from = [document.activeElement,paletteReturn.current]
    requestAnimationFrame(()=>{
      const active = document.activeElement
      // A control that was focused on purpose after the choice (another toolbar button, a field) keeps that focus.
      const untouched = from.includes(active) || !active || active === document.body || active === document.documentElement
      if (untouched && heading.current?.isConnected) heading.current.focus()
    })
  }
  const showView = (view: Page, moveFocus = false) => { setPage(view); if(view!=='Dashboard')setChatBeside(false); setPageWindow(undefined); setMemoryPage(undefined); setShownRun(undefined); if (over('sidebar')) setSidebarOpen(false); if (moveFocus) focusHeading() }

  function showIncognito(incognito: IncognitoState) {
    setData(previous=>previous&&JSON.stringify(previous.incognito)!==JSON.stringify(incognito)?{...previous,incognito}:previous)
  }
  /** Also changes what a session may read. Answers with what the user has to be told. */
  async function enterIncognito(reads: boolean, began = !data?.incognito?.session) {
    const {incognito,ended}=await apiOf(workspace.current).enterIncognito(reads)
    let note=''
    showIncognito(incognito)
    if(began) {
      const texts: [keyof IncognitoEnded,MessageKey][] = [['recording','The recording of the meeting was ended. What came until then is kept.'],['import','The import was stopped. What came until then is kept, and it can go on later.'],
        ['jobs','A job that was running is cut short.'],['calls','A call of a tool that waited for you was dropped.']]
      note=texts.filter(([key])=>ended[key]).map(([,text])=>t(text)).join(' ')
      setIncognitoNote(note)
    }
    await refresh()
    return note
  }
  /**
   * From the menu bar and from the command palette. solumd says first what is on now: another window or the menu can have been faster,
   * and to begin a session again would change what it may read. Leaving is only asked for here.
   */
  async function switchIncognito(on: boolean) {
    const {incognito}=await apiOf(workspace.current).incognito()
    showIncognito(incognito)
    if(on===!!incognito.session) return ''
    if(on) return enterIncognito(true,true)
    setLeaving(true)
    return ''
  }
  /**
   * One after the other. Each says what it wants to have and not only that it is another, so it can wait, and a click on "leave" is not
   * lost because the one before still looks everything up again. One that waited while another workspace was opened was not meant for that.
   */
  function incognitoInTurn(on: boolean): Promise<string> {
    const asked=workspace.current
    const turn=incognitoTurn.current.then(async()=>{
      let note=''
      if(workspace.current===asked) await once('incognito',async()=>{ note=await switchIncognito(on) })
      return note
    })
    incognitoTurn.current=turn.catch(()=>{})
    return turn
  }
  function applySettings(settings: SolumSettings) {
    const previousSettings = settingsRef.current
    settingsRef.current = settings
    // The limit, the reset day and the warning mark all change what the budget shows.
    if (previousSettings && (previousSettings.models.monthlyBudgetUsd !== settings.models.monthlyBudgetUsd || JSON.stringify(previousSettings.usage) !== JSON.stringify(settings.usage))) {
      void apiOf(workspace.current).usage().then(({budget,limits}) => {
        if (settingsRef.current === settings) setData(previous => previous ? {...previous, budget, limits} : previous)
      }).catch(failure => { if (settingsRef.current === settings) setError(errorMessage(failure)) })
    }
    ++latest.current // Ignore a bootstrap snapshot that started before this save.
    setRefreshing(false)
    setData(previous=>previous ? {...previous, settings, activeMemorySystem:settings.memory.activeSystem,
      exclusionRules:{excludeApps:settings.privacy.excludeApps,excludeNotifications:{apps:settings.privacy.excludeNotificationApps,keywords:settings.privacy.excludeNotificationKeywords}},
      capture:settings.connections.repriseCaptureEnabled?previous.capture:{...previous.capture,state:'off'},
    } : previous)
  }
  function saveAppearance(patch: Partial<SolumSettings['appearance']>) {
    if (!data) return Promise.resolve()
    const version=++appearanceVersion.current
    const previous=settingsRef.current ?? data.settings
    const here=apiOf(data.workspaceKey)
    const optimistic={...previous,appearance:{...previous.appearance,theme:theme.mode,accent:theme.accent,density:theme.density,reducedMotion:theme.reducedMotion,highContrast:theme.highContrast,textSize:theme.textSize,...patch}}
    syncSettingsPresentation(optimistic)
    appearanceSave.current=appearanceSave.current.then(async()=>{
      try {
        const result=await here.updateSettings({appearance:patch})
        applySettings(result.settings)
        if(version===appearanceVersion.current) syncSettingsPresentation(result.settings)
      } catch(failure) {
        // The other workspace has its own appearance, and has it on the screen already.
        if(failure instanceof WorkspaceGone) return
        if(version===appearanceVersion.current) syncSettingsPresentation(settingsRef.current ?? previous)
        setError(errorMessage(failure))
      }
    })
    return appearanceSave.current
  }

  useEffect(()=>{
    if(!usesManagedDaemon()||!isApplePlatform()||!data)return
    let live=true
    const stops:(()=>void)[]=[]
    const listenTo=async()=>{
      const {listen}=await import('@tauri-apps/api/event')
      for(const [event,action] of [
        ['solum:timeline-home',()=>focusComposer()],
        ['solum:timeline-draft-unsynced',()=>setTimelineDraftNotice('unsynced')],
        ['solum:timeline-draft-expired',()=>setTimelineDraftNotice('expired')],
        ['solum:timeline-draft-synced',()=>setTimelineDraftNotice(undefined)],
      ] as const){
        const stop=await listen(event,()=>{if(live&&workspace.current===data.workspaceKey)action()})
        if(live)stops.push(stop);else stop()
      }
    }
    void listenTo().catch(()=>{})
    return()=>{live=false;stops.forEach(stop=>stop())}
  },[data?.workspaceKey])
  if(waiting)return <RecoveryScreen waiting={waiting} refresh={refresh} refreshing={refreshing} problem={error}/>
  if (!data) return <main className="loading-screen" data-tauri-drag-region>
    <Mark width={40}/>
    {error ? <>
      <h1>{t('Couldn’t load your workspace')}</h1>
      <p className="muted">{usesManagedDaemon()?t('Solum sends no workspace request until its native connection is verified.'):t('Check that solumd is running at {endpoint}.',{endpoint})}</p>
      <p role="alert">{error}</p>
      <button className="btn primary" onClick={refresh}><RefreshCw/>{t('Retry')}</button>
    </> : <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Loading workspace…')}</p>}
  </main>

  const here = apiOf(data.workspaceKey)
  const defaultModel = defaultModelOf(data.settings.models)
  // First-run is its own presentation in the trusted main renderer: no workspace
  // views, notices, history, recording controls or settings are mounted behind it.
  if(firstRun) return <WorkspaceApi value={here}><OnboardingModal key={'first-run '+data.workspaceKey} data={data} refresh={refresh} defaultModel={defaultModel} firstRun close={()=>{}} complete={(verified,histories)=>{
    if(workspace.current!==verified.workspaceKey||!verified.settings.general.onboardingCompleted)return
    firstRunNow.current=false
    setFirstRun(false)
    // Onboarding is a distinct accepted load; do not reuse a separately returned snapshot across it.
    recordsSnapshot.current=undefined
    setData(current=>current?.workspaceKey===verified.workspaceKey&&!current.settings.general.onboardingCompleted?verified:current)
    setSettingsTab(histories?'memory':undefined)
  }}/></WorkspaceApi>
  // The settings are here, and the first page is still being set: the window keeps its empty frame, not Home (#939).
  if (page === undefined) return <main className="loading-screen" data-tauri-drag-region>
    <Mark width={40}/>
    <p role="status" className="muted flex items-center gap-2"><LoaderCircle className="animate-spin"/>{t('Loading workspace…')}</p>
  </main>
  const modelId = picked || defaultModel
  const openView = (view?:string) => setOneDb(({start})=>({view,start:start+1}))
  const openLog = () => { recoveryPlace.wanted = true;setSettingsTab('advanced') }
  const pinnedView = data.savedViews.find(view=>view.pinned&&view.id===oneDb.view)?.id
  const recordMeeting = (name = '', own?: string) => {
    // Before the microphone is asked for. solumd refuses it all the same.
    if (data.incognito?.session) { setCommandError(t('Solum is incognito, so it records nothing. Leave that first.')); return }
    const {workspaceKey} = data
    const title = name || t('Meeting on {time}',{time:new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'}).format(Date.now())})
    void recorder.start(here,workspaceKey,title,async record=>{
      if (workspace.current!==workspaceKey) return
      if (!record) { if (!recorder.get().problem) setCommandError(t('Nothing was recorded, so no meeting was made.')); return }
      setMeeting(record.id)
      await refresh()
      if (workspace.current===workspaceKey) setKept(record.title)
    },data.settings.appearance.captionSpoken||data.settings.general.voiceLanguage||undefined,own)
  }
  const windowBack = () => paletteNow.current ? paletteReturn.current : null
  /** A page over the one that is shown, which stays as it is behind it. On that page itself there is nothing to open. */
  const openPage = (view: WindowPage, part: PartOfPage = {}) => {
    if (view===page) { showView(view,!part.memory);setMemoryPage(part.memory) }
    else setPageWindow({...part,page:view,back:windowBack()})
  }
  const closePage = () => { setPageWindow(undefined);setMeetingPlace(undefined);giveBack(pageWindow?.back) }
  const closeRecord = () => { setRecordWindow(undefined);giveBack(recordWindow?.back) }
  /** One DB has a window of its own, which knows the list behind it. */
  const openForm = (intent: OneDbIntent) => { if (page==='One DB'&&!pageWindow) setOneDbIntent(intent); else setRecordWindow({intent,back:windowBack()}) }
  const openRecord = (id: string) => {
    setCommandError('')
    // That it is gone is said on the page, so nothing stays over it then.
    void paletteActions.openRecord(id).catch(failure=>{ setPageWindow(undefined);setCommandError(errorMessage(failure)) })
  }
  /** Where a notice, a card of the dashboard or what a crash has cut off leads. `id` is a record, or the run of a job. */
  const openPlace = (next: NoticePage|WayOn, id?: string, jobId?: string) => {
    if (next==='Stop') setStopAsked(count=>count+1)
    else if (next==='Log') openLog()
    else if (next==='Models') setSettingsTab('models')
    else if (next==='Capture') openCaptureSettings()
    else if (next==='Storage'||next==='Import') setSettingsTab('advanced')
    else if (next==='One DB'&&id) openRecord(id)
    else {
      if (next==='Home') showChat()
      else if (next==='Dashboard'||next==='One DB') showView(next,true)
      else if (next==='Scheduler'&&id&&jobId) setShownRun({jobId,runId:id})
      else { if (next==='Meetings'&&id) setMeeting(id); openPage(next,{job:jobId}) }
      void refresh()
    }
  }
  /** What it opens takes the focus to the exact place itself. Always in this window: the timeline over the other apps cannot be told where to begin. */
  const openSource = async (place: AnswerPlace) => {
    setCommandError('');timelineNow.current = place.kind==='capture';setTimeline(place.kind==='capture')
    try {
      if (place.kind==='capture') setTimelineStart({id:place.id,at:place.at})
      else if (place.kind==='meeting' && data.records.some(({id})=>id===place.id)) { setMeeting(place.id);setMeetingPlace({id:place.id,ms:place.ms});openPage('Meetings') }
      else if (place.kind==='memory') {
        if (data.memoryStatuses.find(({kind})=>kind===data.activeMemorySystem)?.instance!==place.instance) throw new Error(t('This page is in another memory. Switch to that memory to open it.'))
        openPage('Memory',{memory:{path:place.path,instance:place.instance,line:place.line}})
      } else await paletteActions.openRecord(place.id)
    } catch (failure) { setCommandError(errorMessage(failure)) }
  }
  const searchAll = (query = '') => { if (page && page!=='Search') setBeforeSearch(page); setSearchWords({query}); showView('Search',!!query) }
  /** In this window, as for a source of an answer. */
  const showMoment = (moment: Moment) => { setCommandError('');timelineNow.current = true;setTimeline(true);setTimelineStart(moment) }
  /** A moment that a record is linked to, or an old link to a capture (issue 957): the Timeline opens at its place, not a form of One DB. */
  const openMomentRecord = (record: Bootstrap['records'][number]) => showMoment(momentOf({ recordId: record.id, type: 'capture', title: record.title, at: record.startAt ?? record.createdAt, excerpt: '', inText: false, score: 0 }))
  toggleMeeting.current = () => {
    const {step} = recorder.get()
    if (step==='recording' || step==='paused') recorder.stop()
    else if (step==='off') recordMeeting()
  }
  incognitoFromTray.current = async on => {
    setCommandError('')
    // Nothing may lie over the question, which is in the page.
    if (!on) { setSettingsTab(undefined); setPageWindow(undefined); setShownRun(undefined); if (paletteNow.current) closePalette(); if (helpNow.current) closeHelp(); if (timelineNow.current) showTimeline(false) }
    try {
      const note = await incognitoInTurn(on)
      // The window can be hidden. What had to end, and what went wrong, has to be seen.
      if (note) void showWindow()
    } catch (failure) { setCommandError(errorMessage(failure)); void showWindow() }
  }
  const {general} = data.settings
  const shown = (id: ShortcutId) => ' ('+shownKeys(id,general)[0]+')'
  const toComposer = () => { requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('[data-home-composer]')?.focus()) }
  const focusComposer = () => { showView('Home'); toComposer() }
  /** The same chat, without leaving the dashboard for it. */
  const showChat = () => { if (page!=='Dashboard') { focusComposer(); return } setPageWindow(undefined);setChatBeside(true);toComposer() }
  const beside = page==='Dashboard'&&chatBeside
  const hears = !!data.speaksHere || voiceSpeech.supported()
  speakInChat.current = since => {
    if (!hears) return
    speakSoon(since===undefined?undefined:{shortcut:general.voiceShortcut,since})
    if (page === 'Dashboard') setChatBeside(true); else showView('Home')
  }
  const closeBeside = () => { setChatBeside(false); requestAnimationFrame(()=>chatButton.current?.focus()) }
  const memoryAt = (path: string) => {
    const memory=data.memoryStatuses.find(status=>status.kind===data.activeMemorySystem)
    return memory?.instance && !memory.unavailableDir && !memory.problem ? {path,instance:memory.instance} : undefined
  }
  const paletteActions: PaletteActions = {
    goToView: view => { openView(); showView(view as Page,true) },
    openSettings: tab => setSettingsTab(tab),
    openRecord: async id => {
      // An older capture is not among the records that the app holds.
      const record = data.records.find(item=>item.id===id) ?? (await here.recordsOf([id])).records[0]
      if (!record) throw new Error(t('This record is no longer there.'))
      // A capture of the screen is a moment (issue 957): a link to it opens the Timeline at its place, not a form of One DB.
      if (record.type === 'capture') { openMomentRecord(record); return }
      openForm({kind:'record',record})
    },
    openMoment: hit => showMoment(momentOf(hit)),
    newRecord: () => openForm({kind:'new'}),
    quickCapture: openCapture,
    ...(isNativeQuickAsk()&&{quickAsk:{open:openQuickAsk,...(quickAskEnabled&&quickAskValid&&{keys:formatShortcut(quickAskShortcut,isApplePlatform())})}}),
    ...(hears&&{speak:()=>speakInChat.current()}),
    timeline: () => showTimeline(true),
    // A moment later, so that the palette is not in the picture any more.
    ...(canDrawAndAsk() && { draw: () => { setTimeout(openDraw, 100) } }),
    meeting: () => toggleMeeting.current(),
    captions: () => setCaptions(open=>!open),
    openMemoryPage: ({path}) => { const memory=memoryAt(path); if (memory) openPage('Memory',{memory}) },
    /** Begins it for all of Solum, or asks before it ends. */
    incognito: () => incognitoInTurn(!data.incognito?.session),
    openSearch: focusComposer,
    searchAll,
    toggleTheme: () => once('theme',()=>saveAppearance({theme: theme.resolved==='dark' ? 'light' : 'dark'})),
    switchLanguage: language => once('language',async()=>applySettings((await here.updateSettings({general:{language}})).settings)),
    refresh: () => once('refresh',refresh),
    toggleSidebar: () => setSidebarOpen(value=>!value),
    toggleInspector: () => setInspectorOpen(value=>!value),
    openHelp,
    runJob: id => once('job:'+id,async()=>{ await here.run(id); await refresh() }),
    // After a refusal too: what the palette shows is old then.
    switchMemory: (kind,instance) => once('memory',async()=>{ try { await here.switchMemory(kind,instance); setMemoryPage(undefined) } finally { await refresh() } }),
    runPlugin: (plugin,command) => once('plugin:'+plugin.id+':'+command,async()=>{
      const {workspaceKey} = data
      try {
        const {outcome} = await here.runPluginCommand(plugin.id,command)
        if (workspace.current===workspaceKey) setPluginWindow({plugin,show:outcome&&'panel' in outcome?outcome:{command,message:outcome?.message}})
      } finally { await refresh() }
    }),
    stale: refresh,
    failed: setCommandError,
  }
  const sections = sidebarSections(sidebarPresets.layout)
  /** The saved view on the screen, when the sidebar shows an item of its own for it. */
  const viewHere = page==='One DB'&&sections.some(({items})=>items.some(({target})=>target.kind==='view'&&target.viewId===oneDb.view)) ? oneDb.view : undefined
  async function foldSection(id:string,folded:boolean) {
    const {workspaceKey}=data!
    const {status,layout,save,reload}=sidebarPresets
    if(status==='loading'||status==='saving') return
    if(status==='ready'&&await save(setSidebarSectionCollapsed(layout,id,folded))) return
    if(workspace.current!==workspaceKey) return
    setCommandError(t('The sidebar could not be saved. Try it again.'))
    void reload()
  }
  function openSidebarItem(target:SidebarTarget) {
    const commands:Record<SidebarCommand,()=>void> = {'action:new-record':paletteActions.newRecord,'action:quick-capture':paletteActions.quickCapture,'action:timeline':paletteActions.timeline,'action:captions':paletteActions.captions}
    setCommandError('')
    if(over('sidebar')) setSidebarOpen(false)
    if(target.kind==='settings') setSettingsTab(target.tab)
    else if(target.kind==='view') {showView('One DB',true);openView(target.viewId);void refresh()}
    else if(target.kind==='record') openRecord(target.recordId)
    else if(target.kind==='memory') {const memory=memoryAt(target.path);if(memory){showView('Memory',true);setMemoryPage(memory)}}
    // The page, because a press in the sidebar should not start a job.
    else if(target.kind==='job') {showView('Scheduler',true);void refresh()}
    else if(target.kind==='command') commands[target.commandId as SidebarCommand]?.()
  }
  const props = {data,refresh,inspector,openInspector,openModels:()=>setSettingsTab('models')}
  const chooseMemory = () => { openedConnection.set({source:'memory',account:''});openPlace('Connections') }
  /** A page that can lie over another one too, where it has the same parts. */
  const pageView = (view: Page, {job,memory}: PartOfPage) => {
    switch (view) {
      case 'Memory': return <MemoryView {...props} page={memory} openSearch={showChat} openSettings={()=>setSettingsTab('memory')} chooseMemory={chooseMemory}/>
      case 'Scheduler': return <SchedulerView {...props} only={job}/>
      case 'Connections': return <ConnectionsView {...props}/>
      case 'Security': return <SecurityView {...props}/>
      case 'Usage': return <><div className="usage-tabs"><SegmentedControl label={t('Usage')} value={usageTab} onChange={setUsageTab} options={[{value:'usage',label:t('Usage')},{value:'sent',label:t('What leaves your computer')}]}/></div>
        <div key={usageTab} className="page usage-page" role="region" aria-label={t(usageTab==='usage'?'Usage overview':'What leaves your computer')} tabIndex={0}>
          {usageTab==='sent' ? <SentView models={data.models} privacy={data.settings.privacy} openSettings={()=>setSettingsTab('privacy')}/>
            : <Suspense fallback={<p role="status">{t('Loading usage…')}</p>}><UsageView {...props} live={quotaStatus.results} quotaCheck={quotaStatus} openModelSettings={()=>setSettingsTab('models')}/></Suspense>}
        </div></>
      default: return null
    }
  }
  const windowJob = pageWindow?.job && data.jobs.find(({id})=>id===pageWindow.job)
  const current = page==='Dashboard' ? firstScreen : page==='Search' ? searchPage : navigation.find(item=>item.label===page)!
  const identity=assistantIdentity(data.settings.general), homeName=identity.assistantName||t('Home')
  const displayPage=page==='Home'?homeName:t(page)
  return <WorkspaceApi value={here}><ComputerHere value={can}><OpenReport value={()=>openHelp('report')}><SidebarPresetsContext.Provider value={sidebarPresets}><div className="workspace-window" data-macos-overlay={macOverlay}>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus() }}>{t('Skip to main content')}</a>
    <aside id="workspace-sidebar" className={'sidebar '+(macOverlay?'pt-9':'')} hidden={!sidebarOpen} aria-label={t('Sidebar')}>
      <div className="brand" data-tauri-drag-region="deep"><Mark width={25}/><span>Solum</span></div>
      <nav aria-label={t('Workspace navigation')}>
        <button className="source-row" aria-current={page==='Dashboard'?'page':undefined} onClick={()=>{showView('Dashboard',true);void refresh()}}><LayoutDashboard/><span className="truncate">{t('Dashboard')}</span></button>
        {sections.map(group=><div className="nav-group" key={group.id}>
          <h2><button type="button" className="group flex w-full items-center gap-1 uppercase text-start" aria-expanded={!group.collapsed} onClick={()=>void foldSection(group.id,!group.collapsed)}>
            <span className="truncate" dir="auto">{group.name??(group.id==='workspace'?t('Workspace'):group.id==='automation'?t('Automation'):t('Sidebar'))}</span>
            {group.collapsed?<ChevronRight aria-hidden="true" className="size-[11px]"/>:<ChevronDown aria-hidden="true" className="size-[11px] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"/>}</button></h2>
          {group.items.map(item=>{
            const pageId=item.target.kind==='page'?item.target.page:undefined
            const nav=navigation.find(candidate=>(candidate.label==='One DB'?'onedb':candidate.label.toLowerCase())===pageId)
            if(!nav){
              const {name,icon:Icon}=sidebarTarget(item.target,data,t),text=<span className="truncate" dir="auto">{item.label??name??t('Unavailable sidebar item')}</span>
              if(!name)return <button type="button" className="source-row" disabled key={item.id}>{text}<span className="sr-only">{t('Unavailable')}</span></button>
              if(item.target.kind==='link')return <a className="source-row" key={item.id} href={item.target.url} title={item.target.url} target="_blank" rel="noreferrer"><Icon/>{text}</a>
              return <button type="button" className="source-row" key={item.id} aria-current={item.target.kind==='view'&&item.target.viewId===viewHere?'page':undefined} onClick={()=>openSidebarItem(item.target)}><Icon/>{text}</button>
            }
            const {label,icon:Icon}=nav
            return <Fragment key={item.id}><button className="source-row" aria-current={page===label&&!(label==='One DB'&&(pinnedView||viewHere))?'page':undefined}
            onClick={()=>{showView(label,true);openView();void refresh()}}>{label==='Home'?<AssistantAvatar icon={identity.assistantIcon} size={15}/>:<Icon/>}<span className="truncate" dir="auto">{item.label??(label==='Home'?homeName:t(label))}</span></button>
            {label==='One DB' && data.savedViews.filter(view=>view.pinned).map(view=><button className="source-row !pl-7" key={view.id} aria-current={page===label&&!viewHere&&pinnedView===view.id?'page':undefined}
              onClick={()=>{showView(label,true);openView(view.id);void refresh()}}><Pin/><span className="truncate">{view.name}</span></button>)}
          </Fragment>})}
        </div>)}
      </nav>
      <footer className="sidebar-footer">
        <CompactUsage data={data} live={quotaStatus.results} current={page==='Usage'} open={()=>showView('Usage',true)}/>
        <button className="source-row settings-entry" aria-keyshortcuts={ariaKeys('settings',general)} onClick={()=>setSettingsTab('general')}><Settings2/><span>{t('Settings')}</span><kbd>{shownKeys('settings',general)[0]}</kbd></button>
        <div className="daemon-row"><StatusDot tone={error?'warning':'success'}/><span>{t(error?'Connection interrupted':'Daemon connected')}</span></div>
      </footer>
    </aside>
    <div className="workspace-main">
      <header className="unified-toolbar" data-tauri-drag-region="deep" data-sidebar-hidden={!sidebarOpen}>
        <button className="icon" title={t('Toggle sidebar')+shown('sidebar')} aria-label={t('Toggle sidebar')} aria-keyshortcuts={ariaKeys('sidebar',general)} aria-controls="workspace-sidebar" aria-expanded={sidebarOpen} onClick={()=>setSidebarOpen(value=>!value)}><PanelLeft/></button>
        <div className="toolbar-heading"><h1 ref={heading} tabIndex={-1}>{page==='Home'&&<AssistantAvatar icon={identity.assistantIcon} size={18}/>}<span className="truncate" dir="auto">{displayPage}</span></h1><span>{t(current.subtitle)}</span></div>
        <div className="toolbar-actions">
          {data.settings?.privacy?.privateMode&&<button type="button" className="running-indicator" title={t('Private mode is on. Press to see what it does.')} onClick={()=>setSettingsTab('privacy')}><ShieldCheck size={14} aria-hidden="true"/><span>{t('Private mode')}</span></button>}
          <RunningIndicator activity={activity} open={()=>{ showView('Home',true); setInspectorOpen(true) }}/>
          <button className="command-palette-trigger" aria-keyshortcuts={ariaKeys('palette',general)} aria-haspopup="dialog"
            title={t('Open command palette')} onClick={()=>openPalette('commands')}>
            <Search/><span>{t('Search')}</span><kbd>{shownKeys('palette',general)[0]}</kbd><span className="sr-only">{t('Open command palette')}</span></button>
          <RecordingBar/>
          <button className="icon" aria-label={t('Quick note')} aria-haspopup="dialog" title={t('Quick note')+shown('quickCapture')} onClick={openCapture}><SquarePen/></button>
          <button className="icon" aria-label={t('Timeline')} aria-haspopup="dialog" title={t('Timeline')+shown('timeline')} onClick={()=>showTimeline(true)}><History/></button>
          <button className="icon" aria-label={t('Live captions')} aria-pressed={captions} title={t('Live captions')+shown('captions')} onClick={()=>setCaptions(open=>!open)}><CaptionsIcon/></button>
          <NoticeCenter key={data.workspaceKey} fresh={data} ended={activity.recent.map(({id,finishedAt})=>id+finishedAt).join()} popups={data.settings.general.noticePopups} memory={data.activeMemorySystem} assistant={identity.assistantName} go={openPlace}/>
          <button className="icon" aria-label={t('Help: {topic}',{topic:t(page)})} aria-haspopup="dialog" title={t('Help: {topic}',{topic:t(page)})} onClick={()=>openHelp(`view:${page}`)}><CircleHelp/></button>
          <button className="icon" aria-label={t('Refresh workspace')} title={t('Refresh workspace')} disabled={refreshing} onClick={refresh}><RefreshCw className={refreshing?'animate-spin':''}/></button>
          {page==='Home'&&<><span className="toolbar-divider"/>
          <button ref={inspectorToggle} className="icon" title={t('Toggle inspector')+shown('inspector')} aria-label={t('Toggle inspector')} aria-keyshortcuts={ariaKeys('inspector',general)} aria-controls="workspace-inspector" aria-expanded={inspectorOpen} onClick={()=>setInspectorOpen(value=>!value)}><PanelRight/></button></>}
        </div>
      </header>
      <div className="workspace-body">
        <main id="main-content" tabIndex={-1} className="content-canvas" data-page={page} aria-label={displayPage}>
          <OfflineNotice/>
          {data.capture?.supported && data.capture.state !== 'off' && <CaptureNotice key={data.workspaceKey} first={data.capture} openSettings={openCaptureSettings}/>}
          <UpdateNotice general={data.settings.general} openSettings={()=>{setSettingsPlace('check-for-updates');setSettingsTab('about')}}/>
          <RecoveryNotice data={data} onReview={()=>setSettingsTab('privacy')}/>
          <DefaultsNotice data={data} refresh={refresh} openSettings={(tab, place)=>{ setSettingsPlace(place); setSettingsTab(tab) }}/>
          <AfterStop key={'stop '+data.workspaceKey} asked={stopAsked} fresh={data} openLog={openLog} changed={refresh} go={openPlace}/>
          {!firstRun && !settingsTab && failedShortcut && dismissedShortcut !== failedShortcut.key && <div className="refresh-notice" role="alert">
            <span>{t('Solum couldn’t register the {name} shortcut. Another app may already use it.', {name: failedShortcut.name})}</span>
            <button className="btn" onClick={failedShortcut.retry}>{t('Retry')}</button>
            <button className="btn" onClick={() => dismissShortcut(failedShortcut.key)}>{t('Close')}</button>
          </div>}
          {timelineDraftNotice&&<div className="refresh-notice" role="alert"><span>{t(timelineDraftNotice==='unsynced'?'Timeline draft is not synced. Reopen Timeline within 30 seconds to recover it.':'Timeline draft could not be synced before the window expired. Check the shared draft.')}</span>{timelineDraftNotice==='unsynced'&&<button className="btn" onClick={()=>showTimeline(true)}>{t('Reopen Timeline')}</button>}<button className="btn" onClick={()=>setTimelineDraftNotice(undefined)}>{t('Close')}</button></div>}
          {data.workspaceFilesystem?.warning && <div className="refresh-notice workspace-filesystem-warning" role="alert" data-workspace-filesystem={data.workspaceFilesystem.kind}><span>{diskText(data.workspaceFilesystem,t)}</span></div>}
          <RecordingProblem/>
          {can.capture && <MeetingNotice key={'meetings '+data.workspaceKey} begin={(app,own)=>recordMeeting(`${app}, ${new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'}).format(Date.now())}`,own)}/>}
          <KeptWords workspace={data.workspaceKey} session={data.incognito?.session?.id}/>
          <IncognitoBar state={data.incognito} asking={leaving} ask={setLeaving} note={incognitoNote} seen={()=>setIncognitoNote('')} left={(state,discarded)=>{
            ++latest.current;showIncognito(state)
            setIncognitoNote(t('You have left incognito. Discarded: {what}',{what:heldWords(discarded)}))
            void refresh()
          }}/>
          {!data.incognito?.session && <ExampleNotice data={data} refresh={refresh}/>}
          {kept && <div className="refresh-notice" role="status"><span>{t('The recording of “{title}” is kept.',{title:kept})}</span>
            <button className="btn" onClick={()=>{ setKept('');openPage('Meetings') }}>{t('Open')}</button><button className="btn" onClick={()=>setKept('')}>{t('Close')}</button></div>}
          {commandError && <div className="refresh-error" role="alert"><span>{commandError}</span><button className="btn" onClick={()=>setCommandError('')}>{t('Close')}</button></div>}
          {error && <div className="refresh-error" role="alert">{t('Couldn’t refresh workspace.')} {error}<button className="btn" onClick={refresh}>{t('Retry')}</button></div>}
          {/* Nothing of one workspace stays on the screen of another, or of the same one after a restore. */}
          <Fragment key={data.workspaceKey}>
          {/* Home stays mounted across the popup and full page, including its composer and conversation. */}
          <div className="first-row" data-on={page==='Dashboard'||undefined}>
          <div className="dashboard-chat-dock">
          {page==='Dashboard'&&<button ref={chatButton} type="button" className="btn chat-launcher" aria-expanded={beside} aria-controls="chat-beside" onClick={()=>{if(beside)closeBeside();else{setChatBeside(true);toComposer()}}}><AssistantAvatar icon={identity.assistantIcon} size={22}/><span dir="auto">{t('Ask {assistant}',{assistant:identity.assistantName||'Solum'})}</span></button>}
          <div id="chat-beside" className="chat-place" data-beside={beside||undefined} {...(beside&&{role:'complementary','aria-label':homeName})} onKeyDown={event=>{
            if(!beside||event.key!=='Escape'||event.defaultPrevented||isImeEvent(event.nativeEvent)||(event.target as Element).closest('dialog'))return
            event.preventDefault();event.stopPropagation();closeBeside()
          }}>
          {beside&&<header className="chat-beside-heading"><AssistantAvatar icon={identity.assistantIcon} size={18}/><strong className="truncate" dir="auto">{homeName}</strong>
            <button type="button" className="icon" aria-label={t('Open the whole chat')} title={t('Open the whole chat')} onClick={()=>{setChatBeside(false);showView('Home',true)}}><Maximize2/></button>
            <button type="button" className="icon" aria-label={t('Close the chat')} title={t('Close the chat')} onClick={closeBeside}><X/></button></header>}
          <Pages page={page}><HomeView {...props} inspectorOpen={inspectorOpen||beside} visible={page==='Home'||beside} picked={picked} defaultModel={defaultModel} selectModel={setPicked} activity={activity} openTaskRecord={paletteActions.openRecord} openSource={{open:openSource}} openModelSettings={()=>setSettingsTab('models')} openLocalModels={()=>{setSettingsPlace('local-models');setSettingsTab('models')}} openSetup={()=>setSetup('connect')}/></Pages>
          </div>
          </div>
          <Pages page={page}>{page==='Dashboard' && <FirstScreen data={data} chatModel={modelId} activity={activity} quotas={quotaStatus.results} refresh={refresh} open={openRecord} openModelSettings={()=>setSettingsTab('models')} chooseMemory={chooseMemory} go={openPlace}
            writeNote={openCapture} newRecord={paletteActions.newRecord} askInChat={what=>{widgetsForChat.set({of:here,...what});setChatBeside(true);toComposer()}}
            />}</Pages>
          </div>
          <Pages page={page}>
          <SearchView {...props} visible={page==='Search'} words={searchWords} back={()=>showView(beforeSearch,true)} openCapture={hit=>showMoment(momentOf(hit))} openRecord={openRecord} openMemory={(hit,instance)=>openPage('Memory',{memory:{path:hit.path,instance,line:hit.line}})}/>
          <RulesView {...props} visible={page==='Rules'}/>
          {page==='One DB' && <OneDbView key={oneDb.start} {...props} savedId={oneDb.view} setSavedId={view=>setOneDb(now=>({...now,view}))} intent={oneDbIntent} onIntentDone={()=>setOneDbIntent(undefined)} openHome={focusComposer} openMoment={openMomentRecord}/>}
          {pageView(page,{memory:memoryPage})}
          <MeetingsView {...props} visible={page==='Meetings'||pageWindow?.page==='Meetings'} over={pageWindow?.page==='Meetings'?{go:()=>showView('Meetings',true),close:closePage}:undefined} defaultModel={defaultModel} opened={meeting} open={id=>{setMeetingPlace(undefined);setMeeting(id)}} start={name=>recordMeeting(name)} place={meetingPlace} openRecord={openRecord}/>
          </Pages>
          </Fragment>
        </main>
        <aside id="workspace-inspector" className="inspector" hidden={page!=='Home'||!inspectorOpen} aria-label={t('Inspector')}>
          <header className="inspector-heading"><h2>{t('Inspector')}</h2></header>
          <div ref={setInspector} className="inspector-content" hidden={page!=='Home'}/>
          {page==='Home'&&inspectorOpen&&<div className="inspector-content space-y-4">
            <Part kind="inspector" visible={inspectorOpen}><WorkspaceFacts data={data} modelId={modelId}/></Part>
          </div>}
        </aside>
      </div>
    </div>

    <Dialogs>
    {settingsTab && <SettingsModal key={'settings '+data.workspaceKey} data={data} nativeTimelineStatus={nativeTimelineStatus} nativeTimelineEnabled={nativeTimelineEnabled} nativeTimelinePreferenceFailed={nativeTimelinePreferenceFailed} onNativeTimelineEnabled={toggleNativeTimeline} freeze={nativeDraw.status} nativeCaptureStatus={nativeCaptureStatus} nativeCaptureEnabled={nativeCaptureEnabled} nativeCapturePreferenceFailed={nativeCapturePreferenceFailed} onNativeCaptureEnabled={toggleNativeCapture} overApps={{captions:nativeCaptions,answer:nativeAnswer}} quickAsk={isNativeQuickAsk()?{shortcut:quickAskShortcut,enabled:quickAskEnabled,status:quickAskStatus,error:quickAskError??(!quickAskValid?'conflict':undefined),changeShortcut:changeQuickAskShortcut,toggle:toggleQuickAsk,open:openQuickAsk}:undefined} quickWriteStatus={quickWriteStatus} initialTab={settingsTab} initialPlace={settingsPlace} incognito={{enter:enterIncognito,leave:()=>{setSettingsTab(undefined);setLeaving(true)}}} close={()=>setSettingsTab(undefined)} onSettings={applySettings} onData={refresh} openSent={()=>{ setSettingsTab(undefined);setUsageTab('sent');showView('Usage') }} openPermissions={()=>{ setSettingsTab(undefined);showView('Security') }} openConnections={()=>{ setSettingsTab(undefined);showView('Connections') }} openSetup={()=>{ setSettingsTab(undefined); setSetup('again') }} tryModel={data.incognito?.session?undefined:id=>{ setSettingsTab(undefined);focusComposer();void Promise.resolve(refresh()).finally(()=>triedModel.set(id)) }} help={openHelp}/>}

    {pageWindow && pageWindow.page!=='Meetings' && (!pageWindow.job||windowJob) && <PageWindow key={'page '+data.workspaceKey} page={pageWindow.page} part={windowJob?t('Job'):undefined} go={()=>{ showView(pageWindow.page,true);setMemoryPage(pageWindow.memory) }} close={closePage}>{pageView(pageWindow.page,pageWindow)}</PageWindow>}
    {shownRun && <RunView key={'run '+shownRun.runId} {...shownRun} catalog={data.jobs.some(({id,type})=>id===shownRun.jobId&&type==='own')?[]:undefined} models={data.models} toScheduler={page==='Scheduler'?undefined:()=>showView('Scheduler',true)} close={()=>setShownRun(undefined)}/>}
    {recordWindow && <RecordForm key={'record '+(recordWindow.intent.kind==='new'?'':recordWindow.intent.record.id)} record={recordWindow.intent.kind==='new'?undefined:recordWindow.intent.record} records={data.records} flagDirectives={data.settings.privacy.flagSuspiciousDirectives} refresh={refresh} openHome={showChat} close={closeRecord}
      open={record=>{ if(record.type==='capture'){closeRecord();openMomentRecord(record)}else setRecordWindow({...recordWindow,intent:{kind:'record',record}}) }}
      showInOneDb={page==='One DB'?undefined:()=>{ setRecordWindow(undefined);setOneDbIntent(recordWindow.intent);showView('One DB') }}/>}
    {palette && <CommandPalette key={'palette '+data.workspaceKey} data={data} running={running} mode={palette} dark={theme.resolved==='dark'} actions={paletteActions} close={closePalette}/>}
    {help && <HelpWindow general={general} workspace={data.workspaceKey} place={help} go={setHelp} close={closeHelp}/>}
    {capture>0 && <QuickCapture key={data.workspaceKey} workspace={data.workspaceKey} folder={data.workspaceDir} shortcut={data.settings.general.quickCaptureShortcut} asked={capture} close={closeCapture} onSaved={()=>void refresh()}
      onFailed={problem=>{
        // Another workspace is open by now. The panel goes there too, and what was written waits in its own.
        if ((problem as {status?:number}).status===409) void refresh()
        if (!captureNow.current) setCommandError(t('What you wrote in Quick note is not saved. It is still there. {reason}',{reason:errorMessage(problem)}))
      }}/>}
    {captions && <Captions key={'captions '+data.workspaceKey} data={data} defaultModel={defaultModel} asked={answer} overApps={can.smallWindows&&can.globalKeys&&nativeCaptions.enabled} save={saveAppearance}
      savePause={ms=>void here.updateSettings({general:{answerPauseMs:ms}}).then(({settings})=>applySettings(settings)).catch(failure=>setCommandError(errorMessage(failure)))} close={()=>setCaptions(false)}
      openRecord={openRecord}/>}
    {timeline && <Timeline key={'timeline '+data.workspaceKey} shortcut={data.settings.general.globalShortcut} workspaceKey={data.workspaceKey} identity={identity} policyLocalOnly={data.settings.privacy.homeLocalOnly} pictureChoice={data.settings.privacy.pictureOutside} modelChoices={data.homeModels??data.models} modelDefault={defaultModel} onExpandHome={()=>{showTimeline(false);focusComposer()}} close={()=>showTimeline(false)} start={timelineStart} openSource={timelineOverDialog.current ? undefined : openSource} openRecord={timelineOverDialog.current ? undefined : id=>{ showTimeline(false);openRecord(id) }}/>}
    {pluginWindow && <PluginWindow key={'plugin '+data.workspaceKey} {...pluginWindow} refresh={refresh} close={()=>setPluginWindow(undefined)}/>}
    {setup && <OnboardingModal key={'setup '+data.workspaceKey} {...props} defaultModel={defaultModel} suggest={setup==='connect'} close={()=>setSetup(false)}/>}
    </Dialogs>
  </div></SidebarPresetsContext.Provider></OpenReport></ComputerHere></WorkspaceApi>
}
