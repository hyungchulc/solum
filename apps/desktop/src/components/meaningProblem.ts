import type { MeaningProblem } from '../../../../packages/core/src/memory/meaningOptions'
import type { MessageKey } from '../i18n'

/** One line under a search or in the settings that says why the search by meaning answered by words only. */
export const MEANING_PROBLEMS: Record<MeaningProblem, MessageKey> = {
  off: 'Search by meaning with OpenAI waits for your agreement.',
  'not-agreed': 'Search by meaning with OpenAI waits for your agreement.',
  'no-key': 'There is no OpenAI API key. Add one under Models in the settings.',
  'key-failed': 'The OpenAI key was not accepted, so this search went by words.',
  offline: 'OpenAI could not be reached, so this search went by words.',
  budget: 'The monthly budget is used up, so nothing goes to OpenAI for the search by meaning.',
  incognito: 'Solum is incognito, so nothing goes to OpenAI for the search by meaning.',
  private: 'Private mode keeps this on the computer, so nothing goes to OpenAI for the search by meaning.',
  preparing: 'The index is being prepared, so this search went by words.',
  excluded: 'The search has words you exclude, so it stayed on this computer.',
  stopped: 'The search by meaning was stopped.',
  error: 'OpenAI did not answer as it should, so this search went by words.',
}
