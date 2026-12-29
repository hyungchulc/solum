import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ArrowLeft, Check, Cloud, Cpu, Sparkles, Terminal, X } from 'lucide-react'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { startAuto } from '../../../../packages/core/src/settings/presets'
import { said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import type { ExclusionRules } from '../../../../packages/core/src/types'
import type { OnboardingConnections } from '../api'
import { readDevicePermissions, type DevicePermission } from '../devicePermissions'
import { ExclusionEditor } from './SecurityView'
import { Disclosure, Mark, memoryNames, StatusPill, errorMessage, useAction, type ViewProps } from './ui'
import { AssistantIdentityFields, AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity, normalizeAssistantName } from '../../../../packages/core/src/settings/assistantIdentity'

const steps = ['Models and agents','Permissions','Workspace & Memory','Privacy'] as const satisfies readonly MessageKey[]

const permissionName = {
  screen: 'Screen Recording', microphone: 'Microphone', speech: 'Speech Recognition', accessibility: 'Accessibility',
} as const satisfies Record<DevicePermission['id'], MessageKey>

const permissionState = {
  granted: 'Allowed', denied: 'Not allowed', prompt: 'Not asked yet', unknown: 'Unknown', 'not-here': 'Not on this computer',
} as const satisfies Record<DevicePermission['state'], MessageKey>

const sameRules = (left: ExclusionRules, right: ExclusionRules) => JSON.stringify(left) === JSON.stringify(right)

const privacyChoice = (data: ViewProps['data']) => ({
  asked: data.settings.privacy.telemetryAsked,
  share: data.settings.privacy.telemetryShare,
})
const memoryIdentity = (data: ViewProps['data'], kind: ViewProps['data']['activeMemorySystem']) => {
  const status = data.memoryStatuses.find(item=>item.kind===kind)
  return status ? [status.kind,status.instance,status.rootDir,status.unavailableDir,status.pluginDir] : undefined
}

const chosenModel = (settings: ViewProps['data']['settings']) =>
  isChoosing(settings.models.routingMode) ? settings.models.routingMode : settings.models.defaultProvider

type ModelCard={id:string;name:string;available:boolean;note:string;accountNote?:string;status:MessageKey;tone:'success'|'warning'|'neutral'}
function modelCards(models:ViewProps['data']['models'],found?:OnboardingConnections):ModelCard[]{
  const detected=new Map(found?.clis.map(cli=>[cli.id,cli]))
  const rows:ModelCard[]=models.map(model=>{
    const cli=detected.get(model.id)
    detected.delete(model.id)
    const status:MessageKey=cli&&!cli.installed?'Not installed':cli&&!cli.runnable?'Installed, not used yet':cli?.signedIn===true?'Signed in':cli?.signedIn===false?'Not signed in':cli&&found?.signInChecked?'Unknown':model.kind==='cli'&&model.available?'Installed':model.id==='grok'&&model.installed?'Installed, not used yet':model.available?'Available':'Unavailable'
    return {id:model.id,name:model.name,available:model.available&&cli?.signedIn!==false&&(!cli||cli.runnable),note:cli?.compatibility?cli.compatibilityNote??model.note:cli?.note??model.note,...(cli?.compatibility&&found?.signInChecked&&{accountNote:cli.note}),status,tone:status==='Signed in'||status==='Available'?'success':status==='Not signed in'?'warning':'neutral'}
  })
  for(const cli of detected.values()){
    const status:MessageKey=!cli.installed?'Not installed':!cli.runnable?'Installed, not used yet':cli.signedIn===true?'Signed in':cli.signedIn===false?'Not signed in':found?.signInChecked?'Unknown':'Installed'
    rows.push({id:cli.id,name:cli.name,available:false,note:cli.compatibility?cli.compatibilityNote??cli.note:cli.note,...(cli.compatibility&&found?.signInChecked&&{accountNote:cli.note}),status,tone:status==='Signed in'?'success':status==='Not signed in'?'warning':'neutral'})
  }
  if(found&&!models.some(model=>model.id==='ollama'||model.id.startsWith('ollama/'))){
    const status:MessageKey=found.ollama.installed?'Installed':'Not installed'
    rows.push({id:'ollama',name:'Ollama',available:false,note:found.ollama.note,status,tone:'neutral'})
  }
  return rows
}
function ProviderMark({id}:{id:string}){
  if(id==='solum-local')return <Mark width={22}/>
  if(id==='auto')return <Sparkles/>
  if(id==='ollama'||id.startsWith('ollama/'))return <Cpu/>
  // Neutral monograms rather than unofficial copies of provider logos.
  const initials:Record<string,string>={claude:'Cl',codex:'Cx',grok:'G',agy:'Ag','cursor-agent':'Cu',opencode:'OC'}
  return Object.hasOwn(initials,id)?<span>{initials[id]}</span>:<Terminal/>
}
function SetupFrame({firstRun,close,busy,children}:{firstRun:boolean;close:()=>void;busy:boolean;children:ReactNode}){
  const {t}=useI18n()
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const element=dialog.current;if(!element)return;element.showModal();return()=>element.close()},[firstRun])
  return firstRun?<main className="setup-shell"><section className="setup-frame setup-first-run" role="dialog" aria-label={t('Setup Wizard')}>{children}</section></main>
    :<dialog ref={dialog} className="setup-dialog" aria-label={t('Setup Wizard')} onCancel={event=>{event.preventDefault();if(!busy)close()}}><div className="setup-frame">{children}</div></dialog>
}

