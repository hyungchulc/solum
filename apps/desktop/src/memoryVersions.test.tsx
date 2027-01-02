// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { lineDiff } from '../../../packages/core/src/memory/lineDiff'
import { api, type MemoryAdapterStatus, type MemoryPage, type MemoryPageList, type PageVersion } from './api'
import { memoryDrafts } from './components/memoryDrafts'
import { MemoryPages } from './components/MemoryPages'
import { ChangedText } from './components/ui'
import { initializeI18n } from './i18n'

const path = '02-ltm/plan.md'
type Change = Partial<PageVersion>&{before:string|null;after:string|null}
/** A small solumd: the page, what happened to it, and the rule that nothing goes over a text that nobody has seen. */
let now: string|null, changes: Change[], versions: MemoryPageList['versions'], others: MemoryPageList['pages'], holds: string[]
const seenOf = (text: string|null) => text===null?null:'hash of '+text
const change = (after: string|null, extra: Partial<PageVersion> = {}) => { changes.push({ before: now, after, revision: 'r'+changes.length, at: '2098-05-14T10:00:00Z', action: 'changed', by: 'user', ...extra }); now = after }
const conflict = (text: string) => { throw Object.assign(new Error(text), { status: 409, page: { content: now, seen: seenOf(now) } }) }
const pageNow = (): MemoryPage => ({ instance: 'one', path, title: 'Plan', layer: 'ltm', content: now!, seen: seenOf(now)!, readOnly: false, listed: true, mayDelete: versions==='kept', links: [], backlinks: [], backlinkCount: 0 })
const plan = (one: boolean) => ({ instance: 'one', versions: changes.length, proposals: 2, pages: one?1:3, deletedPages: one?0:1, damagedLists: 0, otherFiles: 0, waiting: 1, oldest: '2098-05-01T10:00:00Z', digest: 'd1', setAside: ['before-restore-20300101-000000'] })

beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  now = null; changes = []; versions = 'kept'; others = []; holds = []
  change('# Plan\n\nMonday\n', { action: 'created' }); change('# Plan\n\nFriday\n', { by: 'agent', name: 'codex', approved: true })
  vi.spyOn(api, 'memoryPages').mockImplementation(async () => ({ instance: 'one', readOnly: versions==='elsewhere', listed: true, versions, dailyFolder: '05-daily', dailyNotes: [], pages: [...(now===null?[]:[{ path, title: 'Plan', layer: 'ltm' as const, updatedAt: '' }]), ...others] }))
  vi.spyOn(api, 'memoryPage').mockImplementation(async (_, asked) => { if (asked!==path) return { ...pageNow(), path: asked, title: 'Tea', content: '# Tea\n\nGreen.\n' }; if (now===null) throw Object.assign(new Error('Not found.'), { status: 404 }); return pageNow() })
  vi.spyOn(api, 'pageVersions').mockImplementation(async () => ({ instance: 'one', total: changes.length, versions: changes.map((one, i) => ({
    there: one.before!==null, isNow: one.after===now, sameAsNow: one.before===now, changedOutside: (changes[i+1]?.before??now)!==one.after, ...one } as PageVersion)).reverse() }))
  vi.spyOn(api, 'pageVersion').mockImplementation(async (_, __, revision) => { const one = changes.find(item => item.revision===revision)!; return { instance: 'one', path, revision, before: one.before, now, seen: seenOf(now), isNow: one.after===now, diff: lineDiff(one.before ?? '', one.after ?? '') } })
  vi.spyOn(api, 'putPageBack').mockImplementation(async ({ revision, seen }) => {
    const one = changes.find(item => item.revision===revision)!
    if (seen===undefined ? one.after!==now : seen!==seenOf(now)) conflict('Changed since.')
    change(one.before, { action: 'restored' }); return { path, revision: changes.at(-1)!.revision! }
  })
  vi.spyOn(api, 'deleteMemoryPage').mockImplementation(async ({ seen }) => { if (seen!==seenOf(now)) conflict('Changed. Nothing was deleted.'); change(null, { action: 'deleted' }); return { path, revision: changes.at(-1)!.revision! } })
  vi.spyOn(api, 'deletedMemoryPages').mockImplementation(async () => ({ instance: 'one', pages: now===null&&changes.length ? [{ path, title: 'Plan', at: '2098-05-14T10:00:00Z', by: 'user', revision: changes.at(-1)!.revision! }] : [] }))
  vi.spyOn(api, 'planForget').mockImplementation(async (_, one) => plan(one!==undefined))
  vi.spyOn(api, 'forgetPageVersions').mockImplementation(async ({ digest }) => { holds.push(digest); const count = changes.length; changes = []; return { versions: count, proposals: 2, filesLeft: 0 } })
})
afterEach(() => { cleanup(); memoryDrafts.clear(); vi.restoreAllMocks() })

