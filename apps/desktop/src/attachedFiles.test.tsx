// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileState, FileWords } from '../../../packages/core/src/files/state'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type AttachmentMeta, type Bootstrap } from './api'
import { HomeView } from './components/HomeView'
import { TimelineConversation } from './components/TimelineConversation'
import { homeTurnFixture, mockHome, type HomeSnapshot } from './homeTestFixture'
import { initializeI18n } from './i18n'

const models = [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }] as Bootstrap['models']
const data = { settings: DEFAULT_SOLUM_SETTINGS, workspaceKey: 'key', workspaceDir: '/synthetic', models, homeModels: models, evaluatedDashboards: [], records: [], savedViews: [], memoryStatuses: [] } as unknown as Bootstrap
const places = ['Home', 'Timeline', 'Quick Ask'] as const
const show = (place: typeof places[number]) => render(place === 'Home' ? <HomeView data={data} refresh={async () => {}} visible picked="" defaultModel="claude" selectModel={() => {}}/>
  : <TimelineConversation workspaceKey="key" onExpandHome={() => {}} nativeOverlay={false} beforeClose={{ current: undefined }} modelChoices={models} modelDefault="claude" quickAsk={place === 'Quick Ask'}/>)
const file = (name: string, mimeType = 'application/pdf', kind: AttachmentMeta['kind'] = 'file'): AttachmentMeta => ({ id: name, name, mimeType, kind, sizeBytes: 1, relativePath: 'uploads/' + name, uploadedAt: '' })
const withFiles = (...files: AttachmentMeta[]): Partial<HomeSnapshot> => ({ draft: { value: 'What is in it?', onDevice: false, attachmentIds: files.map(({ id }) => id), attachments: files, revision: 0 } })
const field = async () => { const box = await screen.findByRole('textbox', { name: 'Message Solum' }) as HTMLTextAreaElement; await waitFor(() => expect(box.disabled).toBe(false)); return box }
const chip = (name: string) => screen.getByRole('button', { name })
const says = (name: string) => chip(name).closest('.chip')!.textContent
/** What solumd says about each file, one answer after the other. */
const reading = (answers: Record<string, FileState | FileState[]>) => vi.mocked(api.fileReading).mockImplementation(async id => {
  const said = answers[id] ?? { kind: 'text' }
  return Array.isArray(said) ? said.length > 1 ? said.shift()! : said[0]! : said
})
const text = (words: Partial<FileWords>) => vi.spyOn(api, 'fileText').mockResolvedValue({ kind: 'pdf', text: '', ...words })

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }; HTMLDialogElement.prototype.close = function () { this.open = false }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => {}) } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, 'clipboard'); localStorage.clear(); initializeI18n().setPreference('en') })

it.each(places)('says at a file in %s that it is read or written down, and then nothing more', async place => {
  mockHome('key', withFiles(file('report.pdf'), file('memo.m4a', 'audio/x-m4a'), file('talk.mp3', 'audio/mpeg')))
  reading({ 'report.pdf': [{ kind: 'pdf', reading: true }, { kind: 'pdf' }], 'memo.m4a': [{ kind: 'sound', reading: true }, { kind: 'sound' }], 'talk.mp3': { kind: 'sound', reading: true, doneMs: 65_000, totalMs: 600_000 } })
  show(place); await field()
  await waitFor(() => expect(says('report.pdf')).toBe('report.pdfReading…'))
  expect(says('memo.m4a')).toBe('memo.m4aWriting down what is said…')
  expect(says('talk.mp3')).toBe('talk.mp3Writing down what is said… 01:05 of 10:00')
  await waitFor(() => expect([says('report.pdf'), says('memo.m4a')]).toEqual(['report.pdf', 'memo.m4a']), { timeout: 2000 })
  // It is read while the message is still being written, and nobody waits for it with Send.
  expect((screen.getByRole('button', { name: place === 'Home' ? 'Send message' : 'Ask' }) as HTMLButtonElement).disabled).toBe(false)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says before a message is sent what cannot be read, and reads it again', async () => {
  mockHome('key', withFiles(file('locked.pdf'), file('scene.blend', 'application/octet-stream'), file('broken.pdf'), file('noise.wav', 'audio/wav'), file('clip.mp4', 'video/mp4')))
  reading({ 'locked.pdf': { kind: 'pdf', why: 'locked' }, 'scene.blend': { kind: 'other', why: 'unknown' }, 'broken.pdf': { kind: 'pdf', why: 'failed' }, 'noise.wav': { kind: 'sound', why: 'empty' }, 'clip.mp4': { kind: 'film', why: 'empty' } })
  const again = vi.spyOn(api, 'readFileAgain').mockResolvedValue({ kind: 'pdf' })
  show('Home'); await field()
  const note = (words: string) => screen.findByText((_, at) => at?.className === 'file-note' && at.textContent!.startsWith(words))
  await note('locked.pdf: It is locked with a password. The model gets only its name.')
  await note('scene.blend: Solum cannot read this kind of file. The model gets only its name.')
  await note('noise.wav: Nobody speaks in it. The model gets only its name.')
  // A few pictures of it go along.
  expect((await note('clip.mp4: ')).textContent).toBe('clip.mp4: Nobody speaks in it.')
  const broken = await note('broken.pdf: It could not be read. The model gets only its name.')
  expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1)
  fireEvent.click(within(broken).getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByText('broken.pdf: ', { exact: false, selector: '.file-note' })).toBeNull())
  expect(again).toHaveBeenCalledExactlyOnceWith('broken.pdf', undefined, expect.any(AbortSignal))
})

