import { Mark } from './ui'
import { useI18n } from '../i18n'

/** Do not mount workspace components (including quick capture) in an unbound packaged window. */
export function PackagedConnectionUnavailable({starting=false,retry}:{starting?:boolean;retry?:()=>void}) {
  const { t } = useI18n()
  return <main className="loading-screen">
    <Mark width={40}/>
    <h1>{t(starting?'Connecting to the packaged daemon…':'Packaged workspace connection unavailable')}</h1>
    <p role={starting?'status':'alert'}>{t('Solum sends no workspace request until its native connection is verified.')}</p>
    {!starting&&retry&&<button className="btn primary" onClick={retry}>{t('Retry')}</button>}
  </main>
}
