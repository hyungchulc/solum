import type { AppleNotesStatus } from '../api'
import type { MessageKey } from '../i18n'
import type { StatusTone } from './ui'

/** How an app of macOS answered last, in words. */
export const appleStates: Record<AppleNotesStatus['state'], readonly [MessageKey, StatusTone]> = {
  'not-asked': ['Not asked yet', 'neutral'], allowed: ['Allowed', 'success'], refused: ['Not allowed', 'destructive'], 'no-answer': ['Did not answer', 'destructive'], unknown: ['Unknown', 'neutral'],
}