it('offers the yes of macOS where a sound waits only for that', async () => {
  mockHome('key', withFiles(file('memo.m4a', 'audio/x-m4a')))
  reading({ 'memo.m4a': { kind: 'sound', why: 'unheard', speech: 'authorizationNotDetermined' } })
  show('Home'); await field()
  await screen.findByText(/macOS asks once whether Solum may recognize speech/)
  expect(screen.getByRole('button', { name: 'Allow speech recognition' })).toBeTruthy(); expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
})

it('shows in Home the picture, or the text that the model gets', async () => {
  mockHome('key', withFiles(file('photo.heic', 'image/heic', 'image'), file('budget.xlsx')))
  reading({ 'photo.heic': { kind: 'picture', reading: true }, 'budget.xlsx': { kind: 'archive' } })
  const picture = vi.spyOn(api, 'attachedPicture').mockResolvedValue({ dataUrl: 'data:image/jpeg;base64,/9j/' }), words = text({ kind: 'archive', text: '[Sheet "May"]\nRent\t300\n\f\n[Sheet "June"]\nRent\t310', cut: true })
  show('Home'); await field()
  fireEvent.click(chip('photo.heic'))
  // Also while the words in it are still read.
  expect((await within(screen.getByRole('dialog', { name: 'photo.heic' })).findByRole('img', { name: 'photo.heic' }) as HTMLImageElement).src).toBe('data:image/jpeg;base64,/9j/')
  expect(words).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Close' })); expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(chip('budget.xlsx'))
  const look = within(screen.getByRole('dialog', { name: 'budget.xlsx' })), shown = await look.findByLabelText('budget.xlsx', { selector: 'pre' })
  expect(shown.textContent).toBe('[Sheet "May"]\nRent\t300\n\n[Sheet "June"]\nRent\t310')
  expect(look.getByText('It is so long that only its start was read.')).toBeTruthy()
  fireEvent.click(look.getByRole('button', { name: 'Copy' }))
  expect(navigator.clipboard.writeText).toHaveBeenCalledExactlyOnceWith(shown.textContent)
  expect(picture).toHaveBeenCalledOnce()
})

