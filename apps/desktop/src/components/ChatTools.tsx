import type { ToolCall, ToolStep } from '../api'
import { useI18n } from '../i18n'
import { Disclosure } from './ui'

const shown = (input:Record<string,unknown>) => JSON.stringify(input,null,2)

/** The user decides about exactly what is here. */
export function AllowCall({call,model,busy,decide}:{call:ToolCall; model:string; busy:boolean; decide:(approved:boolean)=>void}) {
  const {t} = useI18n()
  return <div role="group" aria-label={t('Allow this call?')} className="warning rounded-lg p-3 space-y-2">
    <p>{t('{model} wants to use {tool} of {server}. It gets exactly this:',{model,tool:call.tool,server:call.server.name})}</p>
    <pre className="whitespace-pre-wrap break-all max-h-64 overflow-auto">{shown(call.input)}</pre>
    {call.description && <p className="muted break-words">{call.description}</p>}
    <p>{t(call.readOnly?'The server says that it changes nothing. Solum cannot check that.':'It may change something. This cannot be undone by Solum.')}</p>
    <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>decide(false)}>{t('Do not allow')}</button>
      <button type="button" className="btn primary" disabled={busy} onClick={()=>decide(true)}>{t('Allow once')}</button></div>
  </div>
}

const OUTCOMES = {answered:'Answered',failed:'Failed. It may have changed something all the same.',declined:'You did not allow it.',unused:'Not used'} as const

export function ToolsUsed({steps}:{steps:ToolStep[]}) {
  const {t} = useI18n()
  return <Disclosure title={t('Tools used ({count})',{count:steps.length})}>
    {steps.map((step,index)=><div key={index} className="mt-2 space-y-1"><p><strong>{step.server}: {step.tool}</strong> · {t(OUTCOMES[step.outcome])}</p>
      <pre className="whitespace-pre-wrap break-all max-h-40 overflow-auto">{shown(step.input)}</pre>
      {step.text && <pre className="muted whitespace-pre-wrap break-words max-h-40 overflow-auto">{step.text}</pre>}</div>)}
  </Disclosure>
}
