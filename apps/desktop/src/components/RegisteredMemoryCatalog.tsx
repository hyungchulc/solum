import { BookOpen, Plug, Trees } from 'lucide-react'
import type { Bootstrap } from '../api'
import { useI18n } from '../i18n'
import { MemoryAbout } from './MemoryAbout'
import { Disclosure, StatusPill, memoryNames } from './ui'

type CatalogProps = Pick<Bootstrap,'memoryStatuses'|'activeMemorySystem'>

/** Display the daemon's existing registry. Merely opening the catalog never discovers,
 * installs, reloads, activates or sends anything to a memory backend. */
export function RegisteredMemoryCatalog({memoryStatuses,activeMemorySystem}:CatalogProps) {
  const {t} = useI18n()
  return <section className="space-y-3" aria-label={t('Registered memory systems')}>
    <h2>{t('Registered memory systems')}</h2>
    <p className="muted">{t('Only memory systems already registered in this workspace are listed.')}</p>
    <div className="card divide-y">
      {memoryStatuses.map(status=>{
        const {kind,name,readOnly,problem,unavailableDir} = status
        const custom = kind.startsWith('custom:')
        const unavailable = problem!==undefined || unavailableDir!==undefined
        const label = name || memoryNames[kind]
        const Icon = custom ? Plug : kind==='memory-forest' ? Trees : BookOpen
        return <article key={kind} aria-label={label} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
          <Icon className="text-accent shrink-0"/>
          <div className="min-w-0 flex-1 break-words">
            <h3>{label}</h3>
            {custom && label!==kind.slice('custom:'.length) && <p className="muted break-all">{kind.slice('custom:'.length)}</p>}
          </div>
          {custom && <span className="chip">{t('Custom')}</span>}
          {kind===activeMemorySystem && <span className="chip">{t('Active memory')}</span>}
          {readOnly && <span className="chip">{t('Read only')}</span>}
          <StatusPill tone={unavailable?'warning':'neutral'}>{t(unavailable?'Unavailable':'Available')}</StatusPill>
          <div className="basis-full"><Disclosure title={t('What {name} can do',{name:label})}><MemoryAbout about={status.about} label={t('What {name} can do',{name:label})}/></Disclosure></div>
        </article>
      })}
      {!memoryStatuses.length && <p className="muted">{t('No registered memory systems were reported.')}</p>}
    </div>
    <p className="muted">{t('To add your own memory system, open Settings, Memory, then Memory folders, plugins and migration, and choose Add another memory. Only run plugins you trust.')}</p>
  </section>
}
