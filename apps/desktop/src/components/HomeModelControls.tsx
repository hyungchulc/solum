import {useEffect,useState} from 'react'
import {Zap} from 'lucide-react'
import type {Bootstrap,Effort} from '../api'
import {useI18n} from '../i18n'
import {isChoosing} from '../../../../packages/core/src/settings/settings'
import {EffortPicker} from './ModelPicker'
import {EFFORT_NAMES,effortsFor,hasModelSelection,isLanguageModel} from '../modelChoice'
import {OPENCODE_TERMS_VERSION} from '../../../../packages/core/src/models/openCodeTerms'
import {LearnConsentDialog,needsLearnConsent,type LearnAnswer,type LearnChoice} from './LearnConsent'
import {errorMessage} from './ui'
import {MarkOfModel} from './ProgramBrand'
import {ModelOptionGroups,pickerModelName} from './ModelOptionGroups'

// Named variants are explicitly reported by the daemon. A provider ID or an
// Ollama tag is not itself evidence of other versions or a Fast capability.
type Choice=Bootstrap['models'][number]&{provider?:string;serviceTier?:'fast'}
const variant=(item:Choice)=>!!item.provider&&item.provider!==item.id&&!!item.model
const named=(models:readonly Choice[],provider:string)=>models.filter(item=>variant(item)&&item.provider===provider)
// AGY encodes reasoning in its actual listed model slug, unlike CLI providers
// with an independent effort argument. A family is a UI projection of at least
// two exact listed peers; never manufacture a slug or a Fast tier.
const AGY_LEVELS=['none','low','medium','high','xhigh','max'] as const
type AgyLevel=typeof AGY_LEVELS[number]
type AgyPeer={choice:Choice;level:AgyLevel}
type AgyFamily={name:string;peers:AgyPeer[];representative:Choice}
const agyVariant=(item:Choice)=>{
  if(item.provider!=='agy'||item.serviceTier||!item.model)return
  const suffix=item.model.match(/^(.+)-(none|low|medium|high|xhigh|max)$/)
  if(suffix&&item.id==='agy/'+item.model)return {family:suffix[1],level:suffix[2] as AgyLevel}
}
function agyFamilies(options:readonly Choice[]):AgyFamily[] {
  const grouped=new Map<string,AgyPeer[]>()
  for(const choice of options){
    const parsed=agyVariant(choice)
    if(!parsed)continue
    const peers=grouped.get(parsed.family)??[]
    peers.push({choice,level:parsed.level})
    grouped.set(parsed.family,peers)
  }
  return [...grouped].flatMap(([family,peers])=>{
    if(peers.length<2||new Set(peers.map(p=>p.level)).size!==peers.length)return []
    peers.sort((a,b)=>AGY_LEVELS.indexOf(a.level)-AGY_LEVELS.indexOf(b.level))
    const names=peers.map(({choice,level})=>choice.name.replace(new RegExp(String.raw`(?:[\s_-]+|\s*\()`+level+String.raw`\)?$`,'i'),'').trim())
    const name=names[0]&&names.every(name=>name===names[0])?names[0]:family
    const representative=peers.find(p=>p.choice.available&&p.level==='medium')?.choice??peers.find(p=>p.choice.available)?.choice??peers[0].choice
    return [{name,peers,representative}]
  })
}
export function providerOfChoice(models:readonly Choice[],id:string):string {
  return models.find(item=>item.id===id)?.provider??id
}
export function availabilityOfChoice(models:readonly Choice[],id:string):boolean {
  return models.some(item=>item.id===id&&item.available&&(isChoosing(id)||isLanguageModel(item)))
}

/** Both Home surfaces use the exact same draft selection. Menus only project
 * daemon choices; the selected ID is sent unchanged through existing CAS. */
