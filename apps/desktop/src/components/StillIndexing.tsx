import { useI18n } from '../i18n'

/** After much has come in at once, a search answers from what is indexed by then. Nobody may take that for all there is. */
export function StillIndexing({count,again}:{count?:number;again?:()=>void}) {
  const {t} = useI18n()
  if (!count) return null
  return <p role="status" className="muted">{t('Solum is still going through new records ({count} left), so some can be missing here. Search again in a moment.',{count})}
    {again && <> <button type="button" className="btn" onClick={again}>{t('Search')}</button></>}</p>
}