export function OnboardingModal({data,refresh,defaultModel,close,firstRun=false,complete}:ViewProps & {
  defaultModel:string; close:()=>void; firstRun?:boolean; complete?:(verified:ViewProps['data'])=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [step,setStep] = useState(0)
  const [initialIdentity] = useState(()=>assistantIdentity(data.settings.general))
  const [identity,setIdentity] = useState(initialIdentity)
  const identityName = normalizeAssistantName(identity.assistantName)
  const [kind,setKind] = useState(data.activeMemorySystem)
  const [model,setModel] = useState(defaultModel)
  const [folder,setFolder] = useState('')
  const [found,setFound] = useState<OnboardingConnections>()
  const [detecting,setDetecting] = useState(false)
  const [detectError,setDetectError] = useState('')
  const [permissions,setPermissions] = useState<DevicePermission[]>([])
  const [share,setShare] = useState<boolean | undefined>(data.settings.privacy.telemetryAsked ? data.settings.privacy.telemetryShare : undefined)
  const {run,busy,error,clear} = useAction(refresh)
  const formId=useId(), scroll=useRef<HTMLDivElement>(null), heading=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;heading.current?.focus({preventScroll:true})},[step])
  const opened = useRef({ memoryIdentities: new Map(data.memoryStatuses.map(item=>[item.kind,memoryIdentity(data,item.kind)])), workspace: data.workspaceKey, model: defaultModel, savedModel: chosenModel(data.settings), memory: data.activeMemorySystem, rules: data.exclusionRules, privacy: privacyChoice(data) })
  const alive = useRef(true)
  const completionSaved=useRef(false)
  const pending = useRef<AbortController | undefined>(undefined)

  const look = async (signIn: boolean) => {
    pending.current?.abort()
    const abort = new AbortController()
    pending.current = abort
    setDetecting(true); setDetectError('')
    try {
      const next = (signIn ? await api.onboardingSignIn(abort.signal) : await api.onboarding(abort.signal)).connections
      if (alive.current && !abort.signal.aborted && data.workspaceKey === opened.current.workspace) {setFound(next);if(signIn)await refresh()}
    } catch (failure) {
      if (alive.current && !abort.signal.aborted) setDetectError(errorMessage(failure))
    } finally { if (alive.current && pending.current === abort) setDetecting(false) }
  }

  useEffect(() => {
    alive.current = true
    void look(false)
    void readDevicePermissions().then(next => { if (alive.current) setPermissions(next) })
    return () => { alive.current = false; pending.current?.abort() }
  }, [])

  const finish = async (rules: ExclusionRules) => {
    if (share === undefined || identityName===undefined) return false
    let verified:ViewProps['data']|undefined
    const verify=async()=>{
      verified=await api.bootstrap()
      if(!alive.current||verified.workspaceKey!==opened.current.workspace||!verified.settings.general.onboardingCompleted)throw new Error(t('Setup completion could not be verified. Try again.'))
    }
    const ok = await run('finish', async () => {
      if(firstRun&&completionSaved.current){await verify();return}
      const fresh = await api.bootstrap()
      if (!alive.current || fresh.workspaceKey !== opened.current.workspace) throw new Error('This workspace changed. Setup was not saved.')
      const identityEdited = identityName!==initialIdentity.assistantName || identity.assistantIcon!==initialIdentity.assistantIcon
      if (identityEdited && JSON.stringify(assistantIdentity(fresh.settings.general))!==JSON.stringify(initialIdentity)) throw new Error(t('Assistant identity changed while Setup was open. Setup was not saved.'))
      const rulesEdited = !sameRules(rules, opened.current.rules)
      const modelEdited = model !== opened.current.model
      const memoryEdited = kind !== opened.current.memory
      const folderEdited = folder.trim() !== ''
      const privacyEdited = !opened.current.privacy.asked || share !== opened.current.privacy.share
      if (privacyEdited && JSON.stringify(privacyChoice(fresh)) !== JSON.stringify(opened.current.privacy)) throw new Error(t('Privacy choice changed while Setup was open. Setup was not saved.'))
      if (rulesEdited && !sameRules(fresh.exclusionRules, opened.current.rules)) throw new Error('Exclusions changed while Setup was open. Setup was not saved.')
      if (modelEdited && chosenModel(fresh.settings) !== opened.current.savedModel) throw new Error('The default model changed while Setup was open. Setup was not saved.')
      if (modelEdited && !modelCards(fresh.models,found).some(item=>item.id===model&&item.available)) throw new Error(t('The selected model is no longer available. Choose another.'))
      if ((memoryEdited || folderEdited) && (fresh.activeMemorySystem !== opened.current.memory
        || JSON.stringify(memoryIdentity(fresh,opened.current.memory)) !== JSON.stringify(opened.current.memoryIdentities.get(opened.current.memory))
        || JSON.stringify(memoryIdentity(fresh,kind)) !== JSON.stringify(opened.current.memoryIdentities.get(kind))))
        throw new Error('The memory system changed while Setup was open. Setup was not saved.')
      if (folder.trim()) await api.connect(kind, folder.trim())
      else if (memoryEdited) await api.switchMemory(kind)
      if (rulesEdited) await api.saveRules(rules)
      const saved=await api.updateSettings({
        general: { onboardingCompleted: true, ...(identityEdited ? {assistantName:identityName,assistantIcon:identity.assistantIcon} : {}) },
        ...(privacyEdited ? { privacy: { telemetryAsked: true, telemetryShare: share } } : {}),
        ...(modelEdited ? { models: isChoosing(model) ? { routingMode: model, ...(model !== 'quota' && startAuto(fresh.settings.models)) } : { routingMode: 'manual' as const, defaultProvider: model } } : {}),
      })
      if(firstRun){
        if(!saved.settings.general.onboardingCompleted)throw new Error(t('Setup completion could not be verified. Try again.'))
        completionSaved.current=true
        await verify()
      }
    })
    if(ok&&alive.current){if(firstRun&&verified)complete?.(verified);else if(!firstRun)close()}
    return ok
  }

  const cards = modelCards(data.models, found)
  const ollama=cards.filter(card=>card.id.startsWith('ollama/'))
  const shown=ollama.length>1?cards.filter(card=>!card.id.startsWith('ollama/')):cards
  const tile=(card:ModelCard)=><label key={card.id} className="setup-provider" data-selected={model===card.id} data-disabled={!card.available}>
    <input className="sr-only" type="radio" name="model" checked={model===card.id} disabled={!card.available} onChange={()=>setModel(card.id)}/>
    <span className="setup-provider-mark" aria-hidden="true"><ProviderMark id={card.id}/></span>
    <span className="setup-provider-content"><strong>{card.name}</strong><StatusPill tone={card.tone}>{t(card.status)}</StatusPill>
      <span className="setup-provider-note muted" title={said(card.note,NOTE_TEXTS,locale)}>{said(card.note,NOTE_TEXTS,locale)}</span>{card.accountNote&&card.accountNote!==card.note&&<span className="setup-provider-note muted">{said(card.accountNote,NOTE_TEXTS,locale)}</span>}</span>
    {model===card.id&&<Check className="setup-provider-check" aria-hidden="true"/>}
  </label>
  return <SetupFrame firstRun={firstRun} close={close} busy={!!busy}>
    <header className="setup-header">
      <div className="setup-brand"><AssistantAvatar icon={identity.assistantIcon} size={30}/><div><h1>{t('Setup Wizard')}</h1><p className="muted">{t('A workspace that feels like yours.')}</p></div></div>
      {!firstRun&&<button className="icon" disabled={!!busy} aria-label={t('Close')} onClick={close}><X/></button>}
      <div className="setup-progress" aria-hidden="true">{steps.map((name,i)=><span key={name} data-done={i<=step}/>)}</div>
      <div className="setup-step-heading"><span className="muted">{t('{step} of {steps}',{step:step+1,steps:steps.length})}</span><h2 ref={heading} tabIndex={-1} aria-live="polite">{t(steps[step])}</h2></div>
    </header>
    <div ref={scroll} className="setup-scroll">
    {step===0 && <div className="space-y-4">
      <p className="muted">{t('Solum looks for official command-line tools on this computer. It asks whether one is signed in only when you press the button. It never reads a CLI token or signs in for you. A sign-in check does not prove that a model will answer.')}</p>
      <div className="setup-detection"><button type="button" className="btn" disabled={detecting} onClick={()=>void look(true)}>{t(detecting?'Looking…':'Detect and check sign-in')}</button>
        {detecting&&<span role="status" className="muted">{t('Looking…')}</span>}</div>
      {detectError&&<p role="alert">{detectError}</p>}
      <fieldset className="setup-models"><legend>{t('Default model')}</legend>
        <p className="muted">{t('Choose a default language model. Solum Local is an offline fallback, not a language model.')}</p>
        <div className="setup-provider-grid">{shown.map(tile)}</div>
        {ollama.length>1&&<Disclosure title={t('Ollama models ({count})',{count:ollama.length})} defaultOpen={model.startsWith('ollama/')}><div className="setup-provider-grid">{ollama.map(tile)}</div></Disclosure>}
      </fieldset>
      {found&&<Disclosure title={t('Cloud agents')}><div className="setup-provider-grid" aria-live="polite">
        {found.agents.map(agent=><article key={agent.id} className="setup-provider setup-cloud"><span className="setup-provider-mark" aria-hidden="true"><Cloud/></span>
          <div className="setup-provider-content"><strong>{agent.name}</strong><StatusPill tone={agent.connected?'success':'neutral'}>{t(agent.connected?'Checks in':agent.status==='seen-before'?'No check-in lately':agent.previouslySeen?'Previously seen (inbox closed)':agent.status==='no-token'?'No good token':agent.configured?'Configured, not seen':agent.available?'Not connected':'Not available yet')}</StatusPill>
          <p className="setup-provider-note muted">{t(agent.id==='grok-bot'?'Setup does not offer a Grok Bot connection, and it does not show the address of this Solum as one to use.':agent.id==='dots'?'Solum has no Dots connection yet, and it does not sign in to ChatGPT.':'An inbox place is not a connection until that agent has an active token and has been seen.')}</p></div></article>)}</div><p className="muted mt-3">{t('You can add supported or custom connections after setup.')}</p></Disclosure>}
    </div>}

    {step===1 && <div className="space-y-3">
      <p className="muted">{t('Meetings, captions and the timeline need these permissions. Solum shows what this window can tell, and opens System Settings when you ask.')}</p>
      {permissions.map(item=><article key={item.id} className="flex items-center gap-3 py-2 border-b">
        <div className="min-w-0 flex-1"><strong>{t(permissionName[item.id])}</strong>
          <p className="muted">{t(permissionState[item.state])}</p></div>
        {item.settingsUrl ? <a className="btn" href={item.settingsUrl}>{t('Open System Settings')}</a>
          : <span className="muted">{t('System Settings links are for the Mac app.')}</span>}
      </article>)}
      <button type="button" className="btn" onClick={()=>void readDevicePermissions().then(next => { if (alive.current) setPermissions(next) })}>{t('Check again')}</button>
    </div>}

    {step===2 && <div className="space-y-4">
      <fieldset className="setup-identity"><legend>{t('Personal assistant')}</legend><AssistantIdentityFields value={identity} onChange={setIdentity} disabled={!!busy}/></fieldset>
      <div>
        <label>{t('Workspace directory')}<input className="field" value={data.workspaceDir} readOnly/></label>
        <Disclosure title={t('Workspace configuration')}><p className="muted">{t('To change it, restart solumd with SOLUM_WORKSPACE_DIR set to your folder.')}</p></Disclosure>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Memory system')}</legend>
        {data.memoryStatuses.map(({kind:id,name})=><label key={id} className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer memory-choice">
          <input type="radio" name="memory" className="accent-accent" checked={kind===id} onChange={()=>setKind(id)}/>
          <span>{name??memoryNames[id]}<span className="block muted">{t(id==='memory-forest'?'Organize notes automatically by memory layer.':id==='llm-wiki'?'Keep a wiki of linked Markdown pages.':'A memory plugin that you added.')}</span></span>
        </label>)}
      </fieldset>
      <p className="muted">{t('Registered memory systems appear here. You can add another system in Settings after setup.')}</p>
      <label>{t('Connect an existing memory folder (optional)')}
        <input className="field" value={folder} onChange={e=>setFolder(e.target.value)} placeholder={t('Absolute folder path')}/>
      </label>
    </div>}

    <div hidden={step!==3} className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Anonymous usage')}</legend>
        <p className="muted">{t('Sharing is off unless you choose it. This answer is stored as a preference. It does not authorize collection, and this version sends nothing.')}</p>
        <p className="muted">{t('Solum will ask again before any collection starts. A later version would still never send notes, chats, memory, files, prompts or CLI accounts.')}</p>
        <label className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer has-checked:border-accent">
          <input type="radio" name="telemetry" className="accent-accent" disabled={!!busy} checked={share===true} onChange={()=>setShare(true)}/>
          <span>{t('Share anonymous usage & crash data')}</span>
        </label>
        <label className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer has-checked:border-accent">
          <input type="radio" name="telemetry" className="accent-accent" disabled={!!busy} checked={share===false} onChange={()=>setShare(false)}/>
          <span>{t('Don’t share')}</span>
        </label>
        {share===undefined && <p className="muted">{t('Choose one before you finish. Neither is selected yet.')}</p>}
      </fieldset>
      <p className="muted">{t('Review what Solum filters before saving content to {memory}.',{memory:data.memoryStatuses.find(status=>status.kind===kind)?.name??memoryNames[kind]})}</p>
      <ExclusionEditor rules={opened.current.rules} busy={!!busy} formId={formId} save={rules=>{ void finish(rules) }} children={null}/>
    </div>
    </div>
    <footer className="setup-footer">
      {error&&<p role="alert" className="setup-save-error">{error}</p>}
      <div className="setup-footer-actions">
        <button type="button" className="btn" disabled={step===0||!!busy} onClick={()=>{clear();setStep(step-1)}}><ArrowLeft/>{t('Back')}</button>
        {step<3?<button type="button" className="btn primary" disabled={!!busy||step===2&&identityName===undefined} onClick={()=>setStep(step+1)}>{t('Next')}<ArrowRight/></button>
          :<button type="submit" form={formId} className="btn primary" disabled={share===undefined||identityName===undefined||!!busy}><Check/>{t(busy?'Saving…':'Finish setup')}</button>}
      </div>
    </footer>
  </SetupFrame>
}
