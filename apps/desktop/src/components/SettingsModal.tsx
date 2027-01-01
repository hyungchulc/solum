import {Impact,memoryLocation,type Status} from './MemoryChoice'
import {useAction} from './ui'
import { onWindowFocus } from '../windowFocus'
import { useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore } from 'react'
import { BarChart3, CalendarClock, CircleHelp, Cpu, Info, Palette, Plug, ShieldCheck, SlidersHorizontal, Trees, Wrench, X } from 'lucide-react'
import { currentDesktopWorkspace, type Bootstrap, type MemorySystemKind, type SettingsPatch, type SettingsSection, type SignInCheck, type SolumSettings } from '../api'
import { useApi } from '../workspace'
import { SETTING_RANGES, SETTINGS_SECTIONS, STAGED_SETTINGS, mergeSettings } from '../../../../packages/core/src/settings/settings'
import { accentColors, accentMetadata, initializeTheme, isCustomAccent } from '../theme'
import { VIEW_MODES } from '../../../../packages/core/src/db/recordViews'
import { normalizeAccent } from '../../../../packages/core/src/settings/accent'
import { initializeI18n, LOCALES, SUPPORTED_LOCALES, useI18n, type MessageKey } from '../i18n'
import { said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { APPLE_MODEL } from '../../../../packages/core/src/models/modelsHere'
import { BackupPanel } from './BackupPanel'
import { IncognitoSettings } from './Incognito'
import { SyncPanel } from './SyncPanel'
import { ExportPanel } from './ExportPanel'
import { OlderChats } from './OlderChats'
import { PrivacyOverview } from './PrivacyOverview'
import { TelemetryPanel } from './TelemetryPanel'
import { RemovalPanel } from './RemovalPanel'
import { isImeEvent } from '../commandPalette'
import type { HelpPlace } from '../help'
import { modelLabel } from './ModelPicker'
import { availabilityOfChoice, HomeModelControls } from './HomeModelControls'
import { PrivateModeTry } from './PrivateModeTry'
import { LearnConsentDialog, needsLearnConsent, type LearnAnswer } from './LearnConsent'
import { OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'
import type { DeviceShortcut } from '../captionsOverlay'
import { ShortcutRecorder } from './ShortcutRecorder'
import { CAPTION_LANGUAGES } from '../../../../packages/core/src/captions/captions'
import { WhereVoiceRuns } from './VoiceInput'
import { spokenLanguage } from './voiceParts'
import { MicrophoneTest, SpokenAnswerVoice } from './VoiceSettings'
import { speaker } from '../speaker'
import { QuickWriteSettings } from './QuickWriteSettings'
import type { QuickWriteStatus } from '../nativeQuickWrite'
import { SidebarPresetSettings } from './SidebarPresetSettings'
import { SidebarEditor } from './SidebarEditor'
import { useSidebarPresetsContext } from '../sidebarPresets'
import { AssistantIdentitySettings } from './AssistantIdentity'
import { assistantIdentity } from '../../../../packages/core/src/settings/assistantIdentity'
import { isNativeQuickCapture, type NativeCaptureStatus } from '../nativeQuickCapture'
import { LocalModels } from './LocalModels'
import { MeaningSearch } from './MeaningSearch'
import { AiAccounts } from './AiAccounts'
import { ModelKeys } from './ModelKeys'
import { ModelPrograms } from './ModelPrograms'
import { brand, brandNameOf, MarkOfModel, programRowsByBrand, ProgramMark } from './ProgramBrand'
import { apiChoice } from '../../../../packages/core/src/models/apiVendors'
import { ModelSuggestions } from './ModelSuggestions'
import { SpeechSetup } from './SpeechSetup'
import { StoragePanel } from './StoragePanel'
import { MemoryManagement } from './MemoryManagement'
import { EarlierConversations } from './EarlierConversations'
import { DoctorPanel } from './DoctorPanel'
import { RecoveryPanel } from './RecoveryPanel'
import { isNativeNoticeAvailable, nativeNotices } from '../nativeNotices'
import { createLoginItemController, nativeLoginItem, type LoginItemResult } from '../loginItem'
import { AutoAndQuota, OrderList, Presets, Roles, RoutingMode } from './ModelChoice'
import { DevicePermissions, DevicePermissionLink, PermissionSummary } from './DevicePermissions'
import { appleConnectionClient } from '../appleConnections'
import { readNativePermissions } from '../devicePermissions'
import { permissionEvent, reopenForPermissions } from '../macPermissions'
import { useComputer } from '../computer'
import { voiceSpeech } from '../speech'
import { Group,Row,useFocusOn,ValueInput,PendingSettingFields,flushSettingFields } from './settingsParts'
import { counted, countedName, EFFORT_NAMES, effortsToSet, everyModel, hasModelSelection, isLanguageModel, pickable } from '../modelChoice'
import { SegmentedControl, StatusPill, errorMessage, memoryNames } from './ui'
import { RepriseImport } from './RepriseImport'
import { MeetingSettings } from './MeetingSettings'
import { RECORDING, ScreenRecording } from './ScreenRecording'
import { RecordSources } from './RecordSources'
import { UpdateSettings } from './Updates'
import { AboutSolum } from './AboutSolum'

export type SettingsTab = SettingsSection | 'about'

export const settingsTabs = [
  { id: 'general', title: 'General', description: 'Make Solum feel at home.', icon: SlidersHorizontal },
  { id: 'appearance', title: 'Appearance', description: 'A workspace that feels right for you.', icon: Palette },
  { id: 'models', title: 'Models', description: 'Choose how your models work together.', icon: Cpu },
  { id: 'memory', title: 'Memory', description: 'Keep your knowledge organized.', icon: Trees },
  { id: 'connections', title: 'Connections', description: 'Manage the services around your workspace.', icon: Plug },
  { id: 'scheduler', title: 'Scheduler', description: 'Keep your routines running on time.', icon: CalendarClock },
  { id: 'privacy', title: 'Privacy & Security', description: 'Control what enters your workspace.', icon: ShieldCheck },
  { id: 'usage', title: 'Usage', description: 'Stay aware of your model usage.', icon: BarChart3 },
  { id: 'advanced', title: 'Advanced', description: 'Fine-tune your local workspace.', icon: Wrench },
  { id: 'about', title: 'About Solum', description: 'What Solum is made of, with the licence of every part.', icon: Info },
] as const

export function settingsTabFromUrl(search = window.location.search): SettingsTab | undefined {
  const value = new URLSearchParams(search).get('settings')
  return value === 'about' || SETTINGS_SECTIONS.includes(value as SettingsSection) ? value as SettingsTab : undefined
}
export function syncSettingsPresentation(settings: Pick<SolumSettings, 'general' | 'appearance'>) {
  initializeTheme().syncFromSettings(settings.appearance)
  initializeI18n().syncFromSettings(settings.general)
}


/** Changing the active memory affects the workspace; a native select's arrow
 * keys must only choose a candidate, never persist the switch by themselves. */
function ActiveMemoryChoice({value,statuses,disabled,refresh}:{value:MemorySystemKind;statuses:Bootstrap['memoryStatuses'];disabled:boolean;refresh:()=>void|Promise<void>}) {
  const api=useApi(),{busy,run,error}=useAction(async()=>refresh())
  const [agreed,setAgreed]=useState(false)
  const current=statuses.find(status=>status.kind===value&&status.connected!==false)
  const nameOf=(status:Status)=>status.name??memoryNames[status.kind]
  const {t}=useI18n()
  const identity=JSON.stringify(statuses.map(status=>[status.kind,status.instance,status.rootDir,status.pluginDir,status.problem,status.unavailableDir]))
  const [choice,setChoice]=useState({value,identity,picked:value})
  const picked=choice.value===value&&choice.identity===identity?choice.picked:value
  const setPicked=(picked:MemorySystemKind)=>{setAgreed(false);setChoice({value,identity,picked})}
  useEffect(()=>{setChoice({value,identity,picked:value});setAgreed(false)},[value,identity])
  const options=[...new Set([...statuses.map(status=>status.kind),value])]
  const selected=statuses.find(status=>status.kind===picked)
  return <Row label={t('Active memory system')} id="settings-memory-activeSystem">
    <select id="settings-memory-activeSystem" aria-label={t('Active memory system')} value={options.includes(picked)?picked:value} disabled={disabled||!!busy} onChange={event=>setPicked(event.target.value as MemorySystemKind)}>
      {options.map(kind=><option key={kind} value={kind}>{statuses.find(status=>status.kind===kind)?.name??memoryNames[kind]}</option>)}
    </select>
    {current&&selected&&picked!==value&&<Impact current={current} to={nameOf(selected)} place={memoryLocation(selected)} checked={agreed} change={setAgreed}/>}
    <button type="button" className="btn" disabled={disabled||!!busy||!!current&&(picked===value||!agreed)||!selected} onClick={()=>{
      if(selected)void run('connect',()=>api.switchMemory(picked,selected.instance,current?.instance)).then(ok=>{if(!ok)setPicked(value)})
    }}>{t(current?'Switch memory system':'Connect')}</button>
    {error&&<p role="alert">{error}</p>}
  </Row>
}
function CustomAccent({value,disabled,onChange}:{value:SolumSettings['appearance']['accent'];disabled:boolean;onChange:(value:SolumSettings['appearance']['accent'])=>Promise<boolean>}) {
  const {t}=useI18n()
  const initial=()=>isCustomAccent(value)?value:accentMetadata[value].light
  const [draft,setDraft]=useState<string>(initial)
  useEffect(()=>setDraft(initial()),[value])
  const valid=isCustomAccent(draft)
  const apply=()=>{if (valid&&!disabled) void onChange(normalizeAccent(draft)!)}
  return <div className="flex flex-wrap items-center gap-2">
    <input type="color" aria-label={t('Choose custom accent color')} value={valid?draft.toLowerCase():initial().toLowerCase()} disabled={disabled} onChange={e=>setDraft(e.target.value.toUpperCase())}/>
    <input type="text" aria-label={t('Custom accent hex')} className="field w-28!" value={draft} maxLength={7} spellCheck={false} autoComplete="off" aria-invalid={!valid} disabled={disabled}
      onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!isImeEvent(e)){e.preventDefault();apply()}}}/>
    <button type="button" className="btn" disabled={disabled||!valid} onClick={apply}>{t('Apply custom color')}</button>
    {isCustomAccent(value)&&<span className="chip">{t('Custom color active')}</span>}
    {!valid&&<p className="muted" role="status">{t('Enter a color in #RRGGBB format.')}</p>}
  </div>
}
function PillList({ id, label, items, onChange }: { id:string; label: string; items: string[]; onChange: (items: string[]) => void }) {
  const { t } = useI18n()
  const [entry, setEntry] = useState('')
  const add = () => { const value = entry.trim(); if (value && !items.includes(value)) onChange([...items, value]); setEntry('') }
  return <div className="settings-list"><h4>{label}</h4><ul className="pill-list" aria-label={label}>
    {items.map(item => <li key={item}><span>{item}</span><button type="button" className="icon" aria-label={t('Remove {item}', { item })} onClick={() => onChange(items.filter(value => value !== item))}><X/></button></li>)}
  </ul>{!items.length && <p className="muted">{t('No entries')}</p>}
    <div className="settings-list-add"><input id={id} aria-label={`${label}: ${t('New entry')}`} maxLength={256} value={entry} onChange={event => setEntry(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter'&&!isImeEvent(event)) { event.preventDefault(); add() } }}/><button type="button" className="btn" disabled={!entry.trim()} onClick={add}>{t('Add')}</button></div>
  </div>
}

function CheckAgain({ look }: { look: () => Promise<void> }) {
  const { t } = useI18n(), [busy, setBusy] = useState(false)
  return <button type="button" className="btn" disabled={busy} onClick={() => { setBusy(true); void look().finally(() => setBusy(false)) }}>{t(busy ? 'Checking…' : 'Check again')}</button>
}
/** Asks the command itself, and only when the user wants to know. */
function SignIn({ model,signedIn,onChecked }: { model: string;signedIn?:boolean;onChecked?:()=>Promise<void> }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SignInCheck>()
  const [error, setError] = useState('')
  const status = result ? result.signedIn : signedIn
  return <>
    {status!==undefined && <StatusPill tone={status ? 'success' : 'warning'}>{t(status ? 'Signed in' : status === false ? 'Not signed in' : 'Unknown')}</StatusPill>}
    {result?.compatibilityNote&&<span className="muted">{said(result.compatibilityNote,NOTE_TEXTS,locale)}</span>}
    {(error || (result && !result.signedIn)) && <span className="muted">{error || (result && said(result.note, NOTE_TEXTS, locale))}</span>}
    <button type="button" className="btn" disabled={busy} onClick={async () => {
      setBusy(true); setError('')
      try { setResult(await api.signIn(model));await onChecked?.() } catch (failure) { setError(errorMessage(failure)) } finally { setBusy(false) }
    }}>{t(busy ? 'Checking…' : model==='grok'||model==='cursor-agent'?'Check compatibility and sign-in':'Check sign-in')}</button>
  </>
}
function NativeNoticeSetting() {
  const {t}=useI18n()
  const [enabled,setEnabled]=useState(()=>nativeNotices.enabled())
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState<MessageKey>()
  if(!isNativeNoticeAvailable()) return null
  const label=t('System notifications on this device')
  return <Row label={label} id="native-notices" hint={t('Off by default. Only a generic message is shown, while Solum is open. Your operating system may block delivery.')}>
    <button id="native-notices" type="button" role="switch" className="mac-switch" aria-label={label} aria-checked={enabled} disabled={busy} onClick={async()=>{
      setBusy(true);setError(undefined)
      if(!enabled&&appleConnectionClient.here()){
        const {notifications}=await readNativePermissions()
        if(notifications!=='granted'&&notifications!=='limited'){
          setBusy(false)
          window.dispatchEvent(new Event(permissionEvent))
          return
        }
      }
      const result=await nativeNotices.setEnabled(!enabled)
      setEnabled(nativeNotices.enabled())
      if(result==='denied') setError('Notification permission was not granted. Check system settings.')
      if(result==='unavailable') setError('System notifications could not be enabled or saved. They are off for this session.')
      setBusy(false)
    }}><span/></button>
    {appleConnectionClient.here()&&<DevicePermissionLink/>}
    {error&&<span role="alert" className="muted">{t(error)}</span>}
  </Row>
}
/** What the system says, not a setting of the workspace, so a restore or an agent cannot turn it on. */
function LoginItemSetting() {
  const {t}=useI18n()
  const [login]=useState(()=>{const adapter=nativeLoginItem();return adapter&&createLoginItemController(adapter)})
  const [found,setFound]=useState<LoginItemResult>()
  const [busy,setBusy]=useState(false)
  useEffect(()=>{
    if(!login) return
    // It can also be changed in System Settings, so it is read again when the user comes back. What the last press said stays until the state is another one.
    const read=()=>void login.refresh().then(next=>{if(next.outcome!=='busy') setFound(old=>old?.status===next.status?old:next)})
    read()
    return onWindowFocus(read)
  },[login])
  if(!login) return null
  const label=t('Launch at login'), on=found?.status==='enabled'
  const mac=/Mac/.test(navigator.platform)
  const refused:MessageKey=mac?'macOS did not change this. It is as it was before.':'The system did not change this. It is as it was before.'
  const unknown:MessageKey=mac?'Solum could not find out from macOS whether this is on.':'Solum could not find out from the system whether this is on.'
  const problem=found?.outcome==='refused'?refused:found?.status==='unknown'?unknown:undefined
  const unsupported:MessageKey=mac?'This needs macOS 13 or later and the installed app.':'This needs the installed app, in a folder without characters such as $ or " in its path.'
  return <Group title={t('Startup')}><Row label={label} id="login-item" hint={t(found?.status==='unsupported'?unsupported:mac?'Opens Solum when you log in to this Mac.':'Opens Solum when you log in to this computer.')}>
    <button id="login-item" type="button" role="switch" className="mac-switch" aria-label={label} aria-checked={on} disabled={busy||!found||found.status==='unsupported'||found.status==='unknown'} onClick={async()=>{
      setBusy(true)
      const result=await login.setEnabled(!on)
      if(result.outcome!=='busy') setFound(result)
      setBusy(false)
    }}><span/></button>
    {found?.status==='requires-approval'&&<span role="status" className="muted">{t('macOS still waits for your permission. Allow Solum in System Settings, General, Login Items.')}</span>}
    {problem&&<span role="alert" className="muted">{t(problem)}</span>}
  </Row></Group>
}
type Option = { value: string; label: string; disabled?: boolean }


/** The yes of this device to a shortcut that works in every app, and what the system said to it. */
function DeviceSwitch({ id, label, hint, shortcut, disabled = false }: { id: string; label: string; hint: string; shortcut: DeviceShortcut; disabled?: boolean }) {
  const { t } = useI18n()
  return <Row label={label} id={id} hint={hint}>
    <button id={id} type="button" role="switch" className="mac-switch" aria-label={label} aria-checked={shortcut.enabled} disabled={disabled||shortcut.status==='checking'} onClick={()=>shortcut.toggle(!shortcut.enabled)}><span/></button>
    {shortcut.failed&&<span role="alert" className="muted">{t('The device shortcut preference could not be saved.')}</span>}
    {shortcut.status==='release_failed'&&<span role="alert" className="muted">{t('The previous shortcut could not be released. Quit Solum to release it.')}</span>}
    {shortcut.status==='fallback'&&shortcut.enabled&&<span role="status" className="muted">{t('The global shortcut is unavailable. The shortcut still works in Solum.')}</span>}
  </Row>
}

export function SettingsModal({ data, currentChatModel, nativeTimelineStatus='inactive', nativeTimelineEnabled=false, nativeTimelinePreferenceFailed=false, onNativeTimelineEnabled, nativeCaptureStatus='inactive', nativeCaptureEnabled=false, nativeCapturePreferenceFailed=false, onNativeCaptureEnabled, overApps, quickAsk, quickWriteStatus = { dictate: 'inactive', write: 'inactive', type: 'inactive' }, initialTab = 'general', initialPlace, incognito, close, onSettings, onData = async () => {}, openSent, openPermissions, openConnections, openSetup, openConnect, tryModel, help = () => {} }: {
  currentChatModel?: string
  data: Bootstrap; nativeTimelineStatus?:NativeCaptureStatus; nativeTimelineEnabled?:boolean; nativeTimelinePreferenceFailed?:boolean; onNativeTimelineEnabled?:(value:boolean)=>void; initialTab?: SettingsTab; /** The id of what the focus goes to at the start, instead of the tab. */ initialPlace?: string; nativeCaptureStatus?: NativeCaptureStatus; nativeCaptureEnabled?:boolean; nativeCapturePreferenceFailed?:boolean; onNativeCaptureEnabled?:(value:boolean)=>void; overApps?:{captions:DeviceShortcut;answer:DeviceShortcut}; quickAsk?:{shortcut:string;enabled:boolean;status:NativeCaptureStatus;error?:'conflict'|'storage';changeShortcut:(value:string)=>Promise<unknown>;toggle:(value:boolean)=>void;open:()=>void}; close: () => void; onSettings: (settings: SolumSettings) => void
  quickWriteStatus?: QuickWriteStatus
  incognito?: { enter: (reads: boolean) => Promise<unknown>; leave: () => void }
  /** Shows the log of what was sent. */
  openSent?: () => void
  openPermissions?: () => void
  /** The view with the calendars, the devices and the plugins. */
  openConnections?: () => void
  /** Runs the Setup Wizard again. */
  openSetup?: () => void
  /** Goes to Home, where what is written next goes to this model. */
  tryModel?: (id: string) => void
  /** Setup at the step where an AI is installed, signed in to and chosen. */
  openConnect?: () => void
  /** Records were removed. */
  onData?: () => Promise<void>
  help?: (place: HelpPlace) => void
}) {
  const api = useApi()
  const sidebarPresets = useSidebarPresetsContext()
  const can = useComputer(), hears = can.system === 'mac' || voiceSpeech.supported()
  const { t, locale } = useI18n()
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [permissions,setPermissions] = useState(initialPlace==='device-permissions')
  const [settings, setSettings] = useState(data.settings)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failedPendingSave,setFailedPendingSave]=useState(false)
  const [reset, setReset] = useState<SettingsSection | 'all'>()
  /** A pick of a model whose terms say that what is sent to it may learn, waiting for its answer. */
  const [asking, setAsking] = useState<{ model: Bootstrap['models'][number]; apply: () => void }>()
  const [askError, setAskError] = useState('')
  const lock = useRef(false),leaving=useRef(false),fields=useRef(new Set<()=>boolean|Promise<boolean>>())
  const mounted=useRef(false),openedWorkspace=useRef(currentDesktopWorkspace()),settingsNow=useRef(settings)
  settingsNow.current=settings
  const currentWorkspace=()=>mounted.current&&(currentDesktopWorkspace()===data.workspaceKey||(openedWorkspace.current===undefined&&currentDesktopWorkspace()===undefined))
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
  function navigate(action:()=>void){
    if(leaving.current||!currentWorkspace())return
    const flush=flushSettingFields(fields.current)
    if(typeof flush==="boolean"){if(flush&&!lock.current)action();return}
    leaving.current=true;setFailedPendingSave(false)
    void flush.then(ok=>{if(!currentWorkspace())return;if(ok&&!lock.current)action();else if(!ok)setFailedPendingSave(true)}).finally(()=>{leaving.current=false})
  }
  const requestClose=useRef(()=>navigate(close))
  requestClose.current=()=>navigate(close)
  const dialog = useRef<HTMLDialogElement>(null)
  const current = settingsTabs.find(item => item.id === tab)!
  useLayoutEffect(() => {
    const element = dialog.current!, previous = document.activeElement as HTMLElement | null
    element.showModal()
    const request=()=>requestClose.current();element.addEventListener('solum:settings-close-request',request)
    ;((initialPlace && document.getElementById(initialPlace)) || element.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]'))?.focus()
    return () => { element.removeEventListener('solum:settings-close-request',request);element.close(); previous?.focus() }
  }, [])
  useEffect(() => { setSettings(data.settings) }, [data.settings])
  // What is switched off while a change is saved loses the focus, so it gets that back.
  const focused = useRef<HTMLElement>(null)
  useEffect(() => { if (!busy && document.activeElement === document.body && focused.current?.isConnected) focused.current.focus() }, [busy])

  async function save(patch: SettingsPatch) {
    if (lock.current||!currentWorkspace()) return false
    lock.current = true; setBusy(true); setError('');setFailedPendingSave(false)
    const previous = settingsNow.current
    try {
      // Throws for a value that solumd would refuse too, such as an unknown time zone.
      const optimistic = mergeSettings(previous, patch)
      settingsNow.current=optimistic;setSettings(optimistic); syncSettingsPresentation(optimistic)
      const result = await api.updateSettings(patch)
      if(!currentWorkspace())return false
      settingsNow.current=result.settings;setSettings(result.settings); syncSettingsPresentation(result.settings); onSettings(result.settings)
      return true
    } catch (failure) {
      if(currentWorkspace()){settingsNow.current=previous;setSettings(previous);syncSettingsPresentation(previous);setError(errorMessage(failure))}
      return false
    } finally { lock.current = false; setBusy(false) }
  }
  function change<K extends SettingsSection, F extends keyof SolumSettings[K]>(section: K, key: F, value: SolumSettings[K][F]) {
    return save({ [section]: { [key]: value } } as SettingsPatch)
  }
  /** Runs a change that picks a model: asks first when its terms say that what is sent to it may learn, and no yes for this model stands. */
  function pickModel(id: string, apply: () => void) {
    if (!needsLearnConsent(data.models, settings.models.learnsConsent, id)) { apply(); return }
    setAskError(''); setAsking({ model: data.models.find(model => model.id === id)!, apply })
  }
  async function answerLearn(how: LearnAnswer) {
    const pending = asking!
    if (how === 'cancel') { setAsking(undefined); return }
    try {
      if (how === 'once') await api.allowLearnOnce(pending.model.id)
      else if (!(await save({ models: { learnsConsent: { [pending.model.id]: OPENCODE_TERMS_VERSION } } }))) { setAsking(undefined); return }
      setAsking(undefined); pending.apply()
    } catch (failure) { setAskError(errorMessage(failure)) }
  }
  async function confirmReset() {
    if (!reset || lock.current||!currentWorkspace()) return
    lock.current = true; setBusy(true); setError('')
    try {
      const result = await api.resetSettings(reset === 'all' ? undefined : reset)
      if(!currentWorkspace())return
      settingsNow.current=result.settings;setSettings(result.settings); syncSettingsPresentation(result.settings); onSettings(result.settings); setReset(undefined)
    } catch (failure) { if(currentWorkspace())setError(errorMessage(failure)) }
    finally { lock.current = false; setBusy(false) }
  }
  const focusOn = useFocusOn()
  /** To the setting itself, or to its tab when that has no field of its own. */
  function goTo(to: SettingsSection, id?: string) {
    const find = () => (id && document.getElementById(id)) || document.getElementById(`settings-tab-${to}`)
    navigate(()=>{if (to === tab) find()?.focus();else { focusOn(find); setTab(to); setReset(undefined) }})
  }
  useEffect(()=>{
    // From the menu of the app, while another tab is open here.
    const toUpdates=()=>goTo('general','check-for-updates')
    window.addEventListener('solum:check-updates',toUpdates)
    const toPermissions=()=>navigate(()=>{
      const find=()=>document.getElementById('device-permissions')
      if(tab==='privacy'&&permissions){find()?.focus();return}
      focusOn(find)
      setPermissions(true)
      setTab('privacy')
      setReset(undefined)
    })
    window.addEventListener(permissionEvent,toPermissions)
    return ()=>{window.removeEventListener('solum:check-updates',toUpdates);window.removeEventListener(permissionEvent,toPermissions)}
  })
  const languageNames = new Intl.DisplayNames([locale], { type: 'language' })
  const { voices } = useSyncExternalStore(speaker.watch, speaker.get), voiceNow = settings.general.voiceAnswerVoice
  // Only those that send no text away. One that was chosen on another computer stays chosen, and the language decides here.
  const localVoices = voices.filter(voice => voice.localService === true)
  /** An engine can call its languages what it likes. */
  const nameOfLanguage = (tag: string) => { try { return languageNames.of(tag.replace('_', '-')) ?? tag } catch { return tag } }
  const voiceOptions: Option[] = [{ value: '', label: t('By the language of the answer') }, ...localVoices.map(voice => ({ value: voice.voiceURI, label: `${voice.name} · ${nameOfLanguage(voice.lang)}` })).sort((a, b) => a.label.localeCompare(b.label, locale)),
    ...(voiceNow && !localVoices.some(voice => voice.voiceURI === voiceNow) ? [{ value: voiceNow, label: t('A voice that is not on this computer') }] : [])]
  const options = (values: readonly [string, MessageKey][]): Option[] => values.map(([value, label]) => ({ value, label: t(label) }))
  function field<K extends SettingsSection, F extends keyof SolumSettings[K]>(section: K, key: F, label: MessageKey, choices?: Option[], hint?: MessageKey) {
    const value = settings[section][key], id = `settings-${section}-${String(key)}`
    const update = (next: unknown) => change(section, key, next as SolumSettings[K][F])
    const path = `${section}.${String(key)}`, range = SETTING_RANGES[path]
    // solumd refuses these, because nothing obeys them yet.
    const staged = STAGED_SETTINGS.has(path)
    return <Row key={id} label={t(label)} id={id} hint={staged ? t('Not available yet.') : hint && t(hint)}>
      {typeof value === 'boolean' ? <button id={id} disabled={staged} type="button" role="switch" className="mac-switch" aria-label={t(label)} aria-checked={value} onClick={() => update(!value)}><span/></button>
        : choices ? <select id={id} disabled={staged} aria-label={t(label)} value={String(value)} onChange={event => update(event.target.value)}>{choices.map(option => <option key={option.value} value={option.value} disabled={option.disabled||option.value==="grok"&&!data.models.some(model=>model.id==="grok"&&model.available)}>{option.label}</option>)}</select>
          : <ValueInput id={id} disabled={staged} label={t(label)} value={value as string | number} min={range?.[0]} max={range?.[1]} zeroAsBlank={path==='models.tokenCapMonth'||path==='models.tokenCapDay'} placeholder={path==='models.tokenCapMonth'||path==='models.tokenCapDay'?t('No limit'):undefined} onChange={update}/>}
    </Row>
  }
  /** A number whose 0 means off. The switch says it in words; the field shows the number only when it is on. */
  function numberWithSwitch({ id, switchLabel, fieldLabel, hint, value, onValue, range, onChange }: {
    id: string; switchLabel: MessageKey; fieldLabel: MessageKey; hint?: MessageKey; value: number; onValue: number; range?: readonly [number, number]; onChange: (value: number) => Promise<boolean>
  }) {
    // The switch keeps the id that what controls it points to, so a link to this setting lands on a control that is always there.
    return <>
      <Row label={t(switchLabel)} id={id} hint={hint && t(hint)}>
        <button id={id} type="button" role="switch" className="mac-switch" aria-label={t(switchLabel)} aria-checked={value>0} disabled={busy} onClick={()=>void onChange(value>0?0:onValue)}><span/></button>
      </Row>
      {value>0&&<Row label={t(fieldLabel)} id={id+'-value'}><ValueInput id={id+'-value'} disabled={busy} label={t(fieldLabel)} value={value} min={range?.[0]} max={range?.[1]} onChange={next=>onChange(Number(next))}/></Row>}
    </>
  }
  /** 0 means at its time, so the choices say what the number means. */
  function leadChoice(key: 'dueTaskLeadMin' | 'dueEventLeadMin', label: MessageKey) {
    const value = settings.general[key], id = `settings-general-${key}`
    const text = (minutes: number) => minutes === 0 ? t('At its time') : minutes === 60 ? t('1 hour before') : minutes % 60 === 0 ? t('{count} hours before', { count: minutes / 60 }) : t('{count} minutes before', { count: minutes })
    const values = [...new Set([0, 5, 10, 30, 60, value])].sort((a, b) => a - b)
    return <Row key={id} label={t(label)} id={id}>
      <select id={id} aria-label={t(label)} value={String(value)} onChange={event => void change('general', key, Number(event.target.value))}>
        {values.map(minutes => <option key={minutes} value={String(minutes)}>{text(minutes)}</option>)}
      </select>
    </Row>
  }
  const isAnswerModel = (model: Bootstrap['models'][number]) => isLanguageModel(model, settings.memory.embeddingModel)
  const providerOptions = pickable(data.models).filter(model => model.available && isAnswerModel(model))
    .map(({ id }) => ({ value: id, label: modelLabel(id, data.models, t) }))
  // Keep a previously selected version visible if its program or model has disappeared.
  const allModels = everyModel(data)
  const forDefault = allModels.filter(model => !model.account && isAnswerModel(model) && (model.available || model.id === settings.models.defaultProvider))
    .map(model => ({ ...model, name: modelLabel(model.id, allModels, t) }))
  const defaultGone = hasModelSelection(settings.models.defaultProvider) && !availabilityOfChoice(forDefault, settings.models.defaultProvider)
  const currentChatName = currentChatModel && hasModelSelection(currentChatModel) && modelLabel(currentChatModel, allModels, t)
  const modelGroup = settings.models.routingMode === 'manual' ? settings.models.defaultProvider : settings.models.routingMode
  // Models on this computer cost nothing. One that has a limit is shown wherever it is, so that it can be taken away.
  const forAuto = [...settings.models.providerPriority, ...Object.values(settings.models.taskOverrides)]
  const limited = [...new Set([...counted(data.models).filter(model => model.available && (model.kind === 'cli' && !model.id.includes('/') || !!apiChoice(model.id) || model.kind === 'cli' && forAuto.includes(model.id))).map(model => model.id), ...Object.keys(settings.models.tokenLimits), ...Object.keys(settings.models.dailyTokenLimits)])]
    .map(id => ({ value: id, label: countedName(data.models, id, t) }))
  // The models whose yes for the terms as they are now stands. Shown to see and take back each one.
  const consented = Object.entries(settings.models.learnsConsent).filter(([, version]) => version === OPENCODE_TERMS_VERSION).map(([id]) => id)
  const choice = { models: data.models, settings: settings.models, save: (patch: SettingsPatch['models']) => save({ models: patch }), busy, pick: pickModel }
  const levels: Option[] = [{ value: 'auto', label: t('Automatic') }, ...effortsToSet(data.models, '', settings.models.reasoningEffort).map(level => ({ value: level, label: t(EFFORT_NAMES[level]) }))]
  const plugin = settings.memory.activeSystem.startsWith('custom:') ? settings.memory.activeSystem : undefined
  const pane = () => {
    switch (tab) {
      case 'general': return <>
        <Group title={t('Personal assistant')}>
          <div className="p-3"><AssistantIdentitySettings value={assistantIdentity(settings.general)} disabled={busy} onSave={identity=>save({general:identity})}/></div>
        </Group>
        <Group title={t('Preferences')}>
          {field('general', 'language', 'Language', [{ value: 'system', label: t('System language') }, ...SUPPORTED_LOCALES.map(code => ({ value: code, label: LOCALES[code].name }))], 'Uses the first supported system language; otherwise English.')}
          {field('general', 'defaultLandingView', 'Default landing view', options(['Dashboard', 'Home', 'One DB', 'Memory', 'Scheduler', 'Connections', 'Security'].map(value => [value, value as MessageKey])), 'Saved for the next workspace launch.')}
          {field('general', 'defaultRecordView', 'First view of One DB', options([...VIEW_MODES.map(mode => [mode, mode] as [string, MessageKey]), ['last', 'The view used last']]), 'For the next time that you open One DB. A saved view stays as it was saved.')}
          {field('general', 'noticePopups', 'Show new notices as they come', undefined, 'The bell at the top counts them either way.')}
          <NativeNoticeSetting/>
          {isNativeNoticeAvailable()&&field('general', 'noticeBadge', 'New notices on the app icon', undefined, 'The same number as at the bell, or only a dot on Windows. Nothing else of them is shown there.')}
          {can.staysAwake && field('general', 'awakeForTasks', 'Keep this Mac awake while a Task works', undefined, 'Only on power, and only against falling asleep by itself. A closed lid, the Sleep command and a low battery count as always. Live activity says when Solum does it.')}
          {field('general', 'personalTouches', 'Personal touches', undefined, 'Solum may add one short line of its own at the end of an answer when a moment really calls for it. Most of the time it says nothing. It never does in text written for somebody else, in a file, in a notification or in a quick answer.')}
        </Group>
        <Group title={t('Tasks and events that are due')}>
          {field('general', 'dueReminders', 'Tell me when something is due', undefined, 'Your own tasks and events. For a connected calendar or list you choose this under Connections.')}
          {settings.general.dueReminders&&<>
            <Row label={t('Things without a time')} id="settings-general-dueDayHour" hint={t('A task or an event without a time is told at this time.')}>
              <select id="settings-general-dueDayHour" aria-label={t('Things without a time')} value={String(settings.general.dueDayHour)} onChange={event => void change('general', 'dueDayHour', Number(event.target.value))}>
                {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={String(hour)}>{new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(2020, 0, 1, hour, 0))}</option>)}
              </select>
            </Row>
            {leadChoice('dueTaskLeadMin', 'Remind me of a task')}
            {leadChoice('dueEventLeadMin', 'Remind me of an event')}
          </>}
        </Group>
        <Group title={t('Voice input')} hint={hears ? t('This is for the microphone button and the voice conversation below the message in Home. What you say becomes text there. Solum keeps no sound of it.') : undefined}>
          {hears && field('general', 'voiceLanguage', 'Spoken language', [{ value: '', label: t('Same as the captions') }, ...CAPTION_LANGUAGES.map(code => ({ value: code, label: languageNames.of(code) ?? code }))])}
          {hears && field('general', 'voiceSendOnRelease', 'Send as soon as I let go', undefined, 'The whole message is sent, with what was written before. Off, it waits for you to read it.')}
          {hears && field('general', 'voiceElsewhere', 'Allow speech recognition that may send the sound away', undefined, 'Only used where the speech cannot be recognized on this computer, and never in private mode or for a chat that stays here.')}
          <div className="px-4 pb-3"><WhereVoiceRuns data={data} language={spokenLanguage(settings, locale)}/></div>
          <MicrophoneTest/>
          {field('general', 'voiceAnswers', 'Read answers to spoken messages aloud', undefined, 'In a voice conversation, and after a message that you spoke. Everybody near this computer can hear it.')}
          {field('general', 'voiceAnswerVoice', 'Voice', voiceOptions, 'A voice only reads its own language. Answers in another one get a voice for that.')}
          {field('general', 'voiceAnswerSpeed', 'Speed of the voice', options([['slow', 'Slow'], ['normal', 'Normal speed'], ['fast', 'A little faster'], ['faster', 'Much faster']]))}
          <SpokenAnswerVoice language={spokenLanguage(settings, locale)} voice={settings.general.voiceAnswerVoice} speed={settings.general.voiceAnswerSpeed}/>
        </Group>
        <LoginItemSetting/>
        <UpdateSettings openBackups={()=>goTo('advanced','settings-advanced-backupDir')}
          looks={field('general', 'updateCheck', 'Check for updates once a day', undefined, 'Off, Solum asks only when you press the button. The question says nothing about you or this computer.')}
          installs={settings.general.updateCheck && field('general', 'updateInstall', 'Install updates by itself', undefined, 'It gets a new version, and puts it in place when nothing is running and you have not used the window for a while. With a backup first.')}
          channel={field('general', 'updateChannel', 'Which versions', options([['stable', 'Finished versions'], ['beta', 'Beta versions, too']]), 'Beta versions come earlier and have more faults.')}/>
        <Group title={t('Shortcuts')}>
          {quickAsk&&<>
            <Row label={t('Quick Ask shortcut')} id="quick-ask-shortcut" hint={t('A small window to ask your assistant or find a local app. The macOS Spotlight shortcut stays unchanged.')}>
              <ShortcutRecorder id="quick-ask-shortcut" label={t('Quick Ask shortcut')} value={quickAsk.shortcut} disabled={busy||quickAsk.status==='checking'} onSave={quickAsk.changeShortcut}/>
              <button type="button" className="btn" onClick={quickAsk.open}>{t('Open Quick Ask')}</button>
            </Row>
            <Row label={t('Global Quick Ask on this device')} id="native-quick-ask" hint={t('Off by default. Enabling this shortcut may override shortcuts in other apps.')}>
              <button id="native-quick-ask" type="button" role="switch" className="mac-switch" aria-label={t('Global Quick Ask on this device')} aria-checked={quickAsk.enabled} disabled={quickAsk.status==='checking'} onClick={()=>quickAsk.toggle(!quickAsk.enabled)}><span/></button>
              {quickAsk.error==='conflict'&&<span role="alert" className="muted">{t('This shortcut conflicts with another Solum or system shortcut.')}</span>}
              {quickAsk.error==='storage'&&<span role="alert" className="muted">{t('The device shortcut preference could not be saved.')}</span>}
              {quickAsk.status==='release_failed'&&<span role="alert" className="muted">{t('The previous shortcut could not be released. Quit Solum to release it.')}</span>}
              {quickAsk.status==='fallback'&&quickAsk.enabled&&<span role="status" className="muted">{t('The global shortcut is unavailable. You can still open Quick Ask from Settings.')}</span>}
            </Row>
          </>}
          <Row label={t('Timeline shortcut')} id="settings-general-globalShortcut" hint={t(nativeTimelineStatus==='active'?'Brings Solum forward and opens or closes its timeline.':nativeTimelineStatus==='checking'?'Checking whether the global shortcut is available…':'Opens and closes the timeline of what was captured, while Solum is in front.')}>
            <ShortcutRecorder id="settings-general-globalShortcut" label={t('Timeline shortcut')} value={settings.general.globalShortcut} disabled={busy}
              onSave={shortcut => change('general', 'globalShortcut', shortcut)}/>
          </Row>
          {isNativeQuickCapture()&&onNativeTimelineEnabled&&can.globalKeys&&<Row label={t('Global timeline on this device')} id="native-timeline" hint={t('Off by default. This can override shortcuts in other apps and bring the timeline into view.')}>
            <button id="native-timeline" type="button" role="switch" className="mac-switch" aria-label={t('Global timeline on this device')} aria-checked={nativeTimelineEnabled} disabled={nativeTimelineStatus==='checking'} onClick={()=>onNativeTimelineEnabled(!nativeTimelineEnabled)}><span/></button>
            {nativeTimelinePreferenceFailed&&<span role="alert" className="muted">{t('The device preference could not be saved. Global timeline is off for this session.')}</span>}
            {nativeTimelineStatus==='release_failed'&&<span role="alert" className="muted">{t('The previous shortcut could not be released. Quit Solum to release it.')}</span>}
            {nativeTimelineStatus==='fallback'&&nativeTimelineEnabled&&<span role="status" className="muted">{t('The global shortcut is unavailable. The shortcut still works in Solum.')}</span>}
          </Row>}
          <Row label={t('Quick note shortcut')} id="settings-general-quickCaptureShortcut" hint={t(nativeCaptureStatus==='active'?'Opens Quick note from any app.':nativeCaptureStatus==='checking'?'Checking whether the global shortcut is available…':'Opens a small window for a note or a task, while Solum is in front.')}>
            <ShortcutRecorder id="settings-general-quickCaptureShortcut" label={t('Quick note shortcut')} value={settings.general.quickCaptureShortcut} disabled={busy}
              onSave={shortcut => change('general', 'quickCaptureShortcut', shortcut)}/>
          </Row>
          {isNativeQuickCapture()&&!can.globalKeys&&<Row label={t('Global Quick note on this device')} hint={t('This system has no key that works in every app. Choose “Write a note or a task” in the menu of the Solum icon in the tray instead.')}><StatusPill>{t('Not on this computer')}</StatusPill></Row>}
          {isNativeQuickCapture()&&onNativeCaptureEnabled&&can.globalKeys&&<Row label={t('Global Quick note on this device')} id="native-quick-capture" hint={t(can.system==='mac'?'Off by default. Enabling this shortcut can override shortcuts in other apps, including Command+Shift+C in Finder.':'Off by default. Enabling this shortcut can override shortcuts in other apps, including Ctrl+Shift+C, which copies in most terminals and opens the inspector in browsers.')}>
            <button id="native-quick-capture" type="button" role="switch" className="mac-switch" aria-label={t('Global Quick note on this device')} aria-checked={nativeCaptureEnabled} disabled={nativeCaptureStatus==='checking'} onClick={()=>onNativeCaptureEnabled(!nativeCaptureEnabled)}><span/></button>
            {nativeCapturePreferenceFailed&&<span role="alert" className="muted">{t('The device preference could not be saved. Global quick note is off for this session.')}</span>}
            {nativeCaptureStatus==='release_failed'&&<span role="alert" className="muted">{t('The previous shortcut could not be released. Quit Solum to release it.')}</span>}
            {nativeCaptureStatus==='fallback'&&nativeCaptureEnabled&&<span role="status" className="muted">{t('The global shortcut is unavailable. The shortcut still works in Solum.')}</span>}
          </Row>}
          <Row label={t('Meeting shortcut')} id="settings-general-meetingShortcut" hint={t('Starts and ends the recording of a meeting, while Solum is in front.')}>
            <ShortcutRecorder id="settings-general-meetingShortcut" label={t('Meeting shortcut')} value={settings.general.meetingShortcut} disabled={busy}
              onSave={shortcut => change('general', 'meetingShortcut', shortcut)}/>
          </Row>
          <Row label={t('Captions shortcut')} id="settings-general-captionsShortcut" hint={t(overApps?.captions.status==='active'?'Shows and hides the live captions from any app.':overApps?.captions.status==='checking'?'Checking whether the global shortcut is available…':'Shows and hides the live captions, while Solum is in front.')}>
            <ShortcutRecorder id="settings-general-captionsShortcut" label={t('Captions shortcut')} value={settings.general.captionsShortcut} disabled={busy}
              onSave={shortcut => change('general', 'captionsShortcut', shortcut)}/>
          </Row>
          {isNativeQuickCapture()&&overApps&&can.globalKeys&&can.smallWindows&&<DeviceSwitch id="native-captions" label={t('Captions over other apps on this device')} shortcut={overApps.captions}
            hint={t('Off by default. Open captions stay in a small window above the app that you use, and their shortcut works in every app, where it can override another one. Neither turns the microphone on by itself.')}/>}
          <Row label={t('Answer shortcut')} id="settings-general-answerShortcut" hint={t(overApps?.answer.status==='active'?'Opens the live captions and looks for an answer to what was said last, from any app.':overApps?.answer.status==='checking'?'Checking whether the global shortcut is available…':'Opens the live captions and looks for an answer to what was said last, while Solum is in front.')}>
            <ShortcutRecorder id="settings-general-answerShortcut" label={t('Answer shortcut')} value={settings.general.answerShortcut} disabled={busy}
              onSave={shortcut => change('general', 'answerShortcut', shortcut)}/>
          </Row>
          {isNativeQuickCapture()&&overApps&&can.globalKeys&&can.smallWindows&&<DeviceSwitch id="native-answer" label={t('Global answer shortcut on this device')} shortcut={overApps.answer} disabled={!overApps.captions.enabled}
            hint={t('Off by default. It needs the captions over other apps, which show the answer, and can override shortcuts in other apps.')}/>}
        </Group>
        <QuickWriteSettings settings={settings} busy={busy} status={quickWriteStatus} quickAskShortcut={quickAsk?.enabled?quickAsk.shortcut:undefined} change={(key,value)=>change('general',key,value)} openApps={()=>goTo('privacy','settings-privacy-excludeApps')}/>
      </>
      case 'appearance': return <>
        <Group title={t('Display')}>
          <Row label={t('Theme')}><SegmentedControl label={t('Theme')} value={settings.appearance.theme} options={options([['system','System'],['light','Light'],['dark','Dark']])} onChange={value => change('appearance','theme', value as SolumSettings['appearance']['theme'])}/></Row>
          <Row label={t('Accent color')}><div className="accent-picker" role="group" aria-label={t('Accent color')}>
            {accentColors.map(accent => <button type="button" key={accent} className="accent-swatch" data-accent={accent} title={t((accent[0].toUpperCase()+accent.slice(1)) as MessageKey)} aria-label={t((accent[0].toUpperCase()+accent.slice(1)) as MessageKey)} aria-pressed={settings.appearance.accent === accent} onClick={() => change('appearance','accent',accent)}/>)}</div></Row>
          <Row label={t('Custom accent color')} hint={t('Colors adjust for readability in light and dark themes.')}><CustomAccent value={settings.appearance.accent} disabled={busy} onChange={value=>change('appearance','accent',value)}/></Row>
          {field('appearance','density','Interface density',options([['compact','Compact'],['comfortable','Comfortable'],['spacious','Spacious']]))}
          {field('appearance','textSize','Text size',options([['default','Default'],['large','Large'],['larger','Extra large']]))}
        </Group>
        <Group title={t('Layout')} hint={t('Saved for the next workspace launch.')}>
          {field('appearance','sidebarDefaultOpen','Open sidebar by default')}{field('appearance','inspectorDefaultOpen','Open inspector by default')}
        </Group>
        {sidebarPresets&&<Group title={t('Sidebar')}><div className="p-3 space-y-4"><SidebarPresetSettings sidebar={sidebarPresets}/><SidebarEditor sidebar={sidebarPresets} data={data} refresh={onData}/></div></Group>}
        <Group title={t('Preferences')}>
          <Row label={t('Reduce motion')} hint={t('System follows the Reduce Motion setting of this computer. On always leaves animations out, and Off keeps them.')}>
            <SegmentedControl label={t('Reduce motion')} value={settings.appearance.reducedMotion} options={options([['system','System'],['on','On'],['off','Off']])} onChange={value => change('appearance','reducedMotion', value as SolumSettings['appearance']['reducedMotion'])}/>
          </Row>
          {field('appearance','highContrast','Increase contrast')}
        </Group>
      </>
      case 'models': return <>
        <div className="settings-notice"><Cpu/><div><h3>{t('CLI-First Execution Policy')}</h3><p>{t('Models use their official installed CLI and its existing login, unless you add an API key of your own below. Solum never reads CLI tokens or uses them to call provider APIs.')}</p></div></div>
        <Presets {...choice}/>
        <Group title={t('Execution')} hint={t('Auto picks by the kind of message and how hard it is. Quota picks by what is left of your subscriptions. With both, Auto picks how strong a model answers and Quota picks whose. Manual always asks the default provider. You can still pick another model in the chat, and that always counts.')}>
          <RoutingMode {...choice}/>
        </Group>
        <Group title={t('Detected CLI providers')} hint={t('Installed does not mean signed in. Each CLI manages its own authentication.')}>
          {openConnect && <Row label={t('Connect an AI')} hint={t('Installs Claude Code or Codex when it is not here, and goes on to its sign-in.')}><button type="button" className="btn" onClick={openConnect}>{t('Connect an AI')}</button></Row>}
          {programRowsByBrand(pickable(data.models).filter(model => model.kind === 'cli' && (model.installed ?? model.available))).map(({brand:brandId,row:model}) => <Row key={brandId+':'+model.id} label={<span className="program-name"><ProgramMark id={brandId} size={18}/>{brand(brandId).name}</span>} hint={model.available&&model.id!=="grok"&&model.id!=="cursor-agent"&&!model.id.includes('/') ? undefined : said(model.note, NOTE_TEXTS, locale)}>{!model.id.includes('/')&&(model.available||model.signedIn!==undefined||model.id==='grok'||model.id==='cursor-agent'&&model.name==='Grok Build')
              ? <SignIn model={model.id} signedIn={model.signedIn} onChecked={onData}/>
              : !model.available&&<StatusPill>{t('Unavailable')}</StatusPill>}</Row>)}
        </Group>
        {data.models.filter(({id}) => id === APPLE_MODEL).map(model => <Group key={model.id} title={t('The model of this Mac')}>
          <Row label={<span className="program-name"><MarkOfModel id={model.id} name={model.name} size={18}/>{brandNameOf(model.id,model.name)}</span>} hint={said(model.note, NOTE_TEXTS, locale)}><StatusPill tone={model.available ? 'success' : 'neutral'}>{t(model.available ? 'Available' : 'Unavailable')}</StatusPill>
            {onData && <CheckAgain look={onData}/>}</Row>
        </Group>)}
        <ModelPrograms key={'programs:'+data.workspaceKey} changed={onData} unnamed={data.models.some(({id,name,installed})=>id==='cursor-agent'&&installed&&name===id)}/>
        <AiAccounts key={'accounts:'+data.workspaceKey} changed={onData}/>
        <ModelKeys key={'keys:'+data.workspaceKey} changed={onData}/>
        <Group title={t('Model discovery')}>
          {field('models','newModelNotices','Tell me about new models')}
        </Group>
        {settings.models.newModelNotices !== false && <ModelSuggestions key={JSON.stringify([data.workspaceKey, settings.privacy.homeLocalOnly, settings.privacy.privateMode, settings.privacy.privateLocalOnly])} pollMs={0}
          use={{ settings: settings.models, nameOf: id => data.models.find(model => model.id === id)?.name ?? id, pick: pickModel, used: next => { settingsNow.current=next;setSettings(next); syncSettingsPresentation(next); onSettings(next) }, tryIt: tryModel }}/>}
        <LocalModels settings={settings} nameOf={id => data.models.find(model => model.id === id)?.name ?? id} save={save} changed={onData}/>
        {!!consented.length && <Group title={t('Models you let learn from what you send')} hint={t('These models may use what is sent to them to improve themselves, and you have agreed to that for the terms as they are now. Take a yes back to be asked again the next time you pick that model.')}>
          {consented.map(id => <Row key={id} id={`learn-consent-${id}`} label={data.models.find(model => model.id === id)?.name ?? id}>
            <StatusPill tone="success">{t('Agreed')}</StatusPill>
            <button type="button" className="btn" disabled={busy} aria-label={t('Take back the yes for {model}', { model: data.models.find(model => model.id === id)?.name ?? id })} onClick={() => void change('models', 'learnsConsent', { [id]: '' })}>{t('Take back')}</button>
          </Row>)}
        </Group>}
        <Group title={t('Models and budget')}>
          {currentChatName&&currentChatModel!==modelGroup&&<Row label={t('Chat model')}>{currentChatName}</Row>}
          <Row label={t('Default provider')} id="settings-models-defaultProvider" hint={t('For every message without a choice of its own. A version and Fast mode are here only where the program really offers them.')}>
            <HomeModelControls models={forDefault} picked={settings.models.defaultProvider} defaultModel="solum-local" disabled={false} setting={{ id: 'settings-models-defaultProvider', label: t('Default provider') }}
              change={({ modelId: id }) => { if (id) pickModel(id, () => void change('models', 'defaultProvider', id)) }}/>
          </Row>
          {!hasModelSelection(settings.models.defaultProvider) && !forDefault.length && !currentChatName && <div className="settings-list"><p role="status">{t('No AI is connected yet.')}</p></div>}
          {defaultGone && <div className="settings-list"><p role="status">{t('The default model is not available now. No other model answers in its place. Choose another one here.')}</p></div>}
          {field('models','reasoningEffort','Reasoning effort',levels,'How long a model thinks. It is apart from which model answers. “Automatic” leaves it to Auto where that goes by how hard a message is, and to the program everywhere else. A model that lacks a level uses the next lower one, and says so.')}
          <Row label={t('Set a monthly limit')} id="settings-models-monthlyLimit" hint={t('Only the cost that a provider reports counts.')}>
            <button id="settings-models-monthlyLimit" type="button" role="switch" className="mac-switch" aria-label={t('Set a monthly limit')} aria-checked={settings.models.monthlyBudgetUsd>0} disabled={busy} onClick={()=>void change('models','monthlyBudgetUsd',settings.models.monthlyBudgetUsd>0?0:10)}><span/></button>
          </Row>
          {settings.models.monthlyBudgetUsd>0&&<>
            {field('models','monthlyBudgetUsd','Monthly limit (USD)')}
            {field('usage','quotaWarningThresholdPct','Tell me when this much of it is used (%)')}
            {field('usage','resetDayOfMonth','Your budget starts again on day',undefined,'The day of each month when your own limit starts over. The limits of Claude, Codex and Grok each start over at their own time.')}
          </>}
          {field('models','autoFallbackOnRateLimit','Auto-fallback on rate limit')}
          {field('models','autoTaskProposals','Automatically propose Tasks',undefined,'For explicit work requests in Home. Creates an inert local Task, and a project when the work will last; workers never start without separate exact approval. For something at a set time, it shows a scheduled job, which is saved only after your yes.')}
          {field('models','whenOffline','When there is no connection',options([['local','Use a model on this computer'],['wait','Wait until there is a connection'],['tell','Only tell me']]),'With a model on this computer, one in Ollama or Apple Intelligence answers in place of a model that cannot be reached, and the answer says so. The model that you picked stays picked. When you wait, your message stays in the conversation and goes out once when there is a connection. Solum does that only when it is certain that the message has not arrived. Codex, for example, does not say so. Then Solum tells you, and your words stay in the field, so that you can send them again.')}
          <div className="settings-list"><h4>{t('Provider priority')}</h4><p className="muted">{t('Highest priority first.')}</p>
            <OrderList label={t('Provider priority')} order={settings.models.providerPriority} models={data.models} save={order => void change('models','providerPriority',order)} pick={pickModel}/></div>
        </Group>
        <Roles {...choice} options={providerOptions}/>
        <AutoAndQuota {...choice}/>
        <Group title={t('Warnings before a limit')} hint={t('Once for each window, when a program says that this much of its limit is used: with an answer, or when Solum asks it for its usage.')}>
          {field('models','limitWarnings','Warn me before a limit')}{field('models','limitWarningPct','Warn at (%)')}
        </Group>
        <Group title={t('Soft limits for Auto')} hint={t('Tokens in and out in a budget period, as Solum counts them. This is not the quota of the provider and no hard cap: only finished requests count, so a large one or several at once can go past it. Auto then passes over the model until the period starts over. A model that you pick yourself is always asked.')}>
          {limited.map(({value:model,label}) => <Row key={model} id={`token-limit-${model}`} label={label}><ValueInput id={`token-limit-${model}`} label={t('Soft limit for {model}, in tokens a month',{model:label})} value={settings.models.tokenLimits[model]??0} zeroAsBlank placeholder={t('No limit')}
            min={SETTING_RANGES['models.tokenLimits'][0]} max={SETTING_RANGES['models.tokenLimits'][1]} onChange={tokens=>change('models','tokenLimits',{[model]:tokens as number})}/></Row>)}
          {!limited.length && <p className="muted">{t('No model outside this computer is installed.')}</p>}
          {field('models','tokenCapMonth','All models together, in tokens a month')}
        </Group>
        <Group title={t('Soft limits for a day')} hint={t('Counted in the same way, from midnight to midnight. Models in Ollama and Apple Intelligence are not part of “All models together”.')}>
          {limited.map(({value:model,label}) => <Row key={model} id={`daily-limit-${model}`} label={label}><ValueInput id={`daily-limit-${model}`} label={t('Daily limit for {model}, in tokens',{model:label})} value={settings.models.dailyTokenLimits[model]??0} zeroAsBlank placeholder={t('No limit')}
            min={SETTING_RANGES['models.dailyTokenLimits'][0]} max={SETTING_RANGES['models.dailyTokenLimits'][1]} onChange={tokens=>change('models','dailyTokenLimits',{[model]:tokens as number})}/></Row>)}
          {field('models','tokenCapDay','All models together, in tokens a day')}
        </Group>
      </>
      case 'memory': return <>
        <Group title={t('Memory')}>
          <ActiveMemoryChoice value={settings.memory.activeSystem} statuses={data.memoryStatuses} disabled={busy} refresh={onData}/>
          {plugin&&<Row label={t('Let Home search this memory')} id="settings-memory-homePlugin" hint={t('{name} is a plugin. Its program gets words of your questions and could send them on. Your yes is for this plugin alone, and never for a question that stays on this computer.',{name:data.memoryStatuses.find(({kind})=>kind===plugin)?.name??plugin})}>
            <button id="settings-memory-homePlugin" type="button" role="switch" className="mac-switch" aria-label={t('Let Home search this memory')} aria-checked={settings.memory.homePlugin===plugin} disabled={busy} onClick={()=>void change('memory','homePlugin',settings.memory.homePlugin===plugin?'':plugin)}><span/></button>
          </Row>}
          {field('memory','autoIndexCaptures','Auto-index captures',undefined,'Off keeps imported captures as records only.')}
          {field('memory','timelineWindowDays','Timeline window (days)',undefined,'How far the timeline in Memory goes back.')}
        </Group>
        <Group title={t('Memory connections and migration')}><MemoryManagement data={data} refresh={onData}/></Group>
        <Group title={t('Earlier conversations')}><EarlierConversations data={data} refresh={onData}/></Group>
        <Group title={t('Search')} hint={t('Weights say how much each signal counts in a search.')}>
          {field('memory','retrievalMode','Search method',options([['hybrid','Combined'],['keyword','Words'],['vector','Meaning'],['hierarchy','Memory layers']]))}
          <MeaningSearch settings={settings} save={save} busy={busy} onData={onData}/>
          <Row label={t('Local models in Ollama')} hint={t('See which ones are here, and get one that is missing.')}><button type="button" className="btn" onClick={()=>goTo('models','local-models')}>{t('Open')}</button></Row>
          {numberWithSwitch({ id:'settings-memory-keywordWeight', switchLabel:'Use words', fieldLabel:'Weight of words', value:settings.memory.keywordWeight, onValue:60, range:SETTING_RANGES['memory.keywordWeight'], onChange:value=>change('memory','keywordWeight',value) })}
          {numberWithSwitch({ id:'settings-memory-vectorWeight', switchLabel:'Use meaning', fieldLabel:'Weight of meaning', value:settings.memory.vectorWeight, onValue:40, range:SETTING_RANGES['memory.vectorWeight'], onChange:value=>change('memory','vectorWeight',value) })}
          {numberWithSwitch({ id:'settings-memory-hierarchyWeight', switchLabel:'Use memory layers', fieldLabel:'Weight of memory layers', value:settings.memory.hierarchyWeight, onValue:20, range:SETTING_RANGES['memory.hierarchyWeight'], onChange:value=>change('memory','hierarchyWeight',value) })}
          {field('memory','rerank','Rank the best hits again')}{field('memory','defaultSearchLimit','Default search limit')}
        </Group>
      </>
      case 'connections': return <>
        <Group title={t('Services')}>
          {field('connections','mcpServerEnabled','MCP server enabled',undefined,'Off shuts out every agent from its next request on.')}{field('connections','mcpHttpEnabled','HTTP MCP transport enabled')}
        </Group>
        <RecordSources data={data} settings={settings} goTo={goTo} openConnections={openConnections&&(()=>navigate(openConnections))}/>
      </>
      case 'scheduler': return <Group title={t('Automation policy')} hint={t('Each job has its own switch in the Scheduler view.')}>
        {field('scheduler','enabled','Unified scheduler enabled',undefined,'Off pauses every job. You can still run one yourself.')}
        {field('scheduler','timeZone','Time zone',undefined,'Such as Asia/Seoul. Empty uses the zone of this computer.')}
        {numberWithSwitch({ id:'settings-scheduler-evalAlertPct', switchLabel:'Tell me when an evaluation scores below', fieldLabel:'Score below (%)', hint:'By top 1 for retrieval and grounded answers for answers.', value:settings.scheduler.evalAlertPct, onValue:50, range:SETTING_RANGES['scheduler.evalAlertPct'], onChange:value=>change('scheduler','evalAlertPct',value) })}
        {field('scheduler','briefModel','Model for the morning brief',[{value:'',label:t('No model')},{value:'auto',label:t('Auto')},...providerOptions,...(settings.scheduler.briefModel&&settings.scheduler.briefModel!=='auto'&&!providerOptions.some(({value})=>value===settings.scheduler.briefModel)?[{value:settings.scheduler.briefModel,label:modelLabel(settings.scheduler.briefModel,data.models,t)}]:[])],'It writes one to three sentences above the list. For that it gets the titles, times and places of what the list has, once a day, and no texts. “No model” sends nothing, and the list is the same.')}
      </Group>
      case 'privacy': return <>
        {appleConnectionClient.here() ? <div id="device-permissions" tabIndex={-1}>
          <Group title={t('What Solum may use on this Mac')}>
            {permissions ? <>
              <DevicePermissions disabled={busy} reopen={<button type="button" className="btn" onClick={()=>navigate(()=>{
                void reopenForPermissions(data.workspaceKey).catch(()=>setError(t('Desktop action could not be completed.')))
              })}>{t('Open again')}</button>}/>
              <button type="button" className="btn" onClick={()=>setPermissions(false)}>{t('Done')}</button>
            </> : <PermissionSummary/>}
          </Group>
        </div> : <Group title={t('Permissions of this computer')}><DevicePermissions/></Group>}
        {incognito && <IncognitoSettings state={data.incognito} {...incognito}/>}
        <Group title={t('Home chat privacy')}>
          {field('privacy','homeLocalOnly','Keep Home chats on this computer',undefined,'No web search or external tools. Private turns and drafts stay private even after switching this off. Waiting messages are held.')}
          {field('privacy','homeWebSearch','Allow automatic web search in Home',undefined,'Claude and Codex can look up what your message needs. No web search when Home chats stay on this computer.')}
        </Group>
        <Group title={t('Meeting automation')}>
          {can.capture&&<MeetingSettings refresh={onData}/>}
          {can.speech&&field('privacy','meetingAutoSummary','Transcript and summary after a recording',options([['solum-local','On'],['off','Off']]),'After a normal Stop, Solum tries to transcribe and summarize on this computer only, if local speech recognition is allowed.')}
          {can.system!=='mac'&&<div className="p-3"><SpeechSetup all ready={()=>onData?.()}/></div>}
        </Group>
        <Group title={t('Privacy at a glance')} hint={t('How it is at this moment. A copy or a file holds the same: numbers, switches and fixed sentences, and no title, path or name. Solum sends it nowhere.')}>
          <PrivacyOverview settings={data.settings} open={goTo} openSent={openSent?()=>navigate(openSent):undefined}/>
        </Group>
        <Group title={t('Execution policy')} hint={t('Structural provenance always controls execution. External content and agents cannot gain execution authority by changing these preferences.')}>
          {field('privacy','gateStrictness','Execution Gate strictness',options([['standard','Standard'],['strict','Strict']]),'For agents that are connected through MCP. Standard is how it has worked so far. Strict lets them read, and propose changes to memory. They cannot add records, run jobs or change how Solum looks. It does not hold back other programs on this computer.')}
          {field('privacy','agentAskWait','How long an agent’s question waits',options([['hour','One hour'],['evening','Until 9 in the evening'],['day','One day']]),'When an agent over MCP wants to change something, it waits this long for your answer. After that it can no longer be allowed, and is listed as not answered for a day. A question that comes in the evening waits an hour. This counts for new questions.')}
          {field('privacy','flagSuspiciousDirectives','Flag suspicious directives',undefined,'Marks text from elsewhere that reads like orders to an AI. It is never followed either way.')}
        </Group>
        {openPermissions && <Group title={t('What you have allowed')} hint={t('Tools, agents, messengers, folders and everything else that may act or reach beyond this workspace, with a button to take each of them back.')}>
          <Row label={t('What you have allowed')}><button type="button" className="btn" onPointerDown={event=>event.preventDefault()} onClick={()=>navigate(openPermissions)}>{t('Look at it')}</button></Row>
        </Group>}
        <Group title={t('What leaves your computer')} hint={t('Solum writes down every request to a model, every call of your tools and every answer in a messenger: when, where to, and what was in it by name. The list stays on this computer.')}>
          {numberWithSwitch({ id:'settings-privacy-sentRetentionDays', switchLabel:'Delete old entries of the list automatically', fieldLabel:'Keep the list for (days)', hint:'Entries older than this are deleted every night.', value:settings.privacy.sentRetentionDays, onValue:30, range:SETTING_RANGES['privacy.sentRetentionDays'], onChange:value=>change('privacy','sentRetentionDays',value) })}
          {field('privacy','keepSentText','Keep the exact words, too',undefined,'From now on. It is a second copy of your messages, notes and files in this workspace and its backups, and it stays when you delete the original. Switching it off deletes the words that were kept here, not those in backups.')}
          {openSent && <Row label={t('The list')}><button type="button" className="btn" onPointerDown={event=>event.preventDefault()} onClick={()=>navigate(openSent)}>{t('Open the list')}</button></Row>}
        </Group>
        <Group title={t('Pictures of the screen')} hint={t('When you draw around a part of a Timeline picture and ask about it, the model gets the text of the whole screen and where the marked part is. A picture of the marked part goes only to a model whose own list says it sees pictures. The first time it would go to a model that is not on this computer, Solum asks and shows the picture, the model and the company or computer that gets it. The answer is remembered here. Private mode and incognito stay stronger: with private mode on, only the text goes.')}>
          {field('privacy','pictureOutside','Pictures of the screen going to a model outside this computer',options([['','Ask me each time'],['always','Always'],['text_only','Only the text on the screen (OCR)'],['local_only','Only an AI on this computer'],['never','Not allowed']]))}
        </Group>
        <Group title={t('Private mode')} hint={t('Takes personal data out of every request to a model that does not run on this computer: chats, notes, files, meetings, scheduled runs and what it searches the web for. It puts the data back into the answer here. Your tools get the real data, so a call that has any asks you first. Messengers and agents get what they need as before.')}>
          {field('privacy','privateMode','Private mode',undefined,'It recognizes email addresses, phone and card numbers, Korean resident numbers, many keys and passwords, and the names in your list below. Other names, street addresses and dates of birth it takes out where the words around them make it sure, in English, Korean and Japanese. It misses some, and does not recognize health or money matters. You can also switch it on for one message, for the conversation or for a project.')}
          {field('privacy','privateLocalOnly','Only models on this computer',undefined,'With private mode on, no other model is asked at all. What needs one, such as a search of the web, does not work then.')}
          <PillList id="settings-privacy-privateNames" label={t('Names and words to take out')} items={settings.privacy.privateNames} onChange={value => change('privacy','privateNames',value)}/>
          <PrivateModeTry/>
        </Group>
        {can.capture&&<Group title={t('Capture of the screen')} hint={t(RECORDING)}>
          <ScreenRecording first={data.capture} refresh={onData}>{field('connections','captureIntervalSec','Capture interval (sec)',undefined,'A screen that has not changed is not kept again.')}</ScreenRecording>
        </Group>}
        <Group title={t('Captured text')} hint={t(can.capture?'For what Solum takes from the screen. Your own notes and chats and the transcripts of meetings are never changed.':'For the captures of an import. Your own notes and chats and the transcripts of meetings are never changed.')}>
          {field('privacy','scrubCaptures','Remove keys and passwords from captured text',undefined,'Before it is stored. Known kinds of keys, and what stands behind a label such as “password:”, become [redacted]. Not everything can be recognized: a password without a label stays, and so does one in a picture. A change here counts for new captures.')}
          {can.capture&&field('privacy','skipSecureFields','Skip capture while a password field is active',undefined,'The whole capture is left out, and only how often that happened is counted. It works where an app tells the system that it is a password field, as most apps and browsers do. Some tell it all the time, such as Terminal with Secure Keyboard Entry, and are then never captured.')}
        </Group>
        <Group title={t('Capture exclusions')} hint={t('Exclusions apply before ingestion and take effect immediately.')}>
          {([['excludeApps','Excluded Apps'],['excludeNotificationApps','Excluded Notification Apps'],['excludeNotificationKeywords','Excluded Notification Keywords']] as const).map(([key,label]) => <PillList key={key} id={`settings-privacy-${key}`} label={t(label)} items={settings.privacy[key]} onChange={value => change('privacy',key,value)}/>)}
        </Group>
        <Group title={t('Extensions')} hint={t('When you search for a server under Connections, your words go to the MCP Registry, and the name of a package goes to npm. Nothing else is sent there, and nothing at all while you do not search.')}>
          <Row label={t('MCP Registry and npm')}><StatusPill>{t('Only when you search')}</StatusPill></Row>
          <Row label={t('GitHub, for skills')}><StatusPill>{t('Only when you look for one')}</StatusPill></Row>
        </Group>
        <Group title={t('Anonymous usage')} hint={t('Off unless you opt in. This version still sends nothing. You can change this later.')}>
          <TelemetryPanel shareSetting={settings.privacy.telemetryShare} changed={onData}/>
        </Group>
        <Group title={t('Problem reports')} hint={t('Solum never sends diagnostics. A report is made only when you ask for it, and you see all of it before you save or copy it.')}>
          <Row label={t('Report a problem')}><button type="button" className="btn" aria-haspopup="dialog" onClick={() => help('report')}>{t('Report a problem')}</button></Row>
        </Group>
      </>
      case 'usage': return <Group title={t('Usage preferences')} hint={t('Every request to a model is counted. Its text is not stored there.')}>
        {field('usage','showCompactIndicator','Show subscription quotas in sidebar')}{field('usage','showEstimatedBadges','Show Measured vs Estimated badges')}
      </Group>
      case 'advanced': return <>
        <Group title={t('Local daemon')}>
          {numberWithSwitch({ id:'settings-advanced-dataRetentionDays', switchLabel:'Delete old captures automatically', fieldLabel:'Keep captures for (days)', hint:'Older ones are deleted every night, except bookmarked ones and those in use.', value:settings.advanced.dataRetentionDays, onValue:30, range:SETTING_RANGES['advanced.dataRetentionDays'], onChange:value=>change('advanced','dataRetentionDays',value) })}
          {can.system==='mac'&&numberWithSwitch({ id:'settings-advanced-shrinkCapturePicturesDays', switchLabel:'Shrink old capture pictures', fieldLabel:'Shrink old capture pictures (days)', hint:"Pictures of captures older than this are made half the size every night with the Mac's own tool. Bookmarked captures keep their full picture.", value:settings.advanced.shrinkCapturePicturesDays, onValue:7, range:SETTING_RANGES['advanced.shrinkCapturePicturesDays'], onChange:value=>change('advanced','shrinkCapturePicturesDays',value) })}
          {numberWithSwitch({ id:'settings-advanced-soundRetentionDays', switchLabel:'Delete old meeting sound automatically', fieldLabel:'Keep the sound of meetings for (days)', hint:'Older sound is deleted every night, for good. The meeting, its transcript and its summary stay. Bookmarked meetings and those without a transcript keep their sound.', value:settings.advanced.soundRetentionDays, onValue:30, range:SETTING_RANGES['advanced.soundRetentionDays'], onChange:value=>change('advanced','soundRetentionDays',value) })}
          {numberWithSwitch({ id:'settings-advanced-trashRetentionDays', switchLabel:'Empty the trash automatically', fieldLabel:'Keep the trash for (days)', hint:'Records that have been in the trash for longer are removed for good every night. Captures in the trash also go when they are older than captures are kept.', value:settings.advanced.trashRetentionDays, onValue:30, range:SETTING_RANGES['advanced.trashRetentionDays'], onChange:value=>change('advanced','trashRetentionDays',value) })}
          {numberWithSwitch({ id:'settings-advanced-versionRetentionDays', switchLabel:'Remove earlier versions of memory pages automatically', fieldLabel:'Keep earlier versions of memory pages for (days)', hint:'What a page was before a change is removed for good this many days after the change, every night. Deleted pages go by the days for the trash.', value:settings.advanced.versionRetentionDays, onValue:90, range:SETTING_RANGES['advanced.versionRetentionDays'], onChange:value=>change('advanced','versionRetentionDays',value) })}
        </Group>
        <Group title={t('Chats')}><OlderChats data={data}/></Group>
        <Group title={t('Backups')}>
          {field('advanced','backupDir','Folder for backups',undefined,'A whole path, outside the workspace. Solum does not send backups anywhere.')}
          {field('advanced','backupsKept','Scheduled backups to keep',undefined,'Older scheduled ones of this workspace are deleted. The ones you make yourself stay.')}
          <BackupPanel folder={data.settings.advanced.backupDir} jobs={data.jobs} changed={onData}/>
        </Group>
        <Group title={t('Sync between your devices')}><SyncPanel changed={onData}/></Group>
        {openSetup && <Group title={t('Setup Wizard')} hint={t('Opens the first-start questions again: memory, the default model, and exclusions.')}>
          <Row label={t('Run setup again')}><button type="button" className="btn" onPointerDown={event=>event.preventDefault()} onClick={()=>navigate(openSetup)}>{t('Run setup again')}</button></Row>
        </Group>}
        <Group title={t('Export everything')}><ExportPanel workspace={data.workspaceDir}/></Group>
        <Group title={t('Setup health')}><DoctorPanel/></Group>
        <Group title={t('Safe mode and crash log')}><RecoveryPanel changed={onData}/></Group>
        <Group title={t('Storage of captures')}><StoragePanel removed={onData}/></Group>
        <Group title={t('Import from Reprise')}>
          <RepriseImport refresh={onData}/>
        </Group>
        <Group title={t('Prepare to remove Solum')}><RemovalPanel workspace={data.workspaceDir}/></Group>
        <Group title={t('Restore defaults')}><Row label={t('Reset all settings')}><button type="button" className="btn danger" onClick={() => setReset('all')}>{t('Reset all settings')}</button></Row></Group>
      </>
      case 'about': return <AboutSolum/>
    }
  }
  return <dialog ref={dialog} className="settings-window settings-backdrop" aria-label={t('Settings')} onCancel={event => { event.preventDefault(); navigate(close) }}>
    <aside className="settings-sidebar"><h2>{t('Settings')}</h2><div role="tablist" aria-label={t('Settings')} aria-orientation="vertical">
      {settingsTabs.map(({id,title,icon:Icon},index) => <button type="button" key={id} role="tab" id={`settings-tab-${id}`} aria-controls={`settings-pane-${id}`} aria-selected={tab===id} tabIndex={tab===id?0:-1} onPointerDown={event=>event.preventDefault()} onClick={() => navigate(()=>{setTab(id);setReset(undefined);document.getElementById(`settings-tab-${id}`)?.focus()})} onKeyDown={event => {
        let next = index
        if (event.key==='ArrowDown' || event.key==='ArrowRight') next=(index+1)%settingsTabs.length
        else if (event.key==='ArrowUp' || event.key==='ArrowLeft') next=(index+settingsTabs.length-1)%settingsTabs.length
        else if (event.key==='Home') next=0
        else if (event.key==='End') next=settingsTabs.length-1
        else return
        event.preventDefault();navigate(()=>{setTab(settingsTabs[next].id);setReset(undefined);document.getElementById(`settings-tab-${settingsTabs[next].id}`)?.focus()})
      }}><Icon/><span>{t(title)}</span></button>)}
    </div><p>{t('Most changes save automatically.')}</p></aside>
    <div className="settings-content"><div className="settings-header"><div><h2>{t(current.title)}</h2><p>{t(current.description)}</p></div><div className="flex gap-2">
      <button type="button" className="icon" aria-label={t('Help: {topic}', { topic: t(current.title) })} title={t('Help: {topic}', { topic: t(current.title) })} aria-haspopup="dialog" onClick={() => help(`settings:${tab}`)}><CircleHelp/></button>
      <button type="button" className="icon" aria-label={t('Close')} disabled={busy} onPointerDown={event=>event.preventDefault()} onClick={()=>navigate(close)}><X/></button></div></div>
      <div className="settings-pane" role="tabpanel" id={`settings-pane-${tab}`} aria-labelledby={`settings-tab-${tab}`} tabIndex={0} key={tab}>
        <PendingSettingFields.Provider value={fields.current}><fieldset disabled={busy} className="settings-fields" onFocus={event => { focused.current = event.target }}>{pane()}</fieldset></PendingSettingFields.Provider>
        {reset && <section className="settings-confirm" role="alertdialog" aria-label={reset==='all' ? t('Reset all settings to defaults?') : t('Reset {section}?',{section:t(settingsTabs.find(item=>item.id===reset)!.title)})}>
          <h3>{reset==='all' ? t('Reset all settings to defaults?') : t('Reset {section}?',{section:t(settingsTabs.find(item=>item.id===reset)!.title)})}</h3><p>{t('Your saved preferences will be replaced with defaults. This cannot be undone.')}</p>
          <div><button className="btn" disabled={busy} onClick={() => setReset(undefined)}>{t('Cancel')}</button><button className="btn danger" disabled={busy} onClick={confirmReset}>{t('Reset')}</button></div>
        </section>}
      </div>
      <footer className="settings-footer"><div role={error?'alert':'status'}>{tab === 'about' ? '' : error ? `${t('Settings could not be saved.')} ${error}` : t(busy?'Saving…':'Saved')}</div><div className="flex flex-wrap justify-end gap-2">{failedPendingSave&&error&&!busy&&<button type="button" className="btn" onPointerDown={event=>event.preventDefault()} onClick={()=>{if(currentWorkspace()&&!lock.current)close()}}>{t('Discard unsaved changes and close')}</button>}{tab !== 'about' && <button type="button" className="btn" disabled={busy} onPointerDown={event=>event.preventDefault()} onClick={()=>navigate(()=>setReset(tab))}>{t('Reset current tab')}</button>}</div></footer>
    </div>
    {asking && <LearnConsentDialog model={asking.model} error={askError || undefined} onChoose={how => void answerLearn(how)} />}
  </dialog>
}
