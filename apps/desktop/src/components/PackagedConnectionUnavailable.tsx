import { Mark } from './ui'
import { useI18n } from '../i18n'

/** Do not mount workspace components (including quick capture) in an unbound packaged window. */
export function PackagedConnectionUnavailable() {
  const { t } = useI18n()
  return <main className="loading-screen">
    <Mark width={40}/>
    <h1>{t('Packaged workspace connection unavailable')}</h1>
    <p role="alert">{t('This build cannot verify its local daemon. Solum did not start it or connect to an unverified service.')}</p>
    <p className="muted">{t('The workspace has not been opened by this app. An authenticated native connection is required before packaged use.')}</p>
  </main>
}
