import { describe, expect, it } from 'vitest'
import { putTogether, readable, takeApart } from './memoryText'

const FRONT = '---\ntags: [a]\n---\n'

describe('a memory page apart and together', () => {
  it.each([
    ['# Travel\n\nBy train.\n', 'Travel', 'By train.\n'],
    ['#  Travel  \nBy train.', 'Travel', 'By train.'],
    ['\n\n# Travel\n', 'Travel', ''],
    ['# Travel', 'Travel', ''],
    [FRONT + '\n# Travel\n\nBy train.\n', 'Travel', FRONT + 'By train.\n'],
    ['<!-- made by a program -->\n# Travel\n\nBy train.\n', 'Travel', '<!-- made by a program -->\nBy train.\n'],
    ['By train.\n\n# Travel\n', '', 'By train.\n\n# Travel\n'],
    ['## Part\n\nText\n', '', '## Part\n\nText\n'],
    [FRONT + 'Text\n', '', FRONT + 'Text\n'],
    ['', '', ''],
  ])('takes %j apart and loses nothing', (source, title, text) => {
    expect(takeApart(source)).toEqual({ title, text })
    // A page that is only its name gets the end of its line.
    expect(putTogether({ title, text }, source)).toBe(source === '# Travel' ? '# Travel\n' : source)
  })

  it('changes only what somebody has changed', () => {
    const source = FRONT + '\n#  Old name\nText\n'
    expect(putTogether({ title: 'Old name', text: FRONT + 'More\n' }, source)).toBe(FRONT + '\n#  Old name\nMore\n')
    expect(putTogether({ title: ' New   name ', text: FRONT + 'Text\n' }, source)).toBe(FRONT + '\n# New name\nText\n')
    expect(putTogether({ title: '', text: FRONT + 'Text\n' }, source)).toBe(FRONT + 'Text\n')
    expect(putTogether({ title: 'A name', text: 'Text\n' }, 'Text\n')).toBe('# A name\n\nText\n')
    expect(putTogether({ title: 'A name', text: FRONT + 'Text\n' }, FRONT + 'Text\n')).toBe(FRONT + '\n# A name\n\nText\n')
    expect(putTogether({ title: 'Only a name', text: '' })).toBe('# Only a name\n')
  })

  it('shows nobody what stands at the top for other programs', () => {
    expect(readable(FRONT + '<!-- kept by a program -->\n\nText\n')).toBe('\nText\n')
    expect(readable('Text\n---\nMore')).toBe('Text\n---\nMore')
  })
})
