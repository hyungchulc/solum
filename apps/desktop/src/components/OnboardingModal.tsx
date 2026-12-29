import { useEffect, useState } from 'react'
import { ArrowRight, Check } from 'lucide-react'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import type { OnboardingConnections } from '../api'
import { readDevicePermissions, type DevicePermission } from '../devicePermissions'
import { ExclusionEditor } from './SecurityView'
import { Disclosure, Mark, memoryNames, Modal, StatusPill, errorMessage, useAction, type ViewProps } from './ui'

const steps = ['Models and agents','Permissions','Workspace & Memory','Privacy'] as const satisfies readonly MessageKey[]

const permissionName = {
  screen: 'Screen Recording', microphone: 'Microphone', speech: 'Speech Recognition', accessibility: 'Accessibility',
} as const satisfies Record<DevicePermission['id'], MessageKey>

const permissionState = {
  granted: 'Allowed', denied: 'Not allowed', prompt: 'Not asked yet', unknown: 'Unknown', 'not-here': 'Not on this computer',
} as const satisfies Record<DevicePermission['state'], MessageKey>

export function OnboardingModal({data,refresh,defaultModel,close}:ViewProps & {
  defaultModel:string; close:()=>void
}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [step,setStep] = useState(0)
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

  const detect = async () => {
    setDetecting(true); setDetectError('')
    try { setFound((await api.onboarding()).connections) }
    catch (failure) { setDetectError(errorMessage(failure)) }
    finally { setDetecting(false) }
  }

  useEffect(() => { void detect(); void readDevicePermissions().then(setPermissions) }, [])

  const finish = async (rules: typeof data.exclusionRules) => {
    if (share === undefined) return false
    const ok = await run('finish', async () => {
      if (folder.trim()) await api.connect(kind, folder.trim())
      else if (kind !== data.activeMemorySystem) await api.switchMemory(kind)
      await api.saveRules(rules)
      await api.updateSettings({
        general: { onboardingCompleted: true },
        privacy: { telemetryAsked: true, telemetryShare: share },
        models: model === 'auto' ? { routingMode: 'auto' } : { routingMode: 'manual', defaultProvider: model },
      })
    })
    if (ok) close()
    return ok
  }

  return <Modal title={t('Setup Wizard')} close={close} busy={!!busy || detecting}>
    <div className="flex items-center gap-3 mb-6"><Mark width={32}/><p className="muted">{t('A workspace that feels like yours.')}</p></div>
    <div className="flex gap-2 mb-4" aria-hidden="true">
      {steps.map((name,i)=><span key={name} className={'h-1 flex-1 rounded-full '+(i<=step?'bg-accent':'bg-subtle')}/>)}
    </div>
    <h2 className="mb-4" aria-live="polite"><span className="muted mr-2">{t('{step} of {steps}',{step:step+1,steps:steps.length})}</span>{t(steps[step])}</h2>

    {step===0 && <div className="space-y-4">
      <p className="muted">{t('Solum looks for official command-line tools on this computer and asks each one whether it is signed in. It never reads a CLI token or signs in for you.')}</p>
      <button type="button" className="btn" disabled={detecting} onClick={()=>void detect()}>{t(detecting?'Looking\u2026':'Detect and check sign-in')}</button>
      {detectError && <p role="alert">{detectError}</p>}
      {found && <div className="space-y-2" aria-live="polite">
        {found.clis.map(cli=><article key={cli.id} className="flex items-start gap-3 py-2 border-b">
          <div className="min-w-0 flex-1">
            <strong>{cli.name}</strong>
            <p className="muted">{said(cli.note, NOTE_TEXTS, locale)}</p>
            {cli.installed && cli.runnable && cli.signedIn === false && <p className="muted">{t('Sign in with the {command} command in a terminal. Solum uses that login and never copies it.',{command:cli.command})}</p>}
          </div>
          <StatusPill tone={cli.signedIn===true?'success':cli.installed?'warning':'neutral'}>
            {t(!cli.installed?'Not installed':cli.signedIn===true?'Signed in':cli.signedIn===false?'Not signed in':cli.runnable?'Installed':'Installed, not used yet')}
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
            <p className="muted">{t(agent.id==='grok-bot'?'Connect Grok Bot with the MCP address in Connections. Solum does not sign in to Grok for you.':agent.id==='dots'?'Solum has no Dots connection yet, and it does not sign in to ChatGPT.':'Leave tasks for this agent in the inbox under Connections, after you open the inbox.')}</p>
            {agent.id==='grok-bot' && <p className="muted break-all">{found.mcpUrl}</p>}
          </div>
          <StatusPill tone={agent.connected?'success':'neutral'}>{t(agent.connected?'Connected':agent.available?'Not connected':'Not available yet')}</StatusPill>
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
      <button type="button" className="btn" onClick={()=>void readDevicePermissions().then(setPermissions)}>{t('Check again')}</button>
    </div>}

    {step===2 && <div className="space-y-4">
      <div>
        <label>{t('Workspace directory')}<input className="field" value={data.workspaceDir} readOnly/></label>
        <Disclosure title={t('Workspace configuration')}><p className="muted">{t('To change it, restart solumd with SOLUM_WORKSPACE_DIR set to your folder.')}</p></Disclosure>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Memory system')}</legend>
        {data.memoryStatuses.map(({kind:id,name})=><label key={id} className="flex gap-3 items-center rounded-lg border p-3 cursor-pointer has-checked:border-accent">
          <input type="radio" name="memory" className="accent-accent" checked={kind===id} onChange={()=>setKind(id)}/>
          <span>{name??memoryNames[id]}<span className="block muted">{t(id==='memory-forest'?'Organize notes automatically by memory layer.':id==='llm-wiki'?'Keep a wiki of linked Markdown pages.':'A memory plugin that you added.')}</span></span>
        </label>)}
      </fieldset>
      <label>{t('Connect an existing memory folder (optional)')}
        <input className="field" value={folder} onChange={e=>setFolder(e.target.value)} placeholder={t('Absolute folder path')}/>
      </label>
    </div>}

    {step<3 && <div className="actions mt-6">{step>0 && back}
      <button className="btn primary" onClick={()=>setStep(step+1)}>{t('Next')}<ArrowRight/></button>
    </div>}

    <div hidden={step!==3} className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="mb-2">{t('Anonymous usage')}</legend>
        <p className="muted">{t('Sharing is off unless you choose it. Nothing is sent until you answer, and this version still sends nothing either way.')}</p>
        <p className="muted">{t('If a later version sends anything, it would be only a random install id, the Solum version, the system name and version, the processor, the language, and crash reports with file paths cleaned of names. Never notes, chats, memory, files, prompts or CLI accounts.')}</p>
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
