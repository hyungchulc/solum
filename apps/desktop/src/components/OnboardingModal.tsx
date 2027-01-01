import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ArrowLeft, Check, X } from 'lucide-react'
import { brand, brandOfModel, ProgramMark, type BrandId } from './ProgramBrand'
import { APPLE_MODEL } from '../../../../packages/core/src/models/modelsHere'
import { useApi } from '../workspace'
import { appleConnectionClient } from '../appleConnections'
import { anyComputer, ComputerHere } from '../computer'
import { WelcomeArt } from './WelcomeArt'
import { SetupAgents } from './SetupAgents'
import { initialPermissions, reopenForPermissions, type PermissionId } from '../macPermissions'
import { nativeNotices } from '../nativeNotices'
import { SetupPermissions, type SetupFeatures } from './SetupPermissions'
import { useI18n, type MessageKey } from '../i18n'
import { DEFAULT_SOLUM_SETTINGS, isChoosing } from '../../../../packages/core/src/settings/settings'
import { startAuto } from '../../../../packages/core/src/settings/presets'
import { said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import type { ExclusionRules } from '../../../../packages/core/src/types'
import type { OnboardingConnections } from '../api'
import { ExclusionEditor } from './SecurityView'
import { usesManagedDaemon } from '../daemonConnection'
import { Disclosure, StatusPill, errorMessage, useAction, type ViewProps } from './ui'
import { ConnectAi } from './ConnectAi'
import { SetupKey } from './ModelKeys'
import { providerOfChoice } from './HomeModelControls'
import { useSetupMemory } from './SetupMemory'
import { everyModel, hasModelSelection, isLanguageModel } from '../modelChoice'
import { onDeviceDefault, setupModelAvailable, setupRouteModels } from '../onboardingModels'
import { isImeEvent } from '../commandPalette'
import { AssistantIdentityFields, AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity, normalizeAssistantName } from '../../../../packages/core/src/settings/assistantIdentity'
import { LearnConsentDialog, needsLearnConsent, type LearnAnswer } from './LearnConsent'
import { OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'

const steps = [
  { id: 'models', label: 'Model', title: 'Choose a model' },
  { id: 'agents', label: 'Agents', title: 'Choose your agents' },
  { id: 'permissions', label: 'Permissions', title: 'Choose what Solum can access' },
  { id: 'memory', label: 'Memory', title: 'Workspace & Memory' },
] as const satisfies readonly { id: string; label: MessageKey; title: MessageKey }[]
/** A press that comes right after the last step appears is the second half of the press that brought it there (issue 935), not a wish to finish. */
const FOOTER_SETTLE_MS = 350

const sameRules = (left: ExclusionRules, right: ExclusionRules) => JSON.stringify(left) === JSON.stringify(right)

const modelPreference = (settings: ViewProps['data']['settings']) =>
  JSON.stringify([settings.models.routingMode,settings.models.defaultProvider])

type ModelCard={id:string;name:string;available:boolean;installed:boolean;cli:boolean;note:string;accountNote?:string;learns?:boolean;status:MessageKey;tone:'success'|'warning'|'neutral'}
function modelCards(models:ViewProps['data']['models'],found:OnboardingConnections|undefined,embeddingModel?:string):ModelCard[]{
  const detected=new Map(found?.clis.map(cli=>[cli.id,cli]))
  const rows:ModelCard[]=models.filter(model=>!model.account&&(isLanguageModel(model,embeddingModel)||model.id==='ollama')).map(model=>{
    const cli=detected.get(model.id)
    detected.delete(model.id)
    const status:MessageKey=cli&&!cli.installed?'Not installed':cli&&!cli.runnable?'Installed, not used yet':cli?.signedIn===true?'Signed in':cli?.signedIn===false?'Not signed in':cli&&found?.signInChecked?'Unknown':model.kind==='cli'&&model.available?'Installed':model.id==='grok'&&model.installed?'Installed, not used yet':model.available?'Available':'Unavailable'
    return {id:model.id,name:model.name,available:setupModelAvailable(model,found),installed:cli?.installed??model.installed??(model.kind!=='cli'||model.available),cli:model.kind==='cli',learns:model.learns,note:cli?.compatibilityNote??model.note,...(cli&&found?.signInChecked&&{accountNote:cli.note}),status,tone:status==='Signed in'||status==='Available'?'success':status==='Not signed in'?'warning':'neutral'}
  })
  for(const cli of detected.values()){
    const status:MessageKey=!cli.installed?'Not installed':!cli.runnable?'Installed, not used yet':cli.signedIn===true?'Signed in':cli.signedIn===false?'Not signed in':found?.signInChecked?'Unknown':'Installed'
    rows.push({id:cli.id,name:cli.name,available:false,installed:cli.installed,cli:true,note:cli.compatibility?cli.compatibilityNote??cli.note:cli.note,...(cli.compatibility&&found?.signInChecked&&{accountNote:cli.note}),status,tone:status==='Signed in'?'success':status==='Not signed in'?'warning':'neutral'})
  }
  if(found&&!models.some(model=>model.id==='ollama'||model.id.startsWith('ollama/'))){
    const status:MessageKey=found.ollama.installed?'Installed':'Not installed'
    rows.push({id:'ollama',name:'Ollama',available:false,installed:found.ollama.installed,cli:false,note:found.ollama.note,status,tone:'neutral'})
  }
  return rows
}
/** The programs of the first group, in the order that the catalogue gives them (issue 946). */
const PROGRAM_ORDER:readonly BrandId[]=['claude','codex','antigravity','grok-cli','grok-build','cursor-cli','opencode']
const isProgramRow=(id:string)=>id==='claude'||id==='codex'||id==='agy'||id==='grok'||id==='cursor-agent'||id==='opencode'||id.startsWith('opencode/')
/** The groups of the first page: installed and signed in first, then the other installed ones, the rest under “More”. */
function programRows(cards:ModelCard[],chosen?:string):{brand?:BrandId;card:ModelCard}[]{
  const rows:{brand?:BrandId;card:ModelCard}[]=[]
  for(const id of PROGRAM_ORDER){
    const mine=cards.filter(card=>isProgramRow(card.id)&&brandOfModel(card.id,card.name)===id)
    if(id==='cursor-cli'&&!mine.length)continue
    // OpenCode is one program, whatever models it offers: the chosen one stands for it.
    const card=id==='opencode'?(mine.find(one=>one.id===chosen)??mine.find(one=>one.available&&!one.learns)??mine.find(one=>one.available)??mine[0]):mine[0]
    if(card){rows.push({brand:id,card});continue}
    if(id==='grok-build')rows.push({brand:id,card:{id:'cursor-agent',name:brand(id).name,available:false,installed:false,cli:true,note:'',status:'Not installed',tone:'neutral'}})
  }
  // A program of a newer Solum that the catalogue does not know yet keeps its row and its words, under the programs.
  for(const card of cards)if(card.cli&&!brandOfModel(card.id,card.name)&&!isChoosing(card.id)&&card.id!==APPLE_MODEL&&card.id!=='solum-local'&&!card.id.startsWith('ollama'))rows.push({card})
  const tier=(row:{brand?:BrandId;card:ModelCard})=>!row.card.installed?2:row.card.status==='Signed in'||row.card.status==='Available'?0:1
  return rows.map((row,index)=>({row,index})).sort((a,b)=>tier(a.row)-tier(b.row)||a.index-b.index).map(({row})=>row)
}
function SetupFrame({firstRun,close,busy,children}:{firstRun:boolean;close:()=>void;busy:boolean;children:ReactNode}){
  const {t}=useI18n()
  const dialog=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{const element=dialog.current;if(!element)return;element.showModal();return()=>element.close()},[firstRun])
  return firstRun?<main className="setup-shell" data-tauri-drag-region><section className="setup-frame setup-first-run" role="dialog" aria-label={t('Setup Wizard')}>{children}</section></main>
    :<dialog ref={dialog} className="setup-dialog" aria-label={t('Setup Wizard')} onCancel={event=>{event.preventDefault();if(!busy)close()}}><div className="setup-frame">{children}</div></dialog>
}

export function OnboardingModal({data,refresh,defaultModel,close,firstRun=false,suggest=firstRun,startAt='models',complete}:ViewProps & {
  defaultModel:string; close:()=>void; firstRun?:boolean
  /** Suggest a model that runs on this computer if no answer has been configured. */
  suggest?:boolean; /** `histories` when the person wants to go on with their earlier conversations. */
  /** Which page Setup opens on. `memory` is the one-time way back to the memory choice from the Dashboard (issue 935). */
  startAt?:'models'|'memory'
  complete?:(verified:ViewProps['data'],histories?:boolean)=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [features,setFeatures] = useState<SetupFeatures>({})
  const [permissions, setPermissions] = useState<ReadonlySet<PermissionId>>(() => new Set(initialPermissions))
  const [agentBusy, setAgentBusy] = useState(false)
  const [step, setStep] = useState(() => startAt === 'memory' ? steps.length - 1 : firstRun ? -1 : 0)
  const page = step < 0 ? 'welcome' : steps[step].id
  const lastPointer = useRef(-Infinity)
  /** False for a moment after the last page appears, so that a double press on Next cannot finish Setup (issue 935). */
  const [settled,setSettled] = useState(startAt!=='memory')
  useEffect(()=>{
    if(settled)return
    const timer=setTimeout(()=>setSettled(true),FOOTER_SETTLE_MS)
    return ()=>clearTimeout(timer)
  },[step,settled])
  const [initialIdentity] = useState(()=>assistantIdentity(data.settings.general))
  const [identity,setIdentity] = useState(initialIdentity)
  const identityName = normalizeAssistantName(identity.assistantName)
  const startMode = isChoosing(defaultModel) ? defaultModel : 'manual'
  const startChosen = isChoosing(defaultModel) ? data.settings.models.defaultProvider : defaultModel
  const suggestLocal = suggest && startMode === 'manual' && !hasModelSelection(startChosen)
  const firstRouting = firstRun && suggestLocal
    && JSON.stringify(data.settings.models.providerPriority)===JSON.stringify(DEFAULT_SOLUM_SETTINGS.models.providerPriority)
    && !Object.values(data.settings.models.taskOverrides??{}).some(Boolean)
    && !Object.values(data.settings.models.roles??{}).some(({order})=>order.length)
  const [selected,setSelected] = useState<string>()
  const embeddingModel = data.settings.memory?.embeddingModel
  const model = selected ?? (suggestLocal ? onDeviceDefault(data.models,embeddingModel) : undefined) ?? startChosen
  /** Which one answers (issue 946): neither on is always the one that is chosen above. */
  const [auto,setAuto] = useState(startMode==='auto'||startMode==='auto_quota')
  const [quota,setQuota] = useState(startMode==='quota'||startMode==='auto_quota')
  /** A pick of a model whose terms say that what is sent to it may learn, waiting for its answer. */
  const [asking,setAsking] = useState<ViewProps['data']['models'][number]>()
  const [askError,setAskError] = useState('')
  const [histories,setHistories] = useState(false)
  const [found,setFound] = useState<OnboardingConnections>()
  const [detecting,setDetecting] = useState(false)
  const [detectError,setDetectError] = useState('')
  const {run,busy,error,clear} = useAction(refresh)
  const memory = useSetupMemory(data, !!busy)
  const submit = useRef(false)
  const formId=useId(), scroll=useRef<HTMLDivElement>(null), heading=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;heading.current?.focus({preventScroll:true})},[step])
  const opened = useRef({ workspace: data.workspaceKey, chosen: startChosen, route: startMode, priority: data.settings.models.providerPriority, savedModel: modelPreference(data.settings), rules: data.exclusionRules })
  const alive = useRef(true)
  const completionSaved=useRef(false)
  const pending = useRef<AbortController | undefined>(undefined)
  const [installing,setInstalling] = useState(false)
  /** A key that is typed and not saved would be lost with the next step. */
  const [keyWaits,setKeyWaits] = useState<'typed'|'busy'>(), [keyOpened,setKeyOpened] = useState(false)
  const checked = useRef<Promise<void>>(Promise.resolve())
  const known = useRef<OnboardingConnections | undefined>(undefined)
  const routingNow = ():'manual'|'auto'|'quota'|'auto_quota' => auto&&quota?'auto_quota':auto?'auto':quota?'quota':'manual'

  const look = async (signIn: boolean) => {
    pending.current?.abort()
    const abort = new AbortController()
    pending.current = abort
    setDetecting(true); setDetectError('')
    try {
      const next = (signIn ? await api.onboardingSignIn(abort.signal) : await api.onboarding(abort.signal)).connections
      if (!alive.current || abort.signal.aborted || data.workspaceKey !== opened.current.workspace) return
      known.current=next;setFound(next)
      if (signIn) await refresh()
    } catch (failure) {
      if (alive.current && !abort.signal.aborted) setDetectError(errorMessage(failure))
    } finally { if (alive.current && pending.current === abort) setDetecting(false) }
  }

  useEffect(() => {
    alive.current = true
    let gone = false
    // What is installed shows at once. Whether somebody is signed in takes each command a moment.
    checked.current = look(false).then(() => gone ? undefined : look(true))
    return () => { gone = true; alive.current = false; pending.current?.abort() }
  }, [])

  const finish = async (rules: ExclusionRules) => {
    const enable = features
    if (identityName === undefined || page !== 'memory' || !submit.current || !canFinish) return false
    submit.current = false
    let verified:ViewProps['data']|undefined
    const verify=async()=>{
      verified=await api.bootstrap()
      if(!alive.current||verified.workspaceKey!==opened.current.workspace||!verified.settings.general.onboardingCompleted)throw new Error(t('Setup completion could not be verified. Try again.'))
    }
    const finishFeatures=async()=>{
      if(enable.notifications&&!nativeNotices.enabled()&&await nativeNotices.setEnabled(true)!=='enabled')
        throw new Error(t('System notifications could not be enabled or saved. They are off for this session.'))
      if(enable.screen)await api.changeCapture({on:true})
      if(enable.restart)await reopenForPermissions(data.workspaceKey)
    }
    const ok = await run('finish', async () => {
      if(firstRun&&completionSaved.current){await verify();await finishFeatures();return}
      // Finish uses one fresh inventory, also when it was pressed before the sign-in check finished.
      await checked.current
      const fresh = await api.bootstrap()
      if (!alive.current || fresh.workspaceKey !== opened.current.workspace) throw new Error('This workspace changed. Setup was not saved.')
      const chosen = selected ?? (suggestLocal ? onDeviceDefault(fresh.models,fresh.settings.memory?.embeddingModel) : undefined) ?? startChosen
      const chosenRoute = routingNow()
      const afterCheck = setupRouteModels(fresh.models,fresh.settings,known.current,firstRouting).map(item=>item.id)
      const beginRouting = firstRouting && chosenRoute !== 'manual'
      const identityEdited = identityName!==initialIdentity.assistantName || identity.assistantIcon!==initialIdentity.assistantIcon
      if (identityEdited && JSON.stringify(assistantIdentity(fresh.settings.general))!==JSON.stringify(initialIdentity)) throw new Error(t('Assistant identity changed while Setup was open. Setup was not saved.'))
      const rulesEdited = !sameRules(rules, opened.current.rules)
      const modelEdited = chosen !== opened.current.chosen
      const routeEdited = chosenRoute !== opened.current.route
      if (rulesEdited && !sameRules(fresh.exclusionRules, opened.current.rules)) throw new Error('Exclusions changed while Setup was open. Setup was not saved.')
      if ((modelEdited || routeEdited) && modelPreference(fresh.settings) !== opened.current.savedModel) throw new Error('The default model changed while Setup was open. Setup was not saved.')
      if (modelEdited && !everyModel(fresh).some(item=>item.id===chosen&&isLanguageModel(item,fresh.settings.memory?.embeddingModel)&&setupModelAvailable(item,known.current))) throw new Error(t('The selected model is no longer available. Choose another.'))
      if (beginRouting && JSON.stringify(fresh.settings.models.providerPriority)!==JSON.stringify(opened.current.priority)) throw new Error('The default model changed while Setup was open. Setup was not saved.')
      if (beginRouting && (afterCheck.length < 2 || afterCheck.some(id=>!routeModels.some(item=>item.id===id)))) throw new Error(t('The selected model is no longer available. Choose another.'))
      await memory.save(fresh)
      if (rulesEdited) await api.saveRules(rules)
      const answered = !modelEdited && !routeEdited ? undefined : {
        routingMode: chosenRoute,
        ...(routeEdited && (chosenRoute === 'auto' || chosenRoute === 'auto_quota') && startAuto(fresh.settings.models)),
        ...((modelEdited || chosenRoute === 'manual') && { defaultProvider: chosen }),
        ...(beginRouting && { providerPriority: afterCheck }),
      }
      const saved=await api.updateSettings({
        general: { onboardingCompleted: true, memoryChoiceOffered: true, ...(enable.accessibility?{quickWrite:true}:{}), ...(identityEdited ? {assistantName:identityName,assistantIcon:identity.assistantIcon} : {}) },
        ...(answered ? { models: answered } : {}),
      })
      if(firstRun){
        if(!saved.settings.general.onboardingCompleted)throw new Error(t('Setup completion could not be verified. Try again.'))
        completionSaved.current=true
        await verify()
      }
      await finishFeatures()
    })
    if(ok&&alive.current){if(firstRun&&verified)complete?.(verified,histories);else if(!firstRun)close()}
    return ok
  }

  const cards = modelCards(data.models, found, embeddingModel)
  const localIds = new Set(data.models.filter(item=>item.kind==='local').map(item=>item.id))
  const ollama=cards.filter(card=>card.id.startsWith('ollama/')&&localIds.has(card.id))
  const remoteOllama=cards.filter(card=>card.id.startsWith('ollama/')&&!localIds.has(card.id))
  const chosenCard=providerOfChoice(everyModel(data),model)
  /** The three groups of the first page (issue 946): programs, this computer, and which one answers. */
  const programs=programRows(cards,chosenCard)
  const herePrograms=programs.filter(({card})=>card.installed), morePrograms=programs.filter(({card})=>!card.installed)
  const apple=cards.find(card=>card.id===APPLE_MODEL)
  const ollamaProgram=cards.find(card=>card.id==='ollama')
  const apiCards=cards.filter(card=>{const id=brandOfModel(card.id,card.name);return !!id&&brand(id).group==='api'})
  const routeModels = setupRouteModels(data.models,data.settings,found,firstRouting)
  const routeNames = [...new Set(routeModels.map(item=>item.name))].join(', ')
  const canRoute = routeModels.length >= 2
  const showWhich = canRoute || auto || quota
  const manualChoice = (id:string) => {
    setSelected(id)
    setAuto(false)
    setQuota(false)
  }
  /** A change of selection only takes effect after any required consent. */
  const pickModel=(id:string)=>{
    if(!needsLearnConsent(data.models,data.settings?.models?.learnsConsent,id)){manualChoice(id);return}
    setAskError('');setAsking(data.models.find(item=>item.id===id)!)
  }
  const answerModel=async(how:LearnAnswer)=>{
    const picking=asking!
    if(how==='cancel'){setAsking(undefined);return}
    try{
      if(how==='once')await api.allowLearnOnce(picking.id)
      else{await api.updateSettings({models:{learnsConsent:{[picking.id]:OPENCODE_TERMS_VERSION}}});await refresh()}
      setAsking(undefined);manualChoice(picking.id)
    }catch(failure){setAskError(errorMessage(failure))}
  }
  // The default can be an exact version. Its program is the one that is chosen then, and it stays that version.
  const tile=(card:ModelCard,title=card.name,brandId=brandOfModel(card.id,card.name))=>{
    const withLogo=brandId&&brand(brandId).logo
    return <label key={(brandId??card.id)+':'+card.id} className="setup-provider" data-selected={chosenCard===card.id} data-disabled={!card.available} data-program={brandId}>
      <input className="sr-only" type="radio" name="model" checked={chosenCard===card.id} disabled={!card.available} onClick={()=>{if(chosenCard===card.id)manualChoice(model)}} onChange={()=>pickModel(card.id)}/>
      {withLogo&&<span className="setup-provider-mark" aria-hidden="true"><ProgramMark id={brandId!} size={24}/></span>}
      <span className="setup-provider-content"><strong>{title}</strong><StatusPill tone={card.tone}>{t(card.status)}</StatusPill>
      </span>
      {chosenCard===card.id&&<Check className="setup-provider-check" aria-hidden="true"/>}
    </label>
  }
  const locked = !!busy || memory.busy || agentBusy || keyWaits === 'busy'
  const canAdvance = !locked && !keyWaits && (page !== 'agents' || identityName !== undefined)
  const canFinish = canAdvance && identityName !== undefined && !installing && settled && memory.valid
  const next = () => {
    if (!canAdvance || page === 'memory') return
    clear()
    setSettled(step + 1 !== steps.length - 1)
    setStep(step + 1)
  }
  const advance = (detail: number, skip = false) => {
    // A second pointer press can hit a different button after React swaps pages (issue 935).
    if (detail > 1 || (detail && performance.now() - lastPointer.current < FOOTER_SETTLE_MS)) return
    if (detail) lastPointer.current = performance.now()
    if (skip) setFeatures({})
    next()
  }
  const title = page === 'welcome' ? 'Welcome to Solum'
    : page === 'permissions' && appleConnectionClient.here() ? 'What Solum may use on this Mac'
    : steps[step].title
  return <ComputerHere value={data.computer ?? anyComputer}>
    <SetupFrame firstRun={firstRun} close={close} busy={locked}>
    {asking&&<LearnConsentDialog model={asking} error={askError||undefined} onChoose={how=>void answerModel(how)}/>}
    {page !== 'welcome' && <header className="setup-header" data-tauri-drag-region="deep">
      <div className="setup-brand">
        <AssistantAvatar icon={identity.assistantIcon} size={24}/>
        <h1>{t('Setup Wizard')}</h1>
        <span className="muted">{t('{step} of {steps}', {step: step + 1, steps: steps.length})}</span>
        {!firstRun && <button type="button" className="icon" disabled={locked} aria-label={t('Close')} onClick={close}><X/></button>}
      </div>
      <ol className="setup-progress" aria-label={t('Setup Wizard')}>
        {steps.map(({id, label}, index) => <li key={id} aria-current={index === step ? 'step' : undefined} data-done={index < step}>
          <span>{index + 1}</span>{t(label)}
        </li>)}
      </ol>
      <h2 ref={heading} tabIndex={-1} aria-live="polite">{t(title)}</h2>
    </header>}
    <div ref={scroll} className="setup-scroll" data-step={page}>
    {page === 'welcome' && <div className="setup-welcome">
      <WelcomeArt/>
      <h1 ref={heading} tabIndex={-1} data-tauri-drag-region="deep">{t('Welcome to Solum')}</h1>
      <p className="muted">{t('Bring your AI and your notes together in a private workspace on this computer.')}</p>
    </div>}
    {/* Beside the steps, so that an installation goes on while another one is looked at. */}
    {found && (page !== 'welcome' || installing) && <ConnectAi clis={found.clis} checked={found.signInChecked&&!detecting} shown={page === 'models'} onBusy={setInstalling} ready={(id,unasked)=>{
      // The user explicitly installed or signed in to this program.
      if(!unasked&&id!=='opencode')manualChoice(id)
      checked.current=look(true)
    }}/>}
    {page === 'models' && <div className="setup-model-page" onKeyDown={event=>{
      // Enter in a field of this page goes on to the next one, as it would in a form, and saves nothing (issue 935).
      if(event.key!=='Enter'||event.defaultPrevented||isImeEvent(event)||event.repeat||!settled||busy||keyWaits)return
      if(!(event.target as HTMLElement).matches('input[type=radio],input[type=checkbox]'))return
      event.preventDefault(); next()
    }}>
      <div className="setup-detection">
        <p className="muted">{t('You can connect a model later in Settings.')}</p>
        <button type="button" className="btn" disabled={detecting} onClick={() => { checked.current = look(true) }}>{t(detecting?'Looking…':'Check again')}</button>
        {detecting&&<span role="status" className="muted">{t('Looking…')}</span>}</div>
      {detectError&&<p role="alert">{detectError}</p>}
      {found?.signInChecked&&!detecting&&!cards.some(card=>card.available)&&<p role="status">{t('No AI on this computer is signed in yet. Connect one here, or sign in to one and press “Check again”.')}</p>}
      <fieldset className="setup-models"><legend className="sr-only">{t('Default model')}</legend>
        <section className="setup-group" aria-label={t('Your AI programs')}>
          <h3 className="setup-group-heading">{t('Your AI programs')}</h3>
          {!!herePrograms.length&&<div className="setup-provider-grid">{herePrograms.map(({brand:brandId,card})=>tile(card,brandId?brand(brandId).name:card.name,brandId))}</div>}
          {!!morePrograms.length&&<Disclosure title={t('More')}><div className="setup-provider-grid">{morePrograms.map(({brand:brandId,card})=>tile(card,brandId?brand(brandId).name:card.name,brandId))}</div></Disclosure>}
        </section>
        <section className="setup-group" aria-label={t('On this computer')}>
          <h3 className="setup-group-heading">{t('On this computer')}</h3>
          {ollama.length>1&&<Disclosure title={t('Ollama models ({count})',{count:ollama.length})} defaultOpen={model.startsWith('ollama/')}><div className="setup-provider-grid">{ollama.map(card=>tile(card))}</div></Disclosure>}
          <div className="setup-provider-grid">{[...(apple?[apple]:[]),...(ollama.length===1?ollama:[])].map(card=>tile(card))}
            {ollamaProgram&&<article className="setup-provider" data-disabled="true">
              <span className="setup-provider-mark" aria-hidden="true"><ProgramMark id="ollama" size={24}/></span>
              <div className="setup-provider-content"><strong>{ollamaProgram.name}</strong><StatusPill>{t(!ollamaProgram.installed?'Not installed':ollamaProgram.status)}</StatusPill>
              </div>
            </article>}</div>
          {!apple&&!ollama.length&&!ollamaProgram&&<p className="muted">{t('No models detected')}</p>}
        </section>
        {!!remoteOllama.length&&<Disclosure title={t('Ollama models ({count})',{count:remoteOllama.length})}><div className="setup-provider-grid">{remoteOllama.map(card=>tile(card))}</div></Disclosure>}
        {showWhich && <Disclosure title={t('Which one answers?')} defaultOpen={auto || quota}>
          <section className="setup-group setup-routing" aria-label={t('Which one answers?')}>
          <label className="setup-routing-option" data-disabled={!canRoute&&!auto}>
            <input type="checkbox" aria-label={t('Auto')} checked={auto} disabled={!canRoute&&!auto} onChange={event=>setAuto(event.target.checked)}/>
            <span><strong>{t('Auto')}</strong>{routeNames&&<span className="muted">{t('Picks for each message and says why. It may ask {models}.',{models:routeNames})}</span>}</span>
          </label>
          <label className="setup-routing-option" data-disabled={!canRoute&&!quota}>
            <input type="checkbox" aria-label={t('Quota')} checked={quota} disabled={!canRoute&&!quota} onChange={event=>setQuota(event.target.checked)}/>
            <span><strong>{t('Quota')}</strong>{routeNames&&<span className="muted">{t('Picks by what is left of your subscriptions and when that expires, and says why. It may ask {models}.',{models:routeNames})}</span>}</span>
          </label>
          {!auto&&!quota&&<p className="setup-group-hint muted">{t('With Auto and Quota off, the one you choose above answers every message.')}</p>}
          {auto&&quota&&<StatusPill tone="info">{t('Auto + Quota')}</StatusPill>}
          </section>
        </Disclosure>}
      </fieldset>
      <Disclosure title={t('Use an API key of your own')} onOpen={open=>{ if(open)setKeyOpened(true) }}>{keyOpened&&<SetupKey model={model} changed={refresh} pending={setKeyWaits} pick={manualChoice}
        gone={()=>setSelected(undefined)}/>}
        {!!apiCards.length&&<div className="setup-provider-grid">{apiCards.map(card=>tile(card))}</div>}</Disclosure>
      {keyWaits==='typed'&&<p role="status">{t('Save your API key or cancel it before you go on.')}</p>}
      <Disclosure title={t('Program details')}>
        <p className="muted">{t('Installed does not mean signed in. Each CLI manages its own authentication.')}</p>
        <dl className="setup-program-notes">
          {ollamaProgram && <div><dt>{ollamaProgram.name}</dt><dd className="setup-provider-note muted">{ollamaProgram.installed?said(ollamaProgram.note,NOTE_TEXTS,locale):t('Ollama was not found on this computer. Install it from ollama.com and open it, then refresh. Solum does not install it.')}</dd></div>}
          {cards.filter(card => card.id !== 'ollama' && (card.note || card.accountNote)).map(card =>
            <div key={card.id}>
              <dt>{card.name}</dt>
              <dd className="setup-provider-note muted">{said(card.note, NOTE_TEXTS, locale)}</dd>
              {card.accountNote && card.accountNote !== card.note && <dd className="setup-provider-note muted">{said(card.accountNote, NOTE_TEXTS, locale)}</dd>}
            </div>)}
        </dl>
      </Disclosure>
    </div>}
    <div hidden={page !== 'agents'} className="setup-agent-page">
      <section className="setup-identity" aria-label={t('Personal assistant')}>
        <h3>{t('Personal assistant')}</h3>
        <AssistantIdentityFields value={identity} onChange={setIdentity} disabled={locked}/>
      </section>
      <SetupAgents active={page === 'agents'} data={data} refresh={refresh} found={found} onBusy={setAgentBusy}/>
    </div>
    {page === 'permissions' && <SetupPermissions data={data} busy={locked} features={features}
      selection={{chosen: permissions, change: setPermissions}} change={setFeatures}/>}
    <div hidden={page !== 'memory'} className="setup-memory space-y-3">
      {memory.picker}
      <Disclosure title={t('Workspace configuration')}>
        <label>{t('Workspace directory')}<input className="field" value={data.workspaceDir} readOnly/></label>
        {usesManagedDaemon()?<p className="muted">{t('The app always keeps its workspace in this folder. For a copy on another disk, choose a folder for backups in Settings, Advanced.')}</p>
          :<p className="muted">{t('To change it, restart solumd with SOLUM_WORKSPACE_DIR set to your folder.')}</p>}
      </Disclosure>
      {firstRun&&<label className="flex items-start gap-2"><input type="checkbox" className="mt-1 accent-accent" checked={histories} disabled={!!busy} onChange={e=>setHistories(e.target.checked)}/>
        <span>{t('Then show me how earlier conversations can come into the memory')}<span className="block muted">{t('Those with Claude Code and Codex on this computer. Nothing is read before you choose it there, and you find it later in Settings, Memory.')}</span></span></label>}
      <Disclosure title={t('What Solum filters')}>
        <p className="muted">{t('Review what Solum filters before saving content to {memory}.',{memory:memory.name})}</p>
        <ExclusionEditor rules={opened.current.rules} busy={!!busy} formId={formId} save={rules=>{ void finish(rules) }} children={null}/>
      </Disclosure>
    </div>
    </div>
    <footer className="setup-footer" data-welcome={page === 'welcome'} onKeyDown={event => {
      if ((event.key === 'Enter' || event.key === ' ') && (event.repeat || isImeEvent(event))) event.preventDefault()
    }}>
      {error && <p role="alert" className="setup-save-error">{error}</p>}
      <div className="setup-footer-actions">
        {page !== 'welcome' && <button type="button" className="btn" disabled={(!firstRun && step === 0) || locked || !!keyWaits}
          onClick={() => { clear(); setSettled(true); lastPointer.current = -Infinity; setStep(step - 1) }}>
          <ArrowLeft/>{t('Back')}
        </button>}
        {page === 'permissions' && <button key="later" type="button" className="btn setup-skip" disabled={locked}
          onClick={event => advance(event.detail, true)}>{t('Later')}</button>}
        {page !== 'memory'
          ? <button key={page} type="button" className="btn primary" disabled={!canAdvance} onClick={event => advance(event.detail)}>
              {t(page === 'welcome' ? 'Get started' : 'Next')}<ArrowRight/>
            </button>
          : <button key="finish" type="button" form={formId} className="btn primary" disabled={!canFinish} onClick={event => {
              if (event.detail > 1 || !canFinish) return
              // A native implicit form submission must never finish Setup.
              submit.current = true
              try { event.currentTarget.form?.requestSubmit() } finally { submit.current = false }
            }}>
              <Check/>{t(busy ? 'Saving…' : features.restart ? 'Finish setup and open again' : 'Finish setup')}
            </button>}
      </div>
    </footer>
  </SetupFrame>
  </ComputerHere>
}