export function HomeModelControls({models,picked,defaultModel,effort,disabled,change,learn,setting,needsConsentInHome}:{
  models:Bootstrap['models'];picked:string;defaultModel:string;effort?:Effort;disabled:boolean;
  change:(selection:{modelId?:string;effort?:Effort})=>void
  /** When given, picking a model whose terms say that what is sent to it may learn asks first, unless a yes to the current terms is on record. */
  learn?:LearnChoice
  /** In Settings it holds the default itself. How long to think has a setting of its own there, for every model. */
  setting?:{id:string;label:string}
  /** The native overlay cannot collect OpenCode consent. It keeps the option visible with that warning. */
  needsConsentInHome?:(id:string)=>boolean
}) {
  const {t}=useI18n()
  const [asking,setAsking]=useState<{choice:Choice;next:string}>(), [problem,setProblem]=useState('')
  // A yes that was just kept here, so this picker asks nothing more before the workspace is read again.
  const [kept,setKept]=useState<readonly string[]>([])
  const consent=()=>({...learn?.consent,...Object.fromEntries(kept.map(id=>[id,OPENCODE_TERMS_VERSION]))})
  const choices:Choice[]=models
  const id=picked||defaultModel
  const selected=choices.find(c=>c.id===id)
  const provider=providerOfChoice(choices,id)
  const providers=choices.filter(c=>!variant(c)&&!c.account&&isLanguageModel(c)&&(c.available||c.id===provider))
  const routes=setting?[]:choices.filter(c=>isChoosing(c.id))
  const unselected=!hasModelSelection(id)
  const choicesOfProvider=[...providers,...routes]
  const showsDefault=!setting&&hasModelSelection(defaultModel)
  const followingDefault=showsDefault&&!picked
  const availableToPick=(item:Choice)=>item.available&&!needsConsentInHome?.(item.id)
  const defaultChoice=choices.find(item=>item.id===defaultModel)
  const defaultAvailable=!!defaultChoice&&availableToPick(defaultChoice)
  const options=named(choices,provider)
  const standard=options.filter(c=>c.serviceTier!=='fast')
  const families=agyFamilies(standard)
  const familyFor=(id:string)=>families.find(family=>family.peers.some(peer=>peer.choice.id===id))
  const selectedFamily=familyFor(id)
  const selectedLevel=selectedFamily?.peers.find(peer=>peer.choice.id===id)?.level
  const versions=standard.filter(item=>{const family=familyFor(item.id);return !family||family.representative.id===item.id})
  const sameModel=(a:Choice,b:Choice)=>a.provider===b.provider&&a.model===b.model
  const base=selected?.serviceTier==='fast'?standard.find(c=>sameModel(c,selected)):selected&&variant(selected)?selected:undefined
  const fast=base&&options.find(c=>c.serviceTier==='fast'&&sameModel(c,base)&&c.available)
  const fastOn=selected?.serviceTier==='fast'
  const fastPeer=fastOn?base:fast
  const fastHint=!fastPeer&&options.some(item=>item.serviceTier==='fast'&&item.available)?t('Fast mode appears here when you choose a version that has it.'):undefined
  const [confirmation,setConfirmation]=useState<{from:string;to:string}>()
  useEffect(()=>{if(confirmation&&(confirmation.from!==id||confirmation.to!==fast?.id||disabled))setConfirmation(undefined)},[confirmation,id,fast?.id,disabled])
  function applyChoice(next:string) {
    setConfirmation(undefined)
    const supported=choices.some(item=>item.id===(next||defaultModel)&&item.provider==='agy'&&variant(item))?[]:effortsFor(models,next||defaultModel)
    change({modelId:next||undefined,effort:effort&&supported.includes(effort)?effort:undefined})
  }
  function choose(next:string) {
    const target=next||defaultModel
    if(!learn||!needsLearnConsent(models,consent(),target)){applyChoice(next);return}
    setProblem('');setAsking({choice:models.find(item=>item.id===target)!,next})
  }
  const answer=async(how:LearnAnswer)=>{
    const pending=asking!
    if(how==='cancel'||!learn){setAsking(undefined);return}
    try{
      if(how==='once') await learn.allowOnce(pending.choice.id)
      else { await learn.remember(pending.choice.id); setKept(list=>list.includes(pending.choice.id)?list:[...list,pending.choice.id]) }
      setAsking(undefined);applyChoice(pending.next)
    }catch(failure){setProblem(errorMessage(failure))}
  }
  function chooseVersion(next:string) {
    if(!next){choose(provider);return}
    const family=familyFor(next)
    if(family){
      const peer=family.peers.find(p=>p.level===selectedLevel&&p.choice.available)
      choose((peer?.choice??family.representative).id)
    }else if(versions.some(item=>item.id===next&&item.available))choose(next)
  }
  const canVersion=!!selected&&selected.kind==='cli'&&(variant(selected)||options.length>0)
  const defaultName=defaultChoice?pickerModelName(defaultChoice,t):defaultModel
  const pickerValue=unselected?'__no_ai__':followingDefault?'':provider
  return <>
  <div className="home-model-controls" role="group" aria-label={setting?.label??t('Answer model')}>
    {!unselected&&<span className="program-picker-mark"><MarkOfModel id={provider} name={selected?.name} size={16}/></span>}
    <select className="field model-picker home-model-provider" id={setting?.id} aria-label={setting?.label??t('Chat model')} title={followingDefault?defaultName:t('Provider')} value={pickerValue} disabled={disabled} onChange={event=>{
      const next=event.target.value
      if(next===''?showsDefault&&defaultAvailable:choicesOfProvider.some(item=>item.id===next&&availableToPick(item)))choose(next)
    }}>
      {showsDefault&&<option value="" disabled={!defaultAvailable}>{followingDefault?defaultName+' · '+t('Default'):t('Use settings default')}{defaultAvailable?'':' · '+t('Unavailable')}</option>}
      {unselected&&<option value="__no_ai__" disabled>{t(setting?'Choose a model':'No model')}</option>}
      {!unselected&&!followingDefault&&!choicesOfProvider.some(item=>item.id===provider)&&<option value={provider} disabled>{selected?pickerModelName(selected,t):provider} · {t('Unavailable')}</option>}
      <ModelOptionGroups models={choicesOfProvider} available={availableToPick}/>
    </select>
    {canVersion&&<select key={"version:"+provider} className="field model-picker home-model-version" aria-label={t('Model version')} title={[selectedFamily?.name??base?.name??selected?.name,fastHint].filter(Boolean).join('\n')} aria-description={fastHint} value={selectedFamily?.representative.id??base?.id??(selected&&variant(selected)?selected.id:'')} disabled={disabled||(!standard.length&&!base)}
      onChange={event=>{const next=event.target.value;if(!next||versions.some(item=>item.id===next&&item.available))chooseVersion(next)}}>
      <option value="">{t('Provider chooses model')}</option>
      {!base&&selected&&variant(selected)&&<option value={selected.id} disabled>{selected.name} · {t('Unavailable')}</option>}
      {versions.map(option=><option key={option.id} value={option.id} disabled={!option.available}>{familyFor(option.id)?.name??option.name}{option.available?'':' · '+t('Unavailable')}</option>)}
    </select>}
    {selectedFamily?<select key={"agy-thinking:"+selectedFamily.representative.id} className="field model-picker" aria-label={t('Thinking')} value={id} disabled={disabled}
      onChange={event=>{if(selectedFamily.peers.some(peer=>peer.choice.id===event.target.value&&peer.choice.available))choose(event.target.value)}}>
      {selectedFamily.peers.map(({choice,level})=><option key={choice.id} value={choice.id} disabled={!choice.available}>{t('Thinking: {level}',{level:t(level==='none'?'None':EFFORT_NAMES[level])})}{choice.available?'':' · '+t('Unavailable')}</option>)}
    </select>:!setting&&<EffortPicker key={"effort:"+id} models={models} modelId={id} picked={effort??''} disabled={disabled} onChange={next=>change({modelId:picked||undefined,effort:next||undefined})}/>}
    {selected?.available&&fastPeer&&fastPeer.available&&<button type="button" className="btn home-fast-mode" aria-label={t('Fast mode')} aria-pressed={!!fastOn} title={t(fastOn?'Fast mode is on':'Fast mode')} disabled={disabled}
      onClick={()=>{if(fastOn)choose(fastPeer.id);else setConfirmation({from:id,to:fastPeer.id})}}><Zap fill={fastOn?'currentColor':'none'} aria-hidden="true"/><span>{t('Fast')}</span></button>}
    {confirmation&&confirmation.from===id&&confirmation.to===fast?.id&&!disabled&&<div className="home-fast-confirm" role="group" aria-label={t('Turn on Fast mode?')}>
      <p>{t('Fast mode may use your subscription limits faster. This keeps the same selected model.')}</p>
      <button type="button" className="btn" onClick={()=>setConfirmation(undefined)}>{t('Cancel')}</button>
      <button type="button" className="btn" onClick={()=>choose(confirmation.to)}>{t('Turn on Fast mode')}</button>
    </div>}
  </div>
  {asking&&<LearnConsentDialog model={asking.choice} error={problem||undefined} onChoose={how=>void answer(how)}/>}
  </>
}
