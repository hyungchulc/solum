import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check } from 'lucide-react'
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
import { AssistantIdentityFields, AssistantAvatar } from './AssistantIdentity'
import { assistantIdentity, normalizeAssistantName } from '../../../../packages/core/src/settings/assistantIdentity'
import { Disclosure, memoryNames, Modal, StatusPill, errorMessage, useAction, type ViewProps } from './ui'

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

export function OnboardingModal({data,refresh,defaultModel,close}:ViewProps & {
  defaultModel:string; close:()=>void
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
  const back = <button type="button" className="btn mr-auto" onClick={()=>{clear();setStep(step-1)}}>{t('Back')}</button>
  const opened = useRef({ memoryIdentities: new Map(data.memoryStatuses.map(item=>[item.kind,memoryIdentity(data,item.kind)])), workspace: data.workspaceKey, model: defaultModel, savedModel: chosenModel(data.settings), memory: data.activeMemorySystem, rules: data.exclusionRules, privacy: privacyChoice(data) })
  const alive = useRef(true)
  const pending = useRef<AbortController | undefined>(undefined)

  const look = async (signIn: boolean) => {
    pending.current?.abort()
    const abort = new AbortController()
    pending.current = abort
    setDetecting(true); setDetectError('')
    try {
      const next = (signIn ? await api.onboardingSignIn(abort.signal) : await api.onboarding(abort.signal)).connections
      if (alive.current && !abort.signal.aborted && data.workspaceKey === opened.current.workspace) setFound(next)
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
    if (share === undefined) return false
    const ok = await run('finish', async () => {
      if (identityName === undefined) throw new Error('Invalid assistant name.')
      const fresh = await api.bootstrap()
      if (!alive.current || fresh.workspaceKey !== opened.current.workspace) throw new Error('This workspace changed. Setup was not saved.')
      const rulesEdited = !sameRules(rules, opened.current.rules)
      const modelEdited = model !== opened.current.model
      const memoryEdited = kind !== opened.current.memory
      const folderEdited = folder.trim() !== ''
      const privacyEdited = !opened.current.privacy.asked || share !== opened.current.privacy.share
      if (privacyEdited && JSON.stringify(privacyChoice(fresh)) !== JSON.stringify(opened.current.privacy)) throw new Error(t('Privacy choice changed while Setup was open. Setup was not saved.'))
      if (rulesEdited && !sameRules(fresh.exclusionRules, opened.current.rules)) throw new Error('Exclusions changed while Setup was open. Setup was not saved.')
      if (modelEdited && chosenModel(fresh.settings) !== opened.current.savedModel) throw new Error('The default model changed while Setup was open. Setup was not saved.')
      if ((memoryEdited || folderEdited) && (fresh.activeMemorySystem !== opened.current.memory
        || JSON.stringify(memoryIdentity(fresh,opened.current.memory)) !== JSON.stringify(opened.current.memoryIdentities.get(opened.current.memory))
        || JSON.stringify(memoryIdentity(fresh,kind)) !== JSON.stringify(opened.current.memoryIdentities.get(kind))))
        throw new Error('The memory system changed while Setup was open. Setup was not saved.')
      if (folder.trim()) await api.connect(kind, folder.trim())
      else if (memoryEdited) await api.switchMemory(kind)
      if (rulesEdited) await api.saveRules(rules)
      const identityEdited = identityName !== initialIdentity.assistantName || identity.assistantIcon !== initialIdentity.assistantIcon
      await api.updateSettings({
        general: { onboardingCompleted: true, ...(identityEdited ? { assistantName: identityName, assistantIcon: identity.assistantIcon } : {}) },
        ...(privacyEdited ? { privacy: { telemetryAsked: true, telemetryShare: share } } : {}),
        ...(modelEdited ? { models: isChoosing(model) ? { routingMode: model, ...(model !== 'quota' && startAuto(fresh.settings.models)) } : { routingMode: 'manual' as const, defaultProvider: model } } : {}),
      })
    })
    if (ok && alive.current) close()
    return ok
  }

  return <Modal title={t('Setup Wizard')} close={close} busy={!!busy || detecting}>
    <div className="flex items-center gap-3 mb-6"><AssistantAvatar icon={identity.assistantIcon} size={32}/><p className="muted">{t('A workspace that feels like yours.')}</p></div>
    <div className="flex gap-2 mb-4" aria-hidden="true">
      {steps.map((name,i)=><span key={name} className={'h-1 flex-1 rounded-full '+(i<=step?'bg-accent':'bg-subtle')}/>)}
    </div>
    <h2 className="mb-4" aria-live="polite"><span className="muted mr-2">{t('{step} of {steps}',{step:step+1,steps:steps.length})}</span>{t(steps[step])}</h2>

    {step===0 && <div className="space-y-4">
      <p className="muted">{t('Solum looks for official command-line tools on this computer. It asks whether one is signed in only when you press the button. It never reads a CLI token or signs in for you. A sign-in check does not prove that a model will answer.')}</p>
      <button type="button" className="btn" disabled={detecting} onClick={()=>void look(true)}>{t(detecting?'Looking\u2026':'Detect and check sign-in')}</button>
      {detectError && <p role="alert">{detectError}</p>}
      {found && <div className="space-y-2" aria-live="polite">
        {found.clis.map(cli=><article key={cli.id} className="flex items-start gap-3 py-2 border-b">
          <div className="min-w-0 flex-1">
            <strong>{cli.name}</strong>
            <p className="muted">{said(cli.note, NOTE_TEXTS, locale)}</p>
            {cli.installed && cli.runnable && cli.signedIn === false && <p className="muted">{t('Sign in with the {command} command in a terminal. Solum uses that login and never copies it.',{command:cli.command})}</p>}
          </div>
          <StatusPill tone={cli.signedIn===true?'success':cli.installed?'warning':'neutral'}>
            {t(!cli.installed?'Not installed':!found.signInChecked&&cli.runnable?'Installed':cli.signedIn===true?'Signed in':cli.signedIn===false?'Not signed in':cli.runnable?'Installed':'Installed, not used yet')}
          </StatusPill>
        </article>)}
        <article className="flex items-start gap-3 py-2 border-b">
          <div className="min-w-0 flex-1"><strong>{t('Ollama')}</strong><p className="muted">{said(found.ollama.note, NOTE_TEXTS, locale)}</p></div>
          <StatusPill tone={found.ollama.running?'success':'neutral'}>{t(found.ollama.running?'Available':found.ollama.installed?'Installed':'Not installed')}</StatusPill>
        </article>
        <h3 className="pt-2">{t('Cloud agents')}</h3>
        {found.agents.map(agent=><article key={agent.id} className="flex items-start gap-3 py-2 border-b">
          <div className="min-w-0 flex-1">
            <strong>{agent.name}</strong>
            <p className="muted">{t(agent.id==='grok-bot'?'Setup does not offer a Grok Bot connection, and it does not show the address of this Solum as one to use.':agent.id==='dots'?'Solum has no Dots connection yet, and it does not sign in to ChatGPT.':'An inbox place is not a connection until that agent has an active token and has been seen.')}</p>
          </div>
          <StatusPill tone={agent.connected?'success':'neutral'}>{t(agent.connected?'Connected':agent.previouslySeen?'Previously seen (inbox closed)':agent.configured?'Configured, not seen':agent.available?'Not connected':'Not available yet')}</StatusPill>
        </article>)}
      </div>}
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Default model')}</legend>
        <p className="muted">{t('Choose the default model of this workspace. Solum Local works offline.')}</p>
        {data.models.map(m=><label key={m.id} className="flex items-center gap-3 py-2 border-b">
          <input type="radio" name="model" className="accent-accent" checked={model===m.id} disabled={!m.available} onChange={()=>setModel(m.id)}/>
          <span>{m.name}<span className="block muted">{said(m.note,NOTE_TEXTS,locale)}</span></span>
          <span className="ml-auto"><StatusPill tone={m.available?'success':'neutral'}>{t(m.available?'Available':'Unavailable')}</StatusPill></span>
        </label>)}
      </fieldset>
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
      <fieldset className="space-y-2"><legend>{t('Personal assistant')}</legend><AssistantIdentityFields value={identity} onChange={setIdentity} disabled={!!busy}/></fieldset>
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
      <label>{t('Connect an existing memory folder (optional)')}
        <input className="field" value={folder} onChange={e=>setFolder(e.target.value)} placeholder={t('Absolute folder path')}/>
      </label>
    </div>}

    {step<3 && <div className="actions mt-6">{step>0 && back}
      <button className="btn primary" disabled={identityName===undefined||!!busy} onClick={()=>setStep(step+1)}>{t('Next')}<ArrowRight/></button>
    </div>}

    <div hidden={step!==3} className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Anonymous usage')}</legend>
        <p className="muted">{t('Sharing is off unless you choose it. This answer is stored as a preference. It does not authorize collection, and this version sends nothing.')}</p>
        <p className="muted">{t('Solum will ask again before any collection starts. A later version would still never send notes, chats, memory, files, prompts or CLI accounts.')}</p>
        <label className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer has-checked:border-accent">
          <input type="radio" name="telemetry" className="accent-accent" checked={share===true} onChange={()=>setShare(true)}/>
          <span>{t('Share anonymous usage & crash data')}</span>
        </label>
        <label className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer has-checked:border-accent">
          <input type="radio" name="telemetry" className="accent-accent" checked={share===false} onChange={()=>setShare(false)}/>
          <span>{t('Don’t share')}</span>
        </label>
        {share===undefined && <p className="muted">{t('Choose one before you finish. Neither is selected yet.')}</p>}
      </fieldset>
      <p className="muted">{t('Review what Solum filters before saving content to {memory}.',{memory:data.memoryStatuses.find(status=>status.kind===kind)?.name??memoryNames[kind]})}</p>
      <ExclusionEditor rules={data.exclusionRules} busy={!!busy} save={rules=>{ void finish(rules) }}>
        {back}
        <button className="btn primary" disabled={share===undefined}><Check/>{t(busy?'Saving…':'Finish setup')}</button>
      </ExclusionEditor>
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>
}
