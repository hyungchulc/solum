import { HIDDEN_KINDS } from './PrivateModeTry'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AlwaysAllow, Api, ToolCall, ToolStep } from '../api'
import type { PictureConsentAnswer } from '../../../../packages/core/src/capture/annotationCropDelivery'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { AskPosition, type PositionDecision } from './AskPosition'
import { AskPicture } from './AskPicture'
import { Disclosure } from './ui'

/** A line for each thing that a tool got. */
const linesOf = (input:Record<string,unknown>) => Object.entries(input).map(([name,value])=>`${name}: ${typeof value==='string'?value:JSON.stringify(value)}`).join('\n')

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

/** `always` also lets this tool go without a question from now on, as it is described here, and `always-to` only for whoever gets this call. A picture question carries one of the five answers. */
export type Decision = boolean|'always'|'always-to'|PositionDecision|{ pictureChoice: PictureConsentAnswer }
export const isAlways = (decision:Decision|undefined) => decision==='always'||decision==='always-to'
/** What a server says are hints, so a tool acts unless its server says clearly that it only reads and stays inside. */
export const toolActs = ({readOnly,outside}:Pick<ToolCall,'readOnly'|'outside'>) => !readOnly||!!outside
/** For solumd. It takes such a tool only from a window that has shown the warning, as below. */
export const alwaysOf = (call:ToolCall,decision:Decision):[AlwaysAllow]|[] => isAlways(decision)?[{warned:toolActs(call),...(toolActs(call)&&{covers:decision==='always'?'any' as const:'recipients' as const})}]:[]
/** Why a tool that is allowed for good is asked about all the same. */
const DOUBTS = {
  other:'You have always allowed this. Solum asks all the same, because the call does not seem to come from what you have just written.',
  unknown:'You have always allowed this. Solum asks all the same, because it could not find out whether the call fits what you have just written.',
  again:'You have always allowed this. Solum asks all the same, because exactly this was done already for your message.',
} as const

/** The same for the chat in Home, where a model can also ask where the user is, or about a picture going to a model elsewhere. */
export const homeDecision = (call:ToolCall,decision:Decision):Parameters<Api['decideHomeCall']> => typeof decision==='object'
  ? 'pictureChoice' in decision ? [call.id,true,undefined,{pictureChoice:decision.pictureChoice}]
    : [call.id,'position' in decision,undefined,decision]
  : [call.id,decision!==false,...alwaysOf(call,decision)]

/** The user decides about exactly what is here. */
export function AllowCall(props:{call:ToolCall; model:string; busy:boolean; decide:(decision:Decision)=>void}) {
  const {call} = props
  return call.position?<AskPosition key={call.id} {...props} position={call.position}/>
    : call.picture?<AskPicture key={call.id} {...props} callId={call.id} picture={call.picture}/>
    : <AllowTool {...props}/>
}