it('shows in Home what an answer has drawn on the screen on the picture of that, large after a press', async () => {
  const name = '2027-01-02 10.00 Notes', whole = name + ' (whole screen).jpg', drawing = '\n\n```solum-drawing\npicture\ncircle out 70,30 5 red "Nozzle"\n```'
  mockHome('key', { turns: [homeTurnFixture('Where does it come out?', { reply: 'Here.' + drawing, files: [{ id: 'words', name: name + '.txt' }, { id: 'part', name: name + '.jpg' }, { id: 'whole', name: whole }] })] })
  reading({ whole: { kind: 'picture' } })
  const picture = vi.spyOn(api, 'attachedPicture').mockResolvedValue({ dataUrl: 'data:image/jpeg;base64,/9j/' }), figure = () => document.querySelector<HTMLElement>('.answer-drawing')!
  const { unmount } = show('Home'); await field()
  await waitFor(() => expect(figure().querySelector('img')?.src).toBe('data:image/jpeg;base64,/9j/'))
  // The question shows the part that it is about, in place of its three files.
  const sent = document.querySelector<HTMLElement>('.sent-files')!
  await waitFor(() => expect(sent.querySelector('.sent-mark img')).toBeTruthy()); expect([within(sent).getAllByRole('button').length, sent.textContent]).toEqual([1, ''])
  expect(picture.mock.calls.map(([id]) => id).sort()).toEqual(['part', 'whole'])
  expect(figure().querySelectorAll('.answer-on-picture path').length).toBeGreaterThan(0); expect(within(figure()).getByRole('listitem').textContent).toBe('Circle “Nozzle”')
  fireEvent.click(within(figure()).getByRole('button', { name: 'Open ' + whole }))
  const large = await screen.findByRole('img', { name: whole })
  expect(large.parentElement!.querySelectorAll('.answer-on-picture path').length).toBeGreaterThan(0)
  unmount()
  // When that file is gone, only what was drawn is left, and not a large empty card around it.
  picture.mockRejectedValue(new Error('Not found.')); show('Home'); await field()
  await waitFor(() => expect(figure().querySelector('img, .drawn-picture')).toBeNull())
  await waitFor(() => expect(within(document.querySelector<HTMLElement>('.sent-files')!).getAllByRole('button').map(button => button.textContent)).toEqual([name + '.txt', name + '.jpg', whole]))
  const [, , width, height] = figure().querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number) as [number, number, number, number]
  expect([width < 300, height < 300]).toEqual([true, true])
})

it('shows what is said in a sound of a message that was sent, and writes it down as another language when that is picked', async () => {
  mockHome('key', { turns: [homeTurnFixture('Sum it up', { files: [{ id: 'memo.m4a', name: 'memo.m4a' }, { id: '', name: 'from elsewhere.pdf' }] })] })
  reading({ 'memo.m4a': { kind: 'sound' } })
  const words = text({ kind: 'sound', text: '[00:00] We meet on Friday.', language: 'en-US', seconds: 4 }), again = vi.spyOn(api, 'readFileAgain').mockImplementation(async () => ({ kind: 'sound' }))
  show('Home'); await field()
  // Of an imported chat there is only the name.
  expect(screen.getByText('from elsewhere.pdf').closest('button')).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'memo.m4a' }))
  const look = within(screen.getByRole('dialog', { name: 'memo.m4a' }))
  await look.findByText('[00:00] We meet on Friday.')
  const language = look.getByLabelText('Spoken language') as HTMLSelectElement
  expect([language.value, language.options[0]!.text]).toEqual(['en-US', 'Automatic'])
  words.mockResolvedValue({ kind: 'sound', text: '[00:00] 금요일에 만나요.', language: 'ko-KR', seconds: 4 })
  fireEvent.change(language, { target: { value: 'ko-KR' } })
  await look.findByText('[00:00] 금요일에 만나요.')
  expect(again).toHaveBeenCalledExactlyOnceWith('memo.m4a', 'ko-KR', expect.any(AbortSignal))
})

