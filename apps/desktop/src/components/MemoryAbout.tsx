import type { MemoryAbout as About } from '../../../../packages/core/src/types'
import { useI18n } from '../i18n'

/** What a memory can do and where things stay, before somebody chooses it. What is not known stands there as not known. */
export function MemoryAbout({ about, label }: { about?: About; label: string }) {
  const { t } = useI18n()
  if (!about) return <p className="muted">{t('It is not loaded, so what it can do is not known now.')}</p>
  const { search, pages, links, copy, keeps, outside } = about
  const claims = typeof keeps === 'object' || typeof outside === 'object'
  return <div className="space-y-1">
    <ul className="list-disc pl-5" aria-label={label}>
      <li>{search === 'solum' ? t('Search: by Solum, as you set it.') : search === 'own' ? t('Search: its own. The search settings of Solum do not count there.') : t('Search: known once it runs. Without one of its own, Solum searches it.')}</li>
      <li>{pages === 'edit' ? t('Pages: you can read and change them here. What agents propose waits for your yes.') : t('Pages: Solum only reads them. Its own agents write there.')}</li>
      <li>{links ? t('Links: they lead from page to page, and back.') : t('Links: Solum does not show where they lead.')}</li>
      <li>{copy ? t('Copies: its pages can go to another memory, and into an export.') : t('Copies: its pages cannot be copied out from here.')}</li>
      <li className="break-words">{keeps === 'until-changed' ? t('How long: a page stays until somebody changes or deletes it.') : keeps === 'own-rules' ? t('How long: its own rules decide that.')
        : keeps === 'unknown' ? t('How long: not known.') : t('How long, in its own words: {text}', { text: keeps.says })}</li>
      <li className="break-words">{outside === 'nothing' ? t('This computer: Solum sends nothing of it anywhere. Another program that syncs its folder can.') : outside === 'unknown' ? t('This computer: whether something leaves it is not known.')
        : outside.says ? t('What leaves this computer, in its own words: {text}', { text: outside.says }) : t('This computer: nothing leaves it, in its own words.')}</li>
    </ul>
    {claims && <p className="muted">{t('Solum has not checked what a plugin says of itself.')}</p>}
  </div>
}
