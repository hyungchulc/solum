import { expect, it } from 'vitest'
import { inEnglish, type SolumText } from '../../../packages/core/src/texts'
import { clockText, failureText, lastFailure, summaryText } from './runText'

const folder: SolumText = { key: 'Choose a folder for backups first.' }, summary = inEnglish(folder)

it('says why a job failed in the language of the app, where Solum wrote it', () => {
  expect(failureText({ summary, problems: [folder] }, 'ko')).toBe('먼저 백업 폴더를 정해 주세요.')
  expect(failureText({ summary, problems: [folder] }, 'en')).toBe(summary)
  expect(lastFailure({ lastSummary: summary, lastProblems: [folder] }, 'ko')).toBe('먼저 백업 폴더를 정해 주세요.')
  // The words of a program stay as they came, also when they are those of Solum by chance. What Solum always says itself comes after them.
  const cut = 'Solum was stopped in the middle of this run.'
  expect(failureText({ summary: `EIO: made up\n${summary}\n${cut}`, problems: ['EIO: made up', folder] }, 'ko')).toMatch(/^EIO: made up\n먼저 백업 폴더를 정해 주세요\.\n[^a-z]*Solum[^a-z]*$/)
  expect(failureText({ summary: cut, problems: [cut] }, 'ko')).toBe(cut)
  expect(failureText({ summary: cut, problems: [] }, 'ko')).not.toBe(cut)
})

it('says a silent run found nothing new in the language of the app', () => {
  expect(summaryText({ status: 'ok', jobType: 'own', summary: 'Nothing new' }, 'en')).toBe('Nothing new')
  expect(summaryText({ status: 'ok', jobType: 'own', summary: 'Nothing new' }, 'ko')).toBe('새 내용이 없습니다.')
  expect(summaryText({ status: 'ok', jobType: 'own', summary: 'Nothing new' }, 'ja')).toBe('新しい内容はありません')
})

it('leaves what it cannot be sure of as it is', () => {
  // From before Solum kept the keys, and words that do not fit them.
  expect(summaryText({ status: 'error', jobType: 'backup', summary }, 'ko')).toBe(summary)
  expect(failureText({ summary: 'Something else', problems: [folder] }, 'ko')).toBe('Something else')
  expect(failureText({ summary: 'From a later version', problems: [{ key: 'From a later version' } as unknown as SolumText] }, 'ko')).toBe('From a later version')
})

it('writes how long something takes as a clock does', () => {
  expect([0, 999, 24_400, 725_000, 3_729_000, -5].map(clockText)).toEqual(['0:00', '0:00', '0:24', '12:05', '1:02:09', '0:00'])
})