const memory = (): MemoryAdapterStatus => ({ kind: 'memory-forest', rootDir: '/m', fileCount: 1, pendingProposals: 0, currentRevision: 'r', instance: 'one' })
/** Reading the workspace again gives the view another memory object, as in the app. */
async function open() {
  let view: ReturnType<typeof render>
  const requested = { path }, refresh = vi.fn(async () => { view.rerender(pages()) })
  const pages = () => <MemoryPages workspace="/a" memory={memory()} requested={requested} refresh={refresh} days={14} waiting={[]} assistant="Solum" warn/>
  view = render(pages())
  await screen.findByText(/Monday|Friday|Sunday/)
  return { ...view, refresh }
}
const article = () => screen.getByRole('article').textContent
const press = (name: string|RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const history = async () => { press('History'); return within(await screen.findByRole('list', { name: 'Changes of this page' })) }

it('puts a page back at once when nothing has changed it since, and takes that back', async () => {
  const { container } = await open()
  const list = await history()
  expect(list.getAllByRole('listitem').map(item => item.querySelector('p')!.textContent!.replace(/ · [^·]*$/, ''))).toEqual(['Changed · Codex, approved by you', 'Created · You'])
  fireEvent.click(list.getAllByRole('button', { name: 'What was different' })[0]!)
  const different = await screen.findByRole('group', { name: 'What was different' })
  expect([different.textContent, different.querySelector('del')!.textContent, different.querySelector('ins')!.textContent]).toEqual(['Monday\nFriday', 'Monday', 'Friday'])
  expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  fireEvent.click(list.getByRole('button', { name: 'Put back the text from before this' }))
  // The page is there again as it reads now.
  await screen.findByText('The page is as it was before that.')
  expect(article()).toContain('Monday')
  expect(api.putPageBack).toHaveBeenLastCalledWith({ instance: 'one', path, revision: 'r1' })
  press('Undo')
  await waitFor(() => expect(article()).toContain('Friday'))
  expect(changes.map(({ action }) => action)).toEqual(['created', 'changed', 'restored', 'restored'])
  expect((await history()).getAllByRole('listitem')).toHaveLength(4)
  press('Done')
  expect(article()).toContain('Friday')
})

it('shows what is different as it reads, and of a long text only what is next to it', () => {
  const long = (words: string) => Array.from({ length: 40 }, (_, i) => words + i).join(' '), page = (drink: string, more = '') => `# Plan\n\n${long('before')} ${drink} ${long('after')}\n\n## Later\n\n- [[Lisbon]] in **March**\n${more}\n${'\n'.repeat(6)}Last\n`
  const { container } = render(<ChangedText diff={lineDiff(page('tea'), page('coffee', '- Home in April\n').replace('Last', '**Last**'))}/>)
  const shown = [...container.querySelectorAll('p')].map(({ innerHTML }) => innerHTML)
  expect(shown[0]).toMatch(/^…before3\d .* before39 <del>tea<\/del><ins>coffee<\/ins> after0 .* after\d+…$/)
  expect(shown.slice(1)).toEqual(['Later\n• Lisbon in March', '<ins>• Home in April</ins>', '…', '<ins>**</ins>Last<ins>**</ins>'])
  cleanup()
  expect(render(<ChangedText diff={lineDiff('', '# Plan\n\nFriday\n')}/>).container.querySelector('p')!.innerHTML).toBe('Plan\nFriday')
})

it('shows both texts first when the page has changed since, also when that happens in between', async () => {
  await open()
  const list = await history()
  await waitFor(() => expect(list.getAllByRole('listitem')).toHaveLength(2))
  // An agent is faster than the press.
  change('# Plan\n\nSunday, says the agent\n', { by: 'agent', name: 'codex' })
  fireEvent.click(list.getByRole('button', { name: 'Put back the text from before this' }))
  const both = within(await screen.findByRole('group', { name: 'Look at both first' }))
  expect((await both.findByLabelText('The page now')).textContent).toContain('Sunday, says the agent')
  expect(both.getByLabelText('What comes back').textContent).toContain('Monday')
  expect(now).toContain('Sunday')
  change('# Plan\n\nSunday noon\n')
  fireEvent.click(both.getByRole('button', { name: 'Put this back' }))
  await both.findByRole('alert')
  expect(both.getByLabelText('The page now').textContent).toContain('Sunday noon')
  expect(now).toContain('Sunday noon')
  fireEvent.click(both.getByRole('button', { name: 'Put this back' }))
  await waitFor(() => expect(article()).toContain('Monday'))
  expect(api.putPageBack).toHaveBeenLastCalledWith({ instance: 'one', path, revision: 'r1', seen: seenOf('# Plan\n\nSunday noon\n') })
  expect(screen.queryByRole('group', { name: 'Look at both first' })).toBeNull()
})

it('undo from the message shows both texts, too, once somebody has changed the page again', async () => {
  await open()
  fireEvent.click((await history()).getByRole('button', { name: 'Put back the text from before this' }))
  await screen.findByRole('button', { name: 'Undo' })
  change('# Plan\n\nSunday\n')
  press('Undo')
  const both = within(await screen.findByRole('group', { name: 'Look at both first' }))
  expect((await both.findByLabelText('The page now')).textContent).toContain('Sunday')
  expect(both.getByLabelText('What comes back').textContent).toContain('Friday')
  fireEvent.click(both.getByRole('button', { name: 'Cancel' }))
  expect(now).toContain('Sunday')
})

it('deletes with one press, and brings the page back from the message and from the history', async () => {
  others = [{ path: '02-ltm/tea.md', title: 'Tea', layer: 'ltm' }]
  await open()
  press('Delete')
  await screen.findByText('“Plan” is deleted.')
  expect(api.deleteMemoryPage).toHaveBeenCalledExactlyOnceWith({ instance: 'one', path, seen: seenOf('# Plan\n\nFriday\n') })
  // The next page takes its place, and the second press of a double click is not meant for that.
  await screen.findByText('Green.')
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }), { detail: 2 })
  expect(api.deleteMemoryPage).toHaveBeenCalledOnce()
  press('Undo')
  await waitFor(() => expect(article()).toContain('Friday'))
  press('Delete')
  await screen.findByText('Green.')
  // The message goes with the next press, and what was deleted is still to be had.
  press('Tea')
  expect(screen.queryByText('“Plan” is deleted.')).toBeNull()
  press('History')
  const trash = within(await screen.findByRole('list', { name: 'Deleted pages' }))
  expect(trash.getByText('Plan')).toBeTruthy()
  fireEvent.click(trash.getByRole('button', { name: 'Restore Plan' }))
  await waitFor(() => expect(article()).toContain('Friday'))
})

