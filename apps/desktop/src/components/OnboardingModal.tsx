import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ArrowLeft, Check, Cloud, X } from 'lucide-react'
import { brand, brandOfModel, ProgramMark, type BrandId } from './ProgramBrand'
import { APPLE_MODEL } from '../../../../packages/core/src/models/modelsHere'
import { useApi } from '../workspace'
import { appleConnectionClient } from '../appleConnections'
import { reopenForPermissions } from '../macPermissions'
import { nativeNotices } from '../nativeNotices'
import { SetupPermissions, type SetupFeatures } from './SetupPermissions'
import { useI18n, type MessageKey } from '../i18n'
import { isChoosing } from '../../../../packages/core/src/settings/settings'
import { startAuto } from '../../../../packages/core/src/settings/presets'
import { said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import type { ExclusionRules } from '../../../../packages/core/src/types'
import type { MemoryFolderLook, OnboardingConnections } from '../api'
import { ExclusionEditor } from './SecurityView'
import { usesManagedDaemon } from '../daemonConnection'
import { Disclosure, memoryNames, StatusPill, errorMessage, useAction, type ViewProps } from './ui'
import { ConnectAi } from './ConnectAi'
import { SetupKey } from './ModelKeys'
import { providerOfChoice } from './HomeModelControls'
import { MemoryAbout } from './MemoryAbout'
import { AddPlugin } from './MemoryManagement'
import { everyModel } from '../modelChoice'
import { AssistantIdentityFields, AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity, normalizeAssistantName } from '../../../../packages/core/src/settings/assistantIdentity'
import { LearnConsentDialog, needsLearnConsent, type LearnAnswer } from './LearnConsent'
import { OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'
import { isImeEvent } from '../commandPalette'

const basicSteps = ['Models and agents','Workspace & Memory'] as const satisfies readonly MessageKey[]
/** A press that comes right after the last step appears is the second half of the press that brought it there (issue 935), not a wish to finish. */
const FOOTER_SETTLE_MS = 350

const FOLDERS = {
  'agent-forest': 'This is an Agent Memory Forest with {count} pages. Solum only reads it.', 'memory-forest': 'This is a Memory Forest of Solum with {count} pages.', 'llm-wiki': 'This is an LLM Wiki with {count} pages.',
  empty: 'This folder is empty. Solum begins the memory that you picked above in it.', other: 'This folder holds other things and {count} Markdown files, so it cannot be connected as it is. “A folder of Markdown notes” further down can use it where it is.',
} as const satisfies Record<MemoryFolderLook['is'],MessageKey>

const sameRules = (left: ExclusionRules, right: ExclusionRules) => JSON.stringify(left) === JSON.stringify(right)

const memoryIdentity = (data: ViewProps['data'], kind: ViewProps['data']['activeMemorySystem']) => {
  const status = data.memoryStatuses.find(item=>item.kind===kind)
  return status ? [status.kind,status.instance,status.rootDir,status.unavailableDir,status.pluginDir] : undefined
}

const chosenModel = (settings: ViewProps['data']['settings']) =>
  isChoosing(settings.models.routingMode) ? settings.models.routingMode : settings.models.defaultProvider

/** A model in Ollama that only compares texts cannot answer. */
const answers=(id:string)=>id.startsWith('ollama/')&&!/embed|bge-|minilm/i.test(id)
type Start={route:'manual'|'auto'|'quota';model:string}
/** The one AI that is signed in, or Auto when there are more. Without one, a model of the user's own key, which is here only when they chose it before, and then one that runs on this computer. Undefined when there is none at all. */
function startFor(found:OnboardingConnections,models:ViewProps['data']['models']):Start|undefined{
  const ready=found.clis.filter(cli=>cli.installed&&cli.runnable&&cli.signedIn===true)
  const own=ready.length?undefined:models.find(model=>model.kind==='api'&&model.available)
  if(own)return {route:'manual',model:own.id}
  const ids=ready.length?ready.map(({id})=>id):models.filter(model=>model.available&&answers(model.id)).map(({id})=>id)
  if(ids.length>1&&models.some(model=>model.id==='auto'&&model.available)&&ids[0])return {route:'auto',model:ids[0]}
  return ids[0]?{route:'manual',model:ids[0]}:undefined
}

type ModelCard={id:string;name:string;available:boolean;installed:boolean;cli:boolean;note:string;accountNote?:string;status:MessageKey;tone:'success'|'warning'|'neutral'}
function modelCards(models:ViewProps['data']['models'],found?:OnboardingConnections):ModelCard[]{
  const detected=new Map(found?.clis.map(cli=>[cli.id,cli]))
  const rows:ModelCard[]=models.map(model=>{
    const cli=detected.get(model.id)
    detected.delete(model.id)
    const status:MessageKey=cli&&!cli.installed?'Not installed':cli&&!cli.runnable?'Installed, not used yet':cli?.signedIn===true?'Signed in':cli?.signedIn===false?'Not signed in':cli&&found?.signInChecked?'Unknown':model.kind==='cli'&&model.available?'Installed':model.id==='grok'&&model.installed?'Installed, not used yet':model.available?'Available':'Unavailable'
    return {id:model.id,name:model.name,available:model.available&&cli?.signedIn!==false&&(!cli||cli.runnable),installed:cli?.installed??model.installed??(model.kind!=='cli'||model.available),cli:model.kind==='cli',note:cli?.compatibility?cli.compatibilityNote??model.note:cli?.note??model.note,...(cli?.compatibility&&found?.signInChecked&&{accountNote:cli.note}),status,tone:status==='Signed in'||status==='Available'?'success':status==='Not signed in'?'warning':'neutral'}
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
    const card=id==='opencode'?(mine.find(one=>one.id===chosen)??mine.find(one=>one.available)??mine[0]):mine[0]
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
  /** Start with the AI that is signed in. Not for somebody who has chosen before, such as when Setup is opened again. */
  suggest?:boolean; /** `histories` when the person wants to go on with their earlier conversations. */
  /** Which page Setup opens on. `memory` is the one-time way back to the memory choice from the Dashboard (issue 935). */
  startAt?:'models'|'memory'
  complete?:(verified:ViewProps['data'],histories?:boolean)=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [steps] = useState<readonly MessageKey[]>(()=>appleConnectionClient.here() ? [...basicSteps,'What Solum may use on this Mac'] : basicSteps)
  const [features,setFeatures] = useState<SetupFeatures>({})
  const permissionExit = useRef<'later'|'restart'|undefined>(undefined)
  const [step,setStep] = useState(startAt==='memory'?1:0)
  /** False for a moment after changing pages, so that a double press on Next cannot finish Setup (issue 935). */
  const [settled,setSettled] = useState(startAt!=='memory')
  useEffect(()=>{
    if(settled)return
    const timer=setTimeout(()=>setSettled(true),FOOTER_SETTLE_MS)
    return ()=>clearTimeout(timer)
  },[step,settled])
  const [initialIdentity] = useState(()=>assistantIdentity(data.settings.general))
  const [identity,setIdentity] = useState(initialIdentity)
  const identityName = normalizeAssistantName(identity.assistantName)
  const [kind,setKind] = useState(data.activeMemorySystem)
  const startMode = isChoosing(defaultModel) ? defaultModel : 'manual'
  const startChosen = isChoosing(defaultModel) ? data.settings.models.defaultProvider : defaultModel
  const [model,setModel] = useState(startChosen)
  /** Which one answers (issue 946): neither on is always the one that is chosen above. */
  const [auto,setAuto] = useState(startMode==='auto'||startMode==='auto_quota')
  const [quota,setQuota] = useState(startMode==='quota'||startMode==='auto_quota')
  /** The person has touched Auto or Quota, so what the check finds does not move them. */
  const routingTouched = useRef(false)
  /** A pick of a model whose terms say that what is sent to it may learn, waiting for its answer. */
  const [asking,setAsking] = useState<ViewProps['data']['models'][number]>()
  const [askError,setAskError] = useState('')
  const [folder,setFolder] = useState('')
  const [histories,setHistories] = useState(false)
  const [looked,setLooked] = useState<MemoryFolderLook>(), folderNow = useRef('')
  const [found,setFound] = useState<OnboardingConnections>()
  const [detecting,setDetecting] = useState(false)
  const [detectError,setDetectError] = useState('')
  const {run,busy,error,clear} = useAction(refresh), folderLook = useAction()
  const formId=useId(), scroll=useRef<HTMLDivElement>(null), heading=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;heading.current?.focus({preventScroll:true})},[step])
  const opened = useRef({ memoryIdentities: new Map(data.memoryStatuses.map(item=>[item.kind,memoryIdentity(data,item.kind)])), workspace: data.workspaceKey, chosen: startChosen, route: startMode, model: defaultModel, savedModel: chosenModel(data.settings), memory: data.activeMemorySystem, rules: data.exclusionRules })
  const alive = useRef(true)
  const completionSaved=useRef(false)
  const pending = useRef<AbortController | undefined>(undefined)
  /** The person has picked one. Whatever the check finds after that changes nothing. */
  const picked = useRef(false)
  const [installing,setInstalling] = useState(false)
  /** A key that is typed and not saved would be lost with the next step. */
  const [keyWaits,setKeyWaits] = useState<'typed'|'busy'>(), [keyOpened,setKeyOpened] = useState(false)
  /** The check that goes on or was the last, with the AI to start with. Undefined when there is none, or when a saved choice stays. */
  const suggested = useRef<Promise<Start | undefined>>(Promise.resolve(undefined))
  /** What is known now, also for a step that began before it was. */
  const known = useRef<{found?:OnboardingConnections;models:ViewProps['data']['models']}>({models:data.models})
  known.current.models=data.models
  /** What the check found as the AI to start with: a real program, and Auto when more than one is signed in. */
  const applyStart = (start:Start) => {
    setModel(start.model)
    if(!routingTouched.current){setAuto(start.route==='auto');setQuota(start.route==='quota')}
  }
  const routingNow = ():'manual'|'auto'|'quota'|'auto_quota' => auto&&quota?'auto_quota':auto?'auto':quota?'quota':'manual'
  const toggleAuto=(on:boolean)=>{routingTouched.current=true;setAuto(on)}
  const toggleQuota=(on:boolean)=>{routingTouched.current=true;setQuota(on)}

  const look = async (signIn: boolean): Promise<Start | undefined> => {
    pending.current?.abort()
    const abort = new AbortController()
    pending.current = abort
    setDetecting(true); setDetectError('')
    try {
      const next = (signIn ? await api.onboardingSignIn(abort.signal) : await api.onboarding(abort.signal)).connections
      if (!alive.current || abort.signal.aborted || data.workspaceKey !== opened.current.workspace) return
      known.current.found=next;setFound(next)
      if (!signIn) return
      await refresh()
      if (!alive.current || abort.signal.aborted) return
      const start = startFor(next,known.current.models)
      if (start && suggest && !picked.current) applyStart(start)
      return suggest ? start : undefined
    } catch (failure) {
      if (alive.current && !abort.signal.aborted) setDetectError(errorMessage(failure))
    } finally { if (alive.current && pending.current === abort) setDetecting(false) }
  }

  useEffect(() => {
    alive.current = true
    let gone = false
    // What is installed shows at once. Whether somebody is signed in takes each command a moment.
    suggested.current = look(false).then(() => gone ? undefined : look(true))
    return () => { gone = true; alive.current = false; pending.current?.abort() }
  }, [])

  const finish = async (rules: ExclusionRules) => {
    const exit=permissionExit.current
    permissionExit.current=undefined
    const enable=step===2&&exit!=='later'?features:{}
    if (!settled||step!==steps.length-1||identityName===undefined) return false
    let verified:ViewProps['data']|undefined
    const verify=async()=>{
      verified=await api.bootstrap()
      if(!alive.current||verified.workspaceKey!==opened.current.workspace||!verified.settings.general.onboardingCompleted)throw new Error(t('Setup completion could not be verified. Try again.'))
    }
    const finishFeatures=async()=>{
      if(enable.notifications&&!nativeNotices.enabled()&&await nativeNotices.setEnabled(true)!=='enabled')
        throw new Error(t('System notifications could not be enabled or saved. They are off for this session.'))
      if(enable.screen)await api.changeCapture({on:true})
      if(exit==='restart')await reopenForPermissions(data.workspaceKey)
    }
    const ok = await run('finish', async () => {
      if(firstRun&&completionSaved.current){await verify();await finishFeatures();return}
      // Finished before the check was: the AI that is signed in still gets chosen, as it would have been on the first step.
      // One that was picked meanwhile waits for it too, because nobody may be signed in to it.
      const start = await suggested.current
      const chosen = picked.current ? model : start?.model ?? model
      const chosenRoute = routingTouched.current ? routingNow() : !picked.current && start ? start.route : routingNow()
      const fresh = await api.bootstrap()
      if (!alive.current || fresh.workspaceKey !== opened.current.workspace) throw new Error('This workspace changed. Setup was not saved.')
      const identityEdited = identityName!==initialIdentity.assistantName || identity.assistantIcon!==initialIdentity.assistantIcon
      if (identityEdited && JSON.stringify(assistantIdentity(fresh.settings.general))!==JSON.stringify(initialIdentity)) throw new Error(t('Assistant identity changed while Setup was open. Setup was not saved.'))
      const rulesEdited = !sameRules(rules, opened.current.rules)
      const modelEdited = chosen !== opened.current.chosen
      const routeEdited = chosenRoute !== opened.current.route
      const memoryEdited = kind !== opened.current.memory
      const folderEdited = folder.trim() !== ''
      if (rulesEdited && !sameRules(fresh.exclusionRules, opened.current.rules)) throw new Error('Exclusions changed while Setup was open. Setup was not saved.')
      if ((modelEdited || routeEdited) && chosenModel(fresh.settings) !== opened.current.savedModel) throw new Error('The default model changed while Setup was open. Setup was not saved.')
      if (modelEdited && !modelCards(fresh.models,known.current.found).some(item=>item.id===chosen&&item.available)) throw new Error(t('The selected model is no longer available. Choose another.'))
      if ((memoryEdited || folderEdited) && (fresh.activeMemorySystem !== opened.current.memory
        || JSON.stringify(memoryIdentity(fresh,opened.current.memory)) !== JSON.stringify(opened.current.memoryIdentities.get(opened.current.memory))
        || JSON.stringify(memoryIdentity(fresh,kind)) !== JSON.stringify(opened.current.memoryIdentities.get(kind))))
        throw new Error('The memory system changed while Setup was open. Setup was not saved.')
      if (folder.trim()) await api.connect(kind, folder.trim())
      else if (memoryEdited) await api.switchMemory(kind)
      if (rulesEdited) await api.saveRules(rules)
      const answered = !modelEdited && !routeEdited ? undefined : {
        routingMode: chosenRoute,
        ...(routeEdited && (chosenRoute === 'auto' || chosenRoute === 'auto_quota') && startAuto(fresh.settings.models)),
        ...((modelEdited || chosenRoute === 'manual') && { defaultProvider: chosen }),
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

  const chosen=data.memoryStatuses.find(status=>status.kind===kind)
  const lookAtFolder=()=>folderLook.run('look',async()=>{
    const path=folder.trim(),found=await api.lookAtMemoryFolder(path)
    if(!alive.current||folderNow.current!==path)return
    setLooked(found)
    // The folder says what it is. An empty one can become the kind that is picked.
    if(found.kind&&(found.is!=='empty'||kind.startsWith('custom:')))setKind(found.kind)
  })
  const cards = modelCards(data.models, found)
  const ollama=cards.filter(card=>card.id.startsWith('ollama/'))
  const chosenCard=providerOfChoice(everyModel(data),model)
  /** The three groups of the first page (issue 946): programs, this computer, and which one answers. */
  const programs=programRows(cards,chosenCard)
  const herePrograms=programs.filter(({card})=>card.installed), morePrograms=programs.filter(({card})=>!card.installed)
  const apple=cards.find(card=>card.id===APPLE_MODEL), solum=cards.find(card=>card.id==='solum-local')
  const ollamaAlone=ollama.length===1?ollama:ollama.length===0?cards.filter(card=>card.id==='ollama'):[]
  const apiCards=cards.filter(card=>{const id=brandOfModel(card.id,card.name);return !!id&&brand(id).group==='api'})
  const autoCard=cards.find(card=>card.id==='auto'), quotaCard=cards.find(card=>card.id==='quota')
  /** What can really answer: not Solum Local, such as a model that only compares texts, and not a routing mode. */
  const canAnswer=cards.filter(card=>card.available&&card.id!=='solum-local'&&!isChoosing(card.id)&&!(card.id.startsWith('ollama/')&&!answers(card.id)))
  /** A choice of its own below the programs, and only when at least two of them can answer. */
  const showWhich=canAnswer.length>=2
  /** Picking a model whose terms say that what is sent to it may learn asks first, unless a yes to the current terms is on record. */
  const pickModel=(id:string)=>{
    if(!needsLearnConsent(data.models,data.settings?.models?.learnsConsent,id)){setModel(id);return}
    setAskError('');setAsking(data.models.find(item=>item.id===id)!)
  }
  const answerModel=async(how:LearnAnswer)=>{
    const picking=asking!
    if(how==='cancel'){setAsking(undefined);return}
    try{
      if(how==='once')await api.allowLearnOnce(picking.id)
      else{await api.updateSettings({models:{learnsConsent:{[picking.id]:OPENCODE_TERMS_VERSION}}});await refresh()}
      setAsking(undefined);setModel(picking.id)
    }catch(failure){setAskError(errorMessage(failure))}
  }
  // The default can be an exact version. Its program is the one that is chosen then, and it stays that version.
  const tile=(card:ModelCard,title=card.name,brandId=brandOfModel(card.id,card.name))=>{
    const listed=brandId?brand(brandId):undefined, withLogo=!!listed&&(!!listed.logo||listed.id==='solum-local')
    return <label key={(brandId??card.id)+':'+card.id} className="setup-provider" data-selected={chosenCard===card.id} data-disabled={!card.available} data-program={brandId}>
      <input className="sr-only" type="radio" name="model" checked={chosenCard===card.id} disabled={!card.available} onClick={()=>{picked.current=true;routingTouched.current=true;setAuto(false);setQuota(false)}} onChange={()=>pickModel(card.id)}/>
      {withLogo&&<span className="setup-provider-mark" aria-hidden="true"><ProgramMark id={brandId!} size={24}/></span>}
      <span className="setup-provider-content"><strong>{title}</strong><StatusPill tone={card.tone}>{t(card.status)}</StatusPill>
        {!!said(card.note,NOTE_TEXTS,locale)&&<span className="setup-provider-note muted">{said(card.note,NOTE_TEXTS,locale)}</span>}{card.accountNote&&card.accountNote!==card.note&&<span className="setup-provider-note muted">{said(card.accountNote,NOTE_TEXTS,locale)}</span>}</span>
      {chosenCard===card.id&&<Check className="setup-provider-check" aria-hidden="true"/>}
    </label>
  }
  return <SetupFrame firstRun={firstRun} close={close} busy={!!busy}>
    {asking&&<LearnConsentDialog model={asking} error={askError||undefined} onChoose={how=>void answerModel(how)}/>}
    <header className="setup-header" data-tauri-drag-region="deep">
      <div className="setup-brand"><AssistantAvatar icon={identity.assistantIcon} size={30}/><div><h1>{t('Setup Wizard')}</h1><p className="muted">{t('A workspace that feels like yours.')}</p></div></div>
      {!firstRun&&<button className="icon" disabled={!!busy} aria-label={t('Close')} onClick={close}><X/></button>}
      <div className="setup-progress" aria-hidden="true">{steps.map((name,i)=><span key={name} data-done={i<=step}/>)}</div>
      <div className="setup-step-heading"><span className="muted">{t('{step} of {steps}',{step:step+1,steps:steps.length})}</span><h2 ref={heading} tabIndex={-1} aria-live="polite">{t(steps[step])}</h2></div>
    </header>
    <div ref={scroll} className="setup-scroll">
    {/* Beside the steps, so that an installation goes on while another one is looked at. */}
    {found&&<ConnectAi clis={found.clis} checked={found.signInChecked&&!detecting} shown={step===0} onBusy={setInstalling} ready={(id,unasked)=>{
      // Whoever has just installed one wants that one, when Solum can ask it.
      const one=!unasked&&id!=='opencode'
      if(one){picked.current=true;routingTouched.current=true;setAuto(false);setQuota(false);setModel(id)}
      const looked=look(true)
      // OpenCode is there with its models, so it is the first one that needs no yes to its terms.
      suggested.current=one||unasked?looked:looked.then(async start=>{
        const {models,settings}=await api.bootstrap()
        const free=models.find(item=>item.id.startsWith('opencode/')&&item.available&&!needsLearnConsent(models,settings.models?.learnsConsent,item.id))?.id
        if(!free||picked.current||!alive.current)return start
        setModel(free);return {route:'manual' as const,model:free}
      }).catch(()=>undefined)
    }}/>}
    {step===0 && <div className="space-y-4" onKeyDown={event=>{
      // Enter in a field of this page goes on to the next one, as it would in a form, and saves nothing (issue 935).
      if(event.key!=='Enter'||event.defaultPrevented||isImeEvent(event)||event.repeat||busy||keyWaits)return
      if(!(event.target as HTMLElement).matches('input[type=radio],input[type=checkbox]'))return
      event.preventDefault();setSettled(false);setStep(step+1)
    }}>
      <p className="muted">{t('Solum looks for official command-line tools on this computer. It asks each one whether it is signed in, and chooses that one for you. You can change it. It never reads a CLI token or signs in for you. A sign-in check does not prove that a model will answer.')}</p>
      <div className="setup-detection"><button type="button" className="btn" disabled={detecting} onClick={() => { suggested.current = look(true) }}>{t(detecting?'Looking…':'Check again')}</button>
        {detecting&&<span role="status" className="muted">{t('Looking…')}</span>}</div>
      {detectError&&<p role="alert">{detectError}</p>}
      {found?.signInChecked&&!detecting&&!cards.some(card=>card.available&&card.id!=='solum-local'&&!isChoosing(card.id))&&<p role="status">{t('No AI on this computer is signed in yet. Connect one here, or sign in to one and press “Check again”.')}</p>}
      <fieldset className="setup-models"><legend>{t('Default model')}</legend>
        <p className="muted">{t('Choose a default language model. Solum Local is an offline fallback, not a language model.')}</p>
        <section className="setup-group" aria-label={t('Your AI programs')}>
          <h3 className="setup-group-heading">{t('Your AI programs')}</h3>
          {!!herePrograms.length&&<div className="setup-provider-grid">{herePrograms.map(({brand:brandId,card})=>tile(card,brandId?brand(brandId).name:card.name,brandId))}</div>}
          {!!morePrograms.length&&<Disclosure title={t('More')}><div className="setup-provider-grid">{morePrograms.map(({brand:brandId,card})=>tile(card,brandId?brand(brandId).name:card.name,brandId))}</div></Disclosure>}
        </section>
        <section className="setup-group" aria-label={t('On this computer')}>
          <h3 className="setup-group-heading">{t('On this computer')}</h3>
          <p className="setup-group-hint muted">{t('These need no account. Solum Local cannot answer questions.')}</p>
          {ollama.length>1&&<Disclosure title={t('Ollama models ({count})',{count:ollama.length})} defaultOpen={model.startsWith('ollama/')}><div className="setup-provider-grid">{ollama.map(card=>tile(card))}</div></Disclosure>}
          <div className="setup-provider-grid">{[...ollamaAlone,...(apple?[apple]:[]),...(solum?[solum]:[])].map(card=>tile(card))}</div>
        </section>
        {showWhich&&<section className="setup-group setup-routing" aria-label={t('Which one answers?')}>
          <h3 className="setup-group-heading">{t('Which one answers?')}</h3>
          <label className="setup-routing-option" data-disabled={autoCard?!autoCard.available:undefined}>
            <input type="checkbox" aria-label={t('Auto')} checked={auto} disabled={autoCard?!autoCard.available:false} onChange={event=>toggleAuto(event.target.checked)}/>
            <span><strong>{t('Auto')}</strong>{autoCard&&!!said(autoCard.note,NOTE_TEXTS,locale)&&<span className="muted">{said(autoCard.note,NOTE_TEXTS,locale)}</span>}</span>
          </label>
          <label className="setup-routing-option" data-disabled={quotaCard?!quotaCard.available:undefined}>
            <input type="checkbox" aria-label={t('Quota')} checked={quota} disabled={quotaCard?!quotaCard.available:false} onChange={event=>toggleQuota(event.target.checked)}/>
            <span><strong>{t('Quota')}</strong>{quotaCard&&!!said(quotaCard.note,NOTE_TEXTS,locale)&&<span className="muted">{said(quotaCard.note,NOTE_TEXTS,locale)}</span>}</span>
          </label>
          {!auto&&!quota&&<p className="setup-group-hint muted">{t('With Auto and Quota off, the one you choose above answers every message.')}</p>}
          {auto&&quota&&<StatusPill tone="info">{t('Auto + Quota')}</StatusPill>}
        </section>}
      </fieldset>
      <Disclosure title={t('Use an API key of your own')} onOpen={open=>{ if(open)setKeyOpened(true) }}>{keyOpened&&<SetupKey model={model} changed={refresh} pending={setKeyWaits} pick={id=>{ picked.current=true;routingTouched.current=true;setAuto(false);setQuota(false);setModel(id) }}
        gone={()=>{ picked.current=false;void suggested.current.then(start=>{ if(!picked.current&&alive.current)setModel(start?.model??defaultModel) }) }}/>}
        {!!apiCards.length&&<div className="setup-provider-grid">{apiCards.map(card=>tile(card))}</div>}</Disclosure>
      {keyWaits==='typed'&&<p role="status">{t('Save your API key or cancel it before you go on.')}</p>}
      {found&&<Disclosure title={t('Cloud agents')}><div className="setup-provider-grid" aria-live="polite">
        {found.agents.map(agent=><article key={agent.id} className="setup-provider setup-cloud"><span className="setup-provider-mark" aria-hidden="true"><Cloud/></span>
          <div className="setup-provider-content"><strong>{agent.name}</strong><StatusPill tone={agent.connected?'success':'neutral'}>{t(agent.connected?'Checks in':agent.status==='seen-before'?'No check-in lately':agent.previouslySeen?'Previously seen (inbox closed)':agent.status==='no-token'?'No good token':agent.configured?'Configured, not seen':agent.available?'Not connected':'Not available yet')}</StatusPill>
          <p className="setup-provider-note muted">{t(agent.id==='grok-bot'?'Setup does not offer a Grok Bot connection, and it does not show the address of this Solum as one to use.':agent.id==='dots'?'Solum has no Dots connection yet, and it does not sign in to ChatGPT.':'An inbox place is not a connection until that agent has an active token and has been seen.')}</p></div></article>)}</div><p className="muted mt-3">{t('You can add supported or custom connections after setup.')}</p></Disclosure>}
    </div>}

    <div hidden={step!==1} className="space-y-4">
      <fieldset className="setup-identity"><legend>{t('Personal assistant')}</legend><AssistantIdentityFields value={identity} onChange={setIdentity} disabled={!!busy}/></fieldset>
      <div>
        <label>{t('Workspace directory')}<input className="field" value={data.workspaceDir} readOnly/></label>
        {usesManagedDaemon()?<p className="muted">{t('The app always keeps its workspace in this folder. For a copy on another disk, choose a folder for backups in Settings, Advanced.')}</p>
          :<Disclosure title={t('Workspace configuration')}><p className="muted">{t('To change it, restart solumd with SOLUM_WORKSPACE_DIR set to your folder.')}</p></Disclosure>}
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Memory system')}</legend>
        {data.memoryStatuses.map(({kind:id,name})=><label key={id} className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer memory-choice">
          <input type="radio" name="memory" className="accent-accent" checked={kind===id} onChange={()=>setKind(id)}/>
          <span>{name??memoryNames[id]}<span className="block muted">{t(id==='memory-forest'?'Organize notes automatically by memory layer.':id==='llm-wiki'?'Keep a wiki of linked Markdown pages.':'A memory plugin that you added.')}</span></span>
        </label>)}
      </fieldset>
      <p className="muted">{looked?.is==='agent-forest'||chosen?.readOnly ? t('Solum only reads this folder and leaves it as it is. The night work there is done elsewhere.') : t('Solum’s nightly run does its night work on this memory.')}</p>
      {/* A connected folder can be another kind of memory than the one of that name in the workspace. */}
      {folder.trim()?!looked&&<p className="muted">{t('Look at the folder to see what this memory can do there.')}</p>
        :<MemoryAbout about={chosen?.about} label={t('What {name} can do',{name:chosen?.name??memoryNames[kind]})}/>}
      <p className="muted">{t('Only one memory is in use at a time. The others stay as they are, with what waits there for your yes, and you can switch back.')}</p>
      <div className="flex items-end gap-2">
        <label className="flex-1">{t('Connect an existing memory folder (optional)')}
          <input className="field" value={folder} disabled={!!busy} onChange={e=>{folderNow.current=e.target.value.trim();setFolder(e.target.value);setLooked(undefined);folderLook.clear()}} placeholder={t('Absolute folder path')}/>
        </label>
        <button type="button" className="btn" disabled={!!busy||!!folderLook.busy||!folder.trim()||!!looked} onClick={()=>void lookAtFolder()}>{t(folderLook.busy?'Looking…':'Look at this folder')}</button>
      </div>
      {folderLook.error&&<p role="alert">{folderLook.error}</p>}
      {looked&&<div role="group" aria-label={t('What is in this folder')} className="card space-y-2">
        <p>{t(FOLDERS[looked.is],{count:looked.more?`${looked.pages}+`:looked.pages})}</p>
        {!!looked.adds.length&&<p className="muted">{t('Connecting it adds what is missing, and changes no page: {names}',{names:looked.adds.join(', ')})}</p>}
        {looked.kind&&<MemoryAbout about={looked.about} label={t('What is in this folder')}/>}
      </div>}
      <Disclosure title={t('Use a folder of Markdown notes, or a memory plugin such as Mem0')}>
        <div className="space-y-3">
        <AddPlugin busy={!!busy} add={(dirPath,digest)=>run('plugin',async()=>{
          const {kind:added}=await api.addMemoryPlugin(dirPath,undefined,digest),fresh=await api.bootstrap()
          if(!alive.current||fresh.workspaceKey!==opened.current.workspace)return
          // It came from here, so it is no change by somebody else.
          opened.current.memoryIdentities.set(added,memoryIdentity(fresh,added))
          setKind(added);setFolder('');setLooked(undefined)
        })}/>
        </div>
      </Disclosure>
      {firstRun&&<label className="flex items-start gap-2"><input type="checkbox" className="mt-1 accent-accent" checked={histories} disabled={!!busy} onChange={e=>setHistories(e.target.checked)}/>
        <span>{t('Then show me how earlier conversations can come into the memory')}<span className="block muted">{t('Those with Claude Code and Codex on this computer. Nothing is read before you choose it there, and you find it later in Settings, Memory.')}</span></span></label>}
      <Disclosure title={t('What Solum filters')}>
        <p className="muted">{t('Review what Solum filters before saving content to {memory}.',{memory:data.memoryStatuses.find(status=>status.kind===kind)?.name??memoryNames[kind]})}</p>
        <ExclusionEditor rules={opened.current.rules} busy={!!busy} formId={formId} save={rules=>{ void finish(rules) }} children={null}/>
      </Disclosure>
    </div>
    {step===2&&<SetupPermissions data={data} formId={formId} busy={!!busy} invalid={!settled||identityName===undefined||!!busy||installing||looked?.is==='other'}
      features={features} change={setFeatures} restart={()=>{permissionExit.current='restart'}}/>}
    </div>
    <footer className="setup-footer">
      {error&&<p role="alert" className="setup-save-error">{error}</p>}
      <div className="setup-footer-actions flex-wrap">
        {step===2&&<button key="later" type="submit" form={formId} className="btn" disabled={!settled||identityName===undefined||!!busy||installing||looked?.is==='other'}
          onClick={()=>{permissionExit.current='later'}}>{t('Later')}</button>}
        <button type="button" className="btn" disabled={step===0||!!busy} onClick={()=>{clear();setSettled(true);setStep(step-1)}}><ArrowLeft/>{t('Back')}</button>
        {step<steps.length-1
          ?<button key={step+" next"} type="button" className="btn primary" disabled={!settled||!!busy||!!keyWaits} onClick={()=>{setSettled(false);setStep(step+1)}}>{t('Next')}<ArrowRight/></button>
          :<button key="finish" type="submit" form={formId} className="btn primary" disabled={identityName===undefined||!!busy||installing||!settled||looked?.is==='other'} onClick={event=>{if(event.detail>1||!settled)event.preventDefault()}}><Check/>{t(busy?'Saving…':'Finish setup')}</button>}
      </div>
    </footer>
  </SetupFrame>
}