function AllowTool({call,model,busy,decide}:{call:ToolCall; model:string; busy:boolean; decide:(decision:Decision)=>void}) {
  const {t} = useI18n(), acts = toolActs(call), warning = useRef<HTMLHeadingElement>(null), first = useRef<HTMLButtonElement>(null), to = call.to?.join(', ')??''
  /** Of this call only. The next one can be of another tool. */
  const [thinking,setThinking] = useState<string>(), sure = thinking===call.id
  useEffect(()=>{ if (sure) warning.current?.focus() },[sure])
  const back = () => { setThinking(undefined);requestAnimationFrame(()=>first.current?.focus()) }
  return <div role="group" aria-label={t('Allow this call?')} className="warning rounded-lg p-3 space-y-2">
    <p>{t('{model} wants to use {tool} of {server}. It gets exactly this:',{model,tool:call.tool,server:call.server.name})}</p>
    <pre className="max-h-64 overflow-auto"><code>{JSON.stringify(call.input,null,2)}</code></pre>
    {call.description && <p className="muted break-words">{call.description}</p>}
    {!!call.personal?.length&&<p>{t('Private mode covers this for a model, but the tool needs it as it is: {kinds}. So Solum asks each time, also when you let the tool run without asking.',{kinds:call.personal.map(kind=>t(HIDDEN_KINDS[kind])).join(', ')})}</p>}
    <p>{t(call.readOnly?'The server says that it changes nothing. Solum cannot check that.':'It may change something. This cannot be undone by Solum.')}{call.readOnly&&call.outside&&' '+t('It also says that the tool reaches outside.')}</p>
    {call.doubt && <p>{t(DOUBTS[call.doubt])}</p>}
    {sure ? <div role="group" aria-labelledby={'always-'+call.id} className="space-y-2" onKeyDown={event=>{ if (event.key==='Escape') { event.stopPropagation();back() } }}>
      <h4 id={'always-'+call.id} ref={warning} tabIndex={-1}>{t('Always allow {tool} of {server}?',{tool:call.tool,server:call.server.name})}</h4>
      <p>{t(!acts?'From then on, Solum uses it in every message without showing you the call first. What it gets goes to its server. Solum still asks once a tool of another server has answered.'
        :call.to?'From then on, Solum uses it in every message without showing you the call first. You choose whether only for calls that go to nobody but {to}, or for all, whoever gets them. It can send, change or delete something, and nobody can take that back.'
        :'From then on, Solum uses it in every message without showing you the call first, whatever it is given. Solum cannot tell who gets it, so it can also send to anybody. It can send, change or delete something, and nobody can take that back.',{to})}</p>
      {acts && <p>{t('Solum still asks when a call does not fit what you have just written, or when it cannot find that out, and always in a meeting. To find it out, the model gets one more short request before each such call.')}</p>}
      <p className="muted">{t('This is only for this tool of this server as it is described now. When the server says something else about it, it is off. You can take it back in Security.')}</p>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={back}>{t('Back')}</button>
        {acts&&call.to ? <><button type="button" className="btn primary wrap-anywhere" disabled={busy} onClick={()=>decide('always-to')}>{t('Always to {to}',{to})}</button>
          <button type="button" className="btn danger" disabled={busy} onClick={()=>decide('always')}>{t('Always, to anybody')}</button></>
          : <button type="button" className={acts?'btn danger':'btn primary'} disabled={busy} onClick={()=>decide('always')}>{t('Allow it always')}</button>}</div>
    </div> : <div className="actions"><button type="button" className="btn" disabled={busy} onClick={()=>decide(false)}>{t('Do not allow')}</button>
      {!call.doubt && <button ref={first} type="button" className="btn" disabled={busy} onClick={()=>setThinking(call.id)}>{t('Always allow this tool…')}</button>}
      <button type="button" className="btn primary" disabled={busy} onClick={()=>decide(true)}>{t('Allow once')}</button></div>}
  </div>
}

const OUTCOMES = {answered:'Answered',failed:'Failed. It may have changed something all the same.',declined:'You did not allow it.',unused:'Not used'} as const

export function ToolsUsed({steps,prominentWarnings=false}:{steps:ToolStep[];prominentWarnings?:boolean}) {
  const {t} = useI18n()
  return <Disclosure title={t('Tools used ({count})',{count:steps.length})}>
    {steps.map((step,index)=><div key={index} className="mt-2 space-y-1"><p><strong>{step.server}: {step.tool}</strong> · {t(prominentWarnings&&step.outcome==='failed'?'Failed':OUTCOMES[step.outcome])}</p>
      {!!Object.keys(step.input).length && <pre className="max-h-40 overflow-auto">{linesOf(step.input)}</pre>}
      {step.text && <pre className="muted max-h-40 overflow-auto">{step.text}</pre>}
      {!prominentWarnings&&step.takenBack && <p className="muted">{t('You took the permission back while it ran, so Solum stopped it.')}</p>}
      {!prominentWarnings&&step.withheld && <p className="muted">{t('This has words that you have excluded, so no model got it.')}</p>}</div>)}
  </Disclosure>
}