it('reaches the deleted pages of a memory that has no others', async () => {
  change(null, { action: 'deleted' })
  render(<MemoryPages workspace="/a" memory={memory()} refresh={async () => {}} days={14} waiting={[]} assistant="Solum" warn/>)
  await screen.findByRole('heading', { name: 'Nothing is remembered yet' })
  fireEvent.click(await screen.findByRole('button', { name: 'Deleted pages' }))
  fireEvent.click(within(await screen.findByRole('list', { name: 'Deleted pages' })).getByRole('button', { name: 'Restore Plan' }))
  await waitFor(() => expect(article()).toContain('Friday'))
})

it('deletes only the text that was on the screen', async () => {
  await open()
  change('# Plan\n\nSunday\n')
  press('Delete')
  await screen.findByText('Changed. Nothing was deleted.')
  await waitFor(() => expect(article()).toContain('Sunday'))
  expect(now).toContain('Sunday')
})

it('shows no cleanup actions for an empty page history and an empty memory', async () => {
  changes = []
  vi.mocked(api.planForget).mockResolvedValue({ ...plan(false), versions: 0, proposals: 0, deletedPages: 0, pages: 0 })
  await open()
  expect(api.planForget).not.toHaveBeenCalled()
  press('History')
  await screen.findByText('No earlier versions.')
  await screen.findByText('No deleted pages.')
  expect(api.planForget).toHaveBeenCalledWith('one')
  expect(screen.queryByRole('button', { name: /Clear .*history|Delete permanently/ })).toBeNull()
  expect(api.forgetPageVersions).not.toHaveBeenCalled()
})

