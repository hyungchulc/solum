import {homeProblem} from '../../../packages/core/src/db/homeProblem'
import type {SolumText} from '../../../packages/core/src/texts'
import {translate,type SupportedLocale} from './i18n'
import {inLocale} from './i18n/said'
import {errorMessage} from './components/ui'

/** Old queue entries can be ordinary notices without keys, or whole program diagnostics. */
export function homeReason(reason:string|SolumText|undefined,locale:SupportedLocale) {
  if(!reason)return ''
  if(typeof reason==='string'&&reason.length<=160&&!/[\r\n\\/:@=]|--|\b(?:stderr|stdout|CLI|usage|login|signed in|authentication|token|secret|password)\b/i.test(reason))return reason
  const safe=homeProblem(reason)
  return inLocale(safe,locale)??translate(locale,'It returned no answer.')
}

/** 502 can predate structured errors, including nested stderr from a failed Auto choice. */
export function homeError(problem:unknown,locale:SupportedLocale) {
  const failed=problem as {status?:number;text?:SolumText}
  if(failed?.status!==502)return errorMessage(problem)
  return homeReason(homeProblem(failed.text??(problem instanceof Error?problem.message:String(problem))),locale)
}
