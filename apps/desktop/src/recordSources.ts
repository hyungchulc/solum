import type { OneDbRecord } from './api'
import { madeBy, type RecordMaker } from '../../../packages/core/src/db/recordViews'
import type { MessageKey } from './i18n'

export const sourceNames = {
  you: 'You', chat: 'Proposed in Home', device: 'Your phone or another device', calendar: 'Calendar', agent: 'Agent over MCP', plugin: 'App plugin', screen: 'Capture of the screen', import: 'Import', example: 'Example', other: 'Another source',
} as const satisfies Record<RecordMaker, MessageKey>

/** Such as "Calendar · Work". The name is what the calendar, the plugin or the agent calls itself. */
export function sourceText(record: OneDbRecord, t: (key: MessageKey) => string): string {
  const { source, name } = madeBy(record)
  return t(sourceNames[source]) + (name ? ' · ' + name : '')
}