it.each(['Timeline', 'Quick Ask'] as const)('opens a file below the field in %s, and closes it with the same press, Escape or its removal', async place => {
  const daemon = mockHome('key', withFiles(file('plan.docx'), file('rules.hwp')))
  reading({ 'plan.docx': { kind: 'archive' }, 'rules.hwp': { kind: 'office' } }); text({ text: 'Two days by the sea.' })
  show(place); const box = await field()
  expect(chip('plan.docx').getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(chip('plan.docx')); await screen.findByText('Two days by the sea.')
  expect(screen.queryByRole('dialog')).toBeNull(); expect(chip('plan.docx').getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(chip('rules.hwp')); await screen.findByRole('region', { name: 'rules.hwp' }); expect(screen.queryByRole('region', { name: 'plan.docx' })).toBeNull()
  fireEvent.click(chip('rules.hwp')); expect(screen.queryByRole('region', { name: 'rules.hwp' })).toBeNull()
  fireEvent.click(chip('plan.docx')); fireEvent.keyDown(box, { key: 'Escape' }); expect(screen.queryByRole('region', { name: 'plan.docx' })).toBeNull()
  fireEvent.click(chip('plan.docx')); fireEvent.click(screen.getByRole('button', { name: 'Remove plan.docx' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: 'plan.docx' })).toBeNull())
  await waitFor(() => expect(daemon.read().draft.attachmentIds).toEqual(['rules.hwp']))
  // Nobody needs the rest of it.
  expect(api.stopFileReading).toHaveBeenCalledExactlyOnceWith('plan.docx')
})

it('reads nothing in a picture of the screen, whose text is beside it, and says of other pictures only that they go along', async () => {
  const name = '2027-01-02 09.30 Browser'
  mockHome('key', withFiles(file(name + '.txt', 'text/plain'), file(name + '.jpg', 'image/jpeg', 'image'), file(name + ' (whole screen).jpg', 'image/jpeg', 'image'), file('cat.jpg', 'image/jpeg', 'image')))
  show('Home'); await field()
  await waitFor(() => expect(vi.mocked(api.fileReading).mock.calls.map(([id]) => id)).toEqual([name + '.txt', 'cat.jpg']))
  expect(screen.getByText('With a picture of your screen', { exact: false }).textContent).toContain('2 files go to Claude')
})

const stored = () => vi.spyOn(api, 'upload').mockImplementation(async ({ name, mimeType, kind }) => ({ attachment: file(name, mimeType, kind) }))
const paste = (box: HTMLElement, files: File[], words = '') => {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  return fireEvent(box, Object.assign(event, { clipboardData: { items: files.map(item => ({ getAsFile: () => item })), files, getData: (type: string) => type === 'text/plain' ? words : '' } }))
}
it.each(places)('takes pictures and files from the clipboard in %s, and leaves words to the field', async place => {
  const daemon = mockHome(), upload = stored(), picture = new File(['x'], 'image.png', { type: 'image/png' })
  show(place); const box = await field()
  // A spreadsheet and a document give a picture of the words, too.
  expect(paste(box, [picture], 'Rent\t300\nPaper\t45')).toBe(true)
  expect(paste(box, [], 'Just words')).toBe(true)
  expect(upload).not.toHaveBeenCalled()
  expect(paste(box, [picture])).toBe(false)
  await screen.findByRole('button', { name: /^Pasted picture \d\d\.\d\d\.\d\d\.png/ })
  // A file comes with its name, and a picture of a page with its address.
  expect(paste(box, [new File(['x'], 'plan.docx')], 'plan.docx')).toBe(false)
  expect(paste(box, [new File(['x'], 'heron.jpg', { type: 'image/jpeg' })], 'https://birds.example/heron.jpg')).toBe(false)
  await waitFor(() => expect(daemon.read().draft.attachmentIds).toEqual([expect.stringMatching(/^Pasted picture/), 'plan.docx', 'heron.jpg']))
  expect(upload.mock.calls.map(([{ kind }, record]) => [kind, record])).toEqual([['image', undefined], ['file', undefined], ['image', undefined]])
})

it.each(['Timeline', 'Quick Ask'] as const)('attaches files in %s with the button and by dropping them', async place => {
  const daemon = mockHome(), upload = stored(), page = show(place); await field()
  const choose = page.container.querySelector<HTMLInputElement>('input[type=file]')!, opened = vi.spyOn(choose, 'click')
  fireEvent.click(screen.getByRole('button', { name: 'Attach files' })); expect(opened).toHaveBeenCalledOnce()
  fireEvent.change(choose, { target: { files: [new File(['x'], 'report.pdf')] } })
  await waitFor(() => expect(daemon.read().draft.attachmentIds).toEqual(['report.pdf']))
  const dropped = new File(['x'], 'talk.pptx'), at = screen.getByRole('region', { name: 'Home' })
  await act(async () => { fireEvent.drop(at, { dataTransfer: { types: ['Files'], items: [{ getAsFile: () => dropped }], files: [dropped] } }) })
  await waitFor(() => expect(daemon.read().draft.attachmentIds).toEqual(['report.pdf', 'talk.pptx']))
  expect(chip('talk.pptx')).toBeTruthy(); expect(upload).toHaveBeenCalledTimes(2)
})
