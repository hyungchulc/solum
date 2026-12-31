import { HIDDEN_KINDS } from './PrivateModeTry'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Api, ToolCall, ToolStep } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { AskPosition, type PositionDecision } from './AskPosition'
import { Disclosure } from './ui'

const shown = (input:Record<string,unknown>) => JSON.stringify(input,null,2)

/**
 * The tools that a model could use here. `grant` stands for exactly these: solumd takes no other one, so what the user allows holds
 * only until they are changed, here or in another window. They are looked up when `shown` becomes true, and with `look`.
 */
export function useMyTools(use:'chat'|'meeting',shown:boolean,connectedOnly=false) {
  const api = useApi(), [mine,setMine] = useState<{grant:string; names:string[]}>(), newest = useRef(0)
  const look = useCallback(() => {
    const now = ++newest.current, set = (value:typeof mine) => { if (now===newest.current) setMine(value) }
    api.mcpServers().then(({servers,grants})=>{
      const names = servers.flatMap(({name,enabled,tools,check,account})=>enabled&&(!connectedOnly||check?.ok&&(!account||account.state==='in'))?tools.filter(({mode,readOnly})=>mode!=='off'&&(readOnly||use==='chat')).map(tool=>`${name}: ${tool.name}`):[])
      set(names.length?{grant:grants[use],names}:undefined)
    },()=>set(undefined))
  },[api,use,connectedOnly])
  useEffect(()=>{ if (shown) look() },[look,shown])
  useEffect(()=>()=>{ newest.current++ },[api])
  return {grant:mine?.grant,names:mine?.names??[],look}
}

/** `always` also lets this tool go without a question from now on, as it is described here. */
export type Decision = boolean|'always'|PositionDecision
/** What a server says are hints, so a tool acts unless its server says clearly that it only reads and stays inside. */
export const toolActs = ({readOnly,outside}:Pick<ToolCall,'readOnly'|'outside'>) => !readOnly||!!outside
/** For solumd. It takes such a tool only from a window that has shown the warning, as below. */
export const alwaysOf = (call:ToolCall,decision:Decision) => decision==='always'?[{warned:toolActs(call)}] as const:[] as const

/** The same for the chat in Home, where a model can also ask where the user is. */
export const homeDecision = (call:ToolCall,decision:Decision):Parameters<Api['decideHomeCall']> => typeof decision==='object'
  ?[call.id,'position' in decision,undefined,decision]:[call.id,decision!==false,...alwaysOf(call,decision)]

/** The user decides about exactly what is here. */
export function AllowCall(props:{call:ToolCall; model:string; busy:boolean; decide:(decision:Decision)=>void}) {
  const {call} = props
  return call.position?<AskPosition key={call.id} {...props} position={call.position}/>:<AllowTool {...props}/>
}

function AllowTool({call,model,busy,decide}:{call:ToolCall; model:string; busy:boolean; decide:(decision:Decision)=>void}) {
  const {t} = useI18n(), acts = toolActs(call), warning = useRef<HTMLHeadingElement>(null), first = useRef<HTMLButtonElement>(null)
  /** Of this call only. The next one can be of another tool. */
  const [thinking,setThinking] = useState<string>(), sure = thinking===call.id
  useEffect(()=>{ if (sure) warning.current?.focus() },[sure])
  const back = () => { setThinking(undefined);requestAnimationFrame(()=>first.current?.focus()) }
  return <div role="group" aria-label={t('Allow this call?')} className="warning rounded-lg p-3 space-y-2">
    <p>{t('{model} wants to use {tool} of {server}. It gets exactly this:',{model,tool:call.tool,server:call.server.name})}</p>
    <pre className="whitespace-pre-wrap break-all max-h-64 overflow-auto">{shown(call.input)}</pre>
    {call.description && <p className="muted break-words">{call.description}</p>}
    {!!call.personal?.length&&<p>{t('Private mode covers this for a model, but the tool needs it as it is: {kinds}. So Solum asks each time, also when you let the tool run without asking.',{kinds:call.personal.map(kind=>t(HIDDEN_KINDS[kind])).join(', ')})}</p>}
    <p>{t(call.readOnly?'The server says that it changes nothing. Solum cannot check that.':'It may change something. This cannot be undone by Solum.')}{call.readOnly&&call.outside&&' '+t('It also says that the tool reaches outside.')}</p>
    {sure ? <div role="group" aria-labelledby={'always-'+call.id} className="space-y-2" onKeyDown={event=>{ if (event.key==='Escape') { event.stopPropagation();back() } }}>
      <h4 id={'always-'+call.id} ref={warning} tabIndex={-1}>{t('Always allow {tool} of {server}?',{tool:call.tool,server:call.server.name})}</h4>
      <p>{t(acts?'Solum then uses it without showing you the call first, but only for this exact call under this same message. Any other input, or any other message, asks again. It can send, change or delete something, and nobody can take that back. Solum still asks once a tool has answered, because what it says can mislead the model, and always in a meeting.'
        :'Solum then uses it without showing you the call first, but only for this exact call under this same message. Any other input, or any other message, asks again. What it gets goes to its server. Solum still asks once a tool of another server has answered.')}</p>
      <p className="muted">{t('This is only for this tool of this server as it is described now. When the server says something else about it, it is off. You can take it back in Security.')}</p>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={back}>{t('Back')}</button>
        <button type="button" className={acts?'btn danger':'btn primary'} disabled={busy} onClick={()=>decide('always')}>{t('Allow it always')}</button></div>
    </div> : <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>decide(false)}>{t('Do not allow')}</button>
      <button ref={first} type="button" className="btn" disabled={busy} onClick={()=>setThinking(call.id)}>{t('Always allow this tool…')}</button>
      <button type="button" className="btn primary" disabled={busy} onClick={()=>decide(true)}>{t('Allow once')}</button></div>}
  </div>
}

const OUTCOMES = {answered:'Answered',failed:'Failed. It may have changed something all the same.',declined:'You did not allow it.',unused:'Not used'} as const

export function ToolsUsed({steps,prominentWarnings=false}:{steps:ToolStep[];prominentWarnings?:boolean}) {
  const {t} = useI18n()
  return <Disclosure title={t('Tools used ({count})',{count:steps.length})}>
    {steps.map((step,index)=><div key={index} className="mt-2 space-y-1"><p><strong>{step.server}: {step.tool}</strong> · {t(prominentWarnings&&step.outcome==='failed'?'Failed':OUTCOMES[step.outcome])}</p>
      <pre className="whitespace-pre-wrap break-all max-h-40 overflow-auto">{shown(step.input)}</pre>
      {step.text && <pre className="muted whitespace-pre-wrap break-words max-h-40 overflow-auto">{step.text}</pre>}
      {!prominentWarnings&&step.takenBack && <p className="muted">{t('You took the permission back while it ran, so Solum stopped it.')}</p>}
      {!prominentWarnings&&step.withheld && <p className="muted">{t('This has words that you have excluded, so no model got it.')}</p>}</div>)}
  </Disclosure>
}
