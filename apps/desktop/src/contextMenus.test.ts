// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText, messageMenuItems, quoted, recordLink, taskFromText, withMemoryTitle } from './contextMenus'
import { translate } from './i18n'

const t = (key: Parameters<typeof translate>[1]) => translate('en', key)

afterEach(() => { vi.restoreAllMocks() })

describe('what the right-click menus of the app offer', () => {
  it('copies the Markdown link of a record, the same one that a note uses', () => {
    expect(recordLink({ id: 'rec 1', title: 'Plan [draft]' })).toBe('[Plan (draft)](solum://record/rec%201)')
  })

  it('puts a reply into the field as a quote, line by line', () => {
    expect(quoted('First line\nsecond line\n')).toBe('> First line\n> second line\n>')
  })

  it('makes a task of a message with the first line as its title', () => {
    expect(taskFromText('Send the report\nby Friday')).toEqual({ type: 'task', title: 'Send the report', body: 'by Friday', status: 'inbox', tags: [], provenance: 'user_direct' })
    expect(taskFromText('   ')).toBeNull()
  })

  it('offers Copy, Reply and Make a task of it on a message, and leaves out what has nowhere to go', () => {
    const reply = vi.fn(), task = vi.fn()
    const items = messageMenuItems({ t, text: 'Hello', onReply: reply, onMakeTask: task })
    expect(items.map(({ id, label, disabled }) => [id, label, !!disabled])).toEqual([['copy', 'Copy', false], ['reply', 'Reply', false], ['task', 'Make a task of it', false]])
    items[1]!.run?.(); expect(reply).toHaveBeenCalledWith('Hello')
    items[2]!.run?.(); expect(task).toHaveBeenCalledWith('Hello')
    expect(messageMenuItems({ t, text: 'Hello' }).map(({ id }) => id)).toEqual(['copy'])
    expect(messageMenuItems({ t, text: '  ', onReply: reply, onMakeTask: task }).map(({ disabled }) => !!disabled)).toEqual([true, true, true])
  })

  it('copies text, and says so when the clipboard refuses it', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    expect(await copyText('words')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('words')
    writeText.mockRejectedValueOnce(new Error('no'))
    expect(await copyText('words')).toBe(false)
  })

  it('renames a memory page by its heading, in code blocks not, and adds one where there is none', () => {
    expect(withMemoryTitle('# Old title\n\nBody\n', 'New title')).toBe('# New title\n\nBody\n')
    expect(withMemoryTitle('Just a body.\n', 'New title')).toBe('# New title\n\nJust a body.\n')
    expect(withMemoryTitle('', 'New title')).toBe('# New title\n')
    expect(withMemoryTitle('```\n# a comment\n```\n\n# Real title\n', 'New title')).toBe('```\n# a comment\n```\n\n# New title\n')
    expect(withMemoryTitle('# Old title\r\n\r\nBody\r\n', 'New title')).toBe('# New title\r\n\r\nBody\r\n')
    expect(withMemoryTitle('# Old title\n', '  New   title  ')).toBe('# New title\n')
  })
})
