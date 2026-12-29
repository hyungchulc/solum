import type { MemorySearchHit } from '../api'
import type { MessageKey } from '../i18n'

export const layers = {'xltm':'Lasting','ltm':'Long term','mtm':'Medium term','stm':'Short term','daily':'Daily','wiki':'Wiki'} satisfies Record<MemorySearchHit['layer'],MessageKey>
