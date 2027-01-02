import type { MemoryPageList, MemoryProposal, MemorySearchHit } from '../api'
import { PROGRAM_NAMES } from '../../../../packages/core/src/models/programNames'
import type { useI18n, MessageKey } from '../i18n'

type Translate = ReturnType<typeof useI18n>['t']
type Page = Pick<MemoryPageList['pages'][number],'path'|'layer'>

export const layers = {'xltm':'Lasting','ltm':'Long term','mtm':'Medium term','stm':'Short term','daily':'Daily','wiki':'Wiki'} satisfies Record<MemorySearchHit['layer'],MessageKey>
/** From what stays the longest to the notes of a day. */
export const forestLayers = ['xltm','ltm','mtm','stm','daily'] as const

/** What the pages are sorted by: the layers of a Memory Forest, and the folders of another memory. A page beside them is in none. */
export const groupOf = ({path,layer}:Page,forest:boolean) => forest?layer:path.includes('/')?path.slice(0,path.indexOf('/')):''
export const groupName = (group:string,forest:boolean,t:Translate) => forest?t(layers[group as keyof typeof layers]):group==='mem0'?'Mem0':group

/** With fewer pages than this, everybody sees all of them at once. So there is nothing to filter or to explain. */
export const FEW_PAGES = 5

/** What programs call themselves when they come in. */
const PROGRAMS = new Map<string,string>(Object.entries({...PROGRAM_NAMES,solum:'Solum','claude-code':PROGRAM_NAMES.claude,'codex-mcp-client':PROGRAM_NAMES.codex}))
/** Any other agent has the name that it gave itself. */
export const agentName = (name:string) => PROGRAMS.get(name)??name

/** Nobody is '', the user is '@user', which no agent can be, and Solum's own work goes by what it was. */
const AUTHORS = new Map<string,MessageKey>([['','Unknown author'],['@user','You'],['solum-local','Nightly highlights'],['agent-history','Earlier conversations'],['reprise_migration','Screen captures']])
export const authorName = (author:string,t:Translate) => { const known = AUTHORS.get(author); return known?t(known):agentName(author) }
export const authorNames = (authors:string[]|undefined,t:Translate) => [...new Set((authors?.length ? authors : ['']).map(author=>authorName(author,t)))].join(', ')

/** What somebody wants to do with a page, in one sentence. */
export const wishes = {add:'{name} wants to add to “{page}”',change:'{name} wants to change “{page}”',new:'{name} wants to write a new page, “{page}”'} satisfies Record<string,MessageKey>

/** The chat, the nightly summary, and what was made of earlier conversations and imported notes. */
const OWN = ['solum','solum-local','agent-history','markdown-import']
type Sender = Pick<MemoryProposal,'agent'|'authorModel'>
/** Who wants it: an agent by the name that it gave, Solum's own work by that of the assistant, and '' when nobody said. */
export function askedBy({agent,authorModel}:Sender,assistant:string):string {
  const name = agent||(authorModel==='unknown'?'':authorModel)
  return OWN.includes(name)?assistant:agentName(name)
}
/** The names that were given, as they are, for somebody who wants to know more. */
export const sentBy = ({agent,authorModel}:Sender) => [agent,authorModel].filter(name=>name&&name!=='unknown'&&!OWN.includes(name))
