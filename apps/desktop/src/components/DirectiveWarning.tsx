import { useMemo } from 'react'
import { ShieldAlert } from 'lucide-react'
import { detectSuspiciousDirectives } from '../../../../packages/core/src/security/provenanceGate'
import { useI18n } from '../i18n'

const SHOWN=3, LENGTH=120

/** Points out text from elsewhere that reads like orders to an AI. Only a hint: text without it can hold orders too. */
export function DirectiveWarning({text}:{text:string}) {
  const {t}=useI18n()
  const matches=useMemo(()=>detectSuspiciousDirectives(text).matches,[text])
  if(!matches.length) return null
  return <div className="text-warning space-y-1" role="note"><p className="flex gap-2 items-start"><ShieldAlert size={16} className="shrink-0 mt-0.5"/>{t('Some of this text reads like orders to an AI. Solum treats it as content only. Read it before you use it.')}</p>
    <ul className="muted list-disc pl-9 break-words">{matches.slice(0,SHOWN).map(match=><li key={match}>{match.length>LENGTH?match.slice(0,LENGTH)+'…':match}</li>)}</ul></div>
}