it('keeps the all-pages action for live pages with history, and refreshes the plan before confirmation', async () => {
  await open()
  press('History')
  await screen.findByText('No deleted pages.')
  const button = await screen.findByRole('button', { name: 'Clear all page history…' })
  vi.mocked(api.planForget).mockResolvedValue({ ...plan(false), versions: 8 })
  fireEvent.click(button)
  await screen.findByText(/Earlier versions: 8/)
  expect(api.forgetPageVersions).not.toHaveBeenCalled()
})

it('says what goes and what it cannot reach before anything is removed for good', async () => {
  await open()
  await history()
  press('Clear this page’s history…')
  const one = within(await screen.findByRole('group', { name: 'Permanent deletion' })), text = () => screen.getByRole('group', { name: 'Permanent deletion' }).textContent!
  for (const part of ['Permanently delete the history of 02-ltm/plan.md?', 'Earlier versions: 2', 'with what the agents gave as evidence: 2', 'search by meaning', 'Solum cannot reach these: backups from before', 'other devices', 'Earlier versions of other pages', 'still wait for you keep their text until you decide: 1', 'before-restore-20300101-000000']) expect(text()).toContain(part)
  expect(text()).not.toContain('Deleted pages')
  expect(holds).toEqual([])
  fireEvent.click(one.getByRole('button', { name: 'Delete permanently' }))
  await screen.findByText('Earlier versions deleted permanently: 2.')
  expect(api.forgetPageVersions).toHaveBeenCalledWith({ instance: 'one', path, digest: 'd1' })
  await screen.findByText('No earlier versions.')

  fireEvent.click(await screen.findByRole('button', { name: 'Clear all page history…' }))
  await waitFor(() => expect(text()).toContain('Deleted pages, which cannot come back after this: 1'))
  expect(text()).toContain('all pages in this memory')
  fireEvent.click(within(screen.getByRole('group', { name: 'Permanent deletion' })).getByRole('button', { name: 'Delete permanently' }))
  await waitFor(() => expect(api.forgetPageVersions).toHaveBeenLastCalledWith({ instance: 'one', path: undefined, digest: 'd1' }))
})

it.each([['elsewhere', /^This memory is looked after outside Solum/], ['plugin', /^A plugin keeps the pages of this memory/]] as const)('offers none of it for a memory that is looked after %s, and says why in one line', async (who, why) => {
  versions = who
  await open()
  await screen.findByText(why)
  for (const name of ['History', 'Delete']) expect(screen.queryByRole('button', { name })).toBeNull()
  expect(api.pageVersions).not.toHaveBeenCalled()
  expect(api.deletedMemoryPages).not.toHaveBeenCalled()
})

it('keeps a text that is not saved away from all of this', async () => {
  await open()
  press('Edit')
  fireEvent.change(screen.getByRole('textbox', { name: 'Text of the page' }), { target: { value: 'mine' } })
  for (const name of ['History', 'Delete']) expect(screen.queryByRole('button', { name })).toBeNull()
})

it('speaks of versions and not of captures, also in Korean and when nothing is there to remove', async () => {
  await open(); await history(); act(() => initializeI18n().setPreference('ko'))
  fireEvent.click((await screen.findAllByRole('button', { name: '이 페이지 기록 지우기…' }))[0]!)
  const asking = await screen.findByRole('group', { name: '영구 삭제' })
  expect(asking.textContent).toContain('가장 오래된 버전은 2098년')
  fireEvent.click(within(asking).getByRole('button', { name: '취소' }))
  vi.mocked(api.planForget).mockResolvedValue({ ...plan(true), versions: 0, proposals: 0, oldest: undefined, waiting: 0, setAside: [] })
  fireEvent.click(screen.getAllByRole('button', { name: '이 페이지 기록 지우기…' })[0]!)
  const none = await screen.findByRole('group', { name: '영구 삭제' })
  expect([none.textContent!.includes('삭제할 이전 버전이 없습니다.'), none.textContent!.includes('캡처')]).toEqual([true, false])
})
