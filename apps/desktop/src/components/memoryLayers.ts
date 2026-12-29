import type { MemorySearchHit } from '../api'
import type { useI18n, MessageKey } from '../i18n'

type Translate = ReturnType<typeof useI18n>['t']

export const layers = {'xltm':'Lasting','ltm':'Long term','mtm':'Medium term','stm':'Short term','daily':'Daily','wiki':'Wiki'} satisfies Record<MemorySearchHit['layer'],MessageKey>

/** An agent has the name that it gave itself. Nobody is '', and the user is '@user', which no agent can be. */
export const authorName = (author:string,t:Translate) => author==='' ? t('Unknown author') : author==='@user' ? t('You') : author==='solum-local' ? 'Solum' : author
export const authorNames = (authors:string[]|undefined,t:Translate) => (authors?.length ? authors : ['']).map(author=>authorName(author,t)).join(', ')
