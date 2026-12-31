import type { ConnectedCitation, ConnectedPlace } from '../../../../packages/core/src/models/chatTools'
import { formatMoment, useI18n, type MessageKey } from '../i18n'

export const CONNECTED_PLACES = { gmail: 'Mail in Gmail', google_calendar: 'Google Calendar', google_drive: 'Picked files of Google Drive', apple_mail: 'Apple Mail', apple_notes: 'Apple Notes', apple_contacts: 'Apple Contacts', plugin: 'A plugin' } as const satisfies Record<ConnectedPlace, MessageKey>
const HOSTS = new Set(['mail.google.com', 'calendar.google.com', 'docs.google.com', 'drive.google.com'])
/** An answer is kept for long, and only these addresses are ever made for one. That of a plugin was held to the servers that the user has said yes to, and says itself where it leads. */
const linkOf = (link?: string, plugin = false) => link && URL.canParse(link) && new URL(link).protocol === 'https:' && (plugin || HOSTS.has(new URL(link).hostname)) ? link : undefined

/** What a connected service or app gave for an answer: what it is called there, and where to find it. Its text was not kept. */
export function ConnectedSources({ sources }: { sources: readonly ConnectedCitation[] }) {
  const { t, locale } = useI18n()
  if (!sources.length) return null
  return <section className="mt-3 border-t pt-2 space-y-1">
    <h4>{t('From connected services and apps ({count})', { count: sources.length })}</h4>
    <p className="muted">{t('Solum gave these to the model and kept only their names here, not their text.')}</p>
    <ul className="divide-y">{sources.map(({ label, place, plugin, title, at, account, link, cited }) => <li key={label} data-chat-citation={label} tabIndex={-1} className="py-2 break-words">
      <strong>{label} {title}</strong>
      {place === 'plugin' ? linkOf(link, true) && <a className="underline break-all ms-2" href={link} target="_blank" rel="noopener noreferrer">{new URL(link!).hostname}</a> : linkOf(link) && <a className="chat-citation ms-2" href={linkOf(link)} target="_blank" rel="noreferrer">{t(place === 'google_calendar' ? 'Open that day' : 'Open at Google')}</a>}
      <p className="muted">{[plugin ? t('Plugin: {name}', { name: plugin }) : t(CONNECTED_PLACES[place]), account, at && formatMoment(locale, at), cited && t('Cited by the model')].filter(Boolean).join(' · ')}</p>
    </li>)}</ul>
  </section>
}
