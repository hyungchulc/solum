import type {QuotaRow,QuotaStatus} from '../../../packages/core/src/models/quotaStatus'
import {withoutAccount} from '../../../packages/core/src/models/accountIds'
import type {Bootstrap} from './api'
import {countedName} from './modelChoice'
import {LIMIT_NAMES} from '../../../packages/core/src/models/limits'
import {intlLocale,formatNumber,translate,type MessageKey,type SupportedLocale} from './i18n'

/** Keep the exact number for native progress semantics/a11y, while a compact
 * display never rounds a genuinely nonzero balance to zero or partial to full. */
export function quotaPercent(locale:SupportedLocale,percent:number) {
  const exact=new Intl.NumberFormat(intlLocale(locale),{maximumSignificantDigits:percent > 99.999999 ? 21 : 12,useGrouping:false}).format(percent)
  const text=translate(locale,'{percent}% left',{percent:exact})
  const compact=percent>0&&percent<1?translate(locale,'<1% left'):percent>99&&percent<100?translate(locale,'>99% left'):translate(locale,'{percent}% left',{percent:formatNumber(locale,Math.round(percent))})
  return {text,compact}
}

/** Group heading appears once; keep original provider bucket identity and
 * order known intervals inside that group without deriving missing windows. */
export function quotaGroups(rows:readonly QuotaRow[]) {
  const groups=new Map<string|undefined,QuotaRow[]>()
  for(const row of rows){const entries=groups.get(row.group)??[];entries.push(row);groups.set(row.group,entries)}
  const order=Object.keys(LIMIT_NAMES)
  const rank=(window?:string)=>{const index=order.indexOf(window??'');return index<0?order.length:index}
  return [...groups].map(([name,windows])=>({name,title:windows.find(row=>row.groupName)?.groupName,windows:[...windows].sort((a,b)=>rank(a.window)-rank(b.window))}))
}

const groupPrefix = 'Models within this group:'
/** `short` is the provider's own name for the group, or its first model where it has none. `full` is all that is in it. */
export function groupLabel(name:string,title?:string) {
  const full = name.startsWith(groupPrefix) ? name.slice(groupPrefix.length).trim() || name : name
  const parts = name.startsWith(groupPrefix) ? full.split(/,\s*/).filter(Boolean) : [full]
  const short = title ?? (parts.length > 1 ? parts[0] + ' +' + (parts.length - 1) : full)
  return { full, short }
}

/** Translate the provider's known explanatory prefix, never its dynamic model names
 * or the underlying bucket identity. Unknown provider descriptions stay verbatim. */
export function quotaGroupName(locale:SupportedLocale,name:string,title?:string):string {
  return title ? `${title}: ${groupLabel(name).full}` : name.startsWith(groupPrefix) ? translate(locale, groupPrefix)+name.slice(groupPrefix.length) : name
}

/** What stands where a number would. A limit that is used up is a number, so it is none of these. */
export const withoutQuota=(status?:QuotaStatus):MessageKey=>status?.signedIn===false?'Not signed in':status?.failed?'The check failed':'No quota reported'

/** The name that the program has everywhere, also when cursor-agent is Grok Build. An account of a program that
 * Solum asks nothing else is no model, so its name comes with its usage. */
export const quotaName=(models:Bootstrap['models'],id:string,status:QuotaStatus|undefined,t:(key:MessageKey,params?:Record<string,string|number>)=>string):string=>status?.name&&!models.some(model=>model.id===id)?`${countedName(models,withoutAccount(id),t)} (${status.name})`:countedName(models,id,t)
