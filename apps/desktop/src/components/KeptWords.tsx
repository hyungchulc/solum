import { useEffect, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { keptWords } from '../faults'
import { useI18n } from '../i18n'
import { CopyText } from './ui'

/** What was being written in a part that failed. It stays until somebody closes it, also when the part works again. */
export function KeptWords({ workspace, session }: { workspace: string; session?: string }) {
  const { t } = useI18n()
  const kept = useSyncExternalStore(keptWords.subscribe, keptWords.get)
  useEffect(() => { keptWords.showing(workspace, session) }, [workspace, session])
  const words = kept.filter(item => item.workspace === workspace && (!item.session || item.session === session))
  if (!words.length) return null
  return <div className="refresh-notice" role="status">
    <div className="flex-1 min-w-0"><p>{t('What you were writing when something went wrong:')}</p>
      <div className="max-h-40 overflow-auto">{words.map(({ text }) => <CopyText key={text} words text={text}/>)}</div></div>
    <button type="button" className="icon" aria-label={t('Close')} title={t('Close')} onClick={keptWords.clear}><X/></button>
  </div>
}
