// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sanitizeAnswerDrawing, type AnswerDrawing as Drawing, type AnswerDrawingShape } from '../../../packages/core/src/capture/answerDrawing'
import { AnswerDrawing, answerDrawingParts } from './components/AnswerDrawing'
import { ChatAnswer, PartialAnswer } from './components/ChatAnswer'
import { homeTurnFixture } from './homeTestFixture'
import { initializeI18n } from './i18n'

const p = (x: number, y: number) => ({ x, y })

const shapes = (): AnswerDrawingShape[] => [
  { kind: 'line', from: p(0.1, 0.2), to: p(0.5, 0.2) },
  { kind: 'arrow', from: p(0.5, 0.2), to: p(0.3, 0.5) },
  { kind: 'box', x: 0.1, y: 0.1, width: 0.3, height: 0.2 },
  { kind: 'circle', x: 0.5, y: 0.5, r: 0.2 },
  { kind: 'label', x: 0.2, y: 0.3, text: 'lens' },
  { kind: 'curve', points: [p(0.1, 0.1), p(0.2, 0.3), p(0.4, 0.2)] },
]

const block = (value: unknown) => '```solum-drawing\n' + JSON.stringify(value) + '\n```'
const name = (id: string) => id

const writeText = vi.fn(async (_: string) => {})
beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  writeText.mockClear()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

describe('AnswerDrawing', () => {
  it('draws every known shape and reads them as an ordered list of parts for a screen reader', () => {
    const { container } = render(<AnswerDrawing drawing={{ place: 'card', shapes: shapes() }} />)
    const figure = container.querySelector('figure.answer-drawing') as HTMLElement
    expect(figure.getAttribute('data-place')).toBe('card')
    const svg = figure.querySelector('svg')!
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.querySelectorAll('line')).toHaveLength(2)
    expect(svg.querySelectorAll('rect')).toHaveLength(1)
    expect(svg.querySelectorAll('circle')).toHaveLength(1)
    expect(svg.querySelectorAll('text')).toHaveLength(1)
    expect(svg.querySelector('text')?.textContent).toBe('lens')
    // One marker path for the arrow head and one curve path.
    expect(svg.querySelectorAll('path')).toHaveLength(2)
    expect(svg.querySelector('line[marker-end]')).toBeTruthy()

    const list = within(figure).getByRole('list', { name: 'Parts of the drawing' })
    expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Line from 10%, 20% to 50%, 20%',
      'Arrow from 50%, 20% to 30%, 50%',
      'Box at 10%, 10%, 30% wide, 20% tall',
      'Circle at 50%, 50% with radius 20%',
      'Label “lens” at 20%, 30%',
      'Curve from 10%, 10% to 40%, 20%',
    ])
  })

  it('keeps the place the drawing chose for itself', () => {
    const { container } = render(<AnswerDrawing drawing={{ place: 'picture', shapes: [shapes()[0]!] }} />)
    expect(container.querySelector('figure.answer-drawing')?.getAttribute('data-place')).toBe('picture')
  })

  it('loads nothing: no link, image, script or external source is made, and a bad label or unknown shape never reaches the screen', () => {
    const read = sanitizeAnswerDrawing({
      shapes: [
        { kind: 'line', from: p(0.1, 0.1), to: p(0.9, 0.1) },
        { kind: 'image', src: 'https://example.com/evil.png' },
        { kind: 'script', code: 'alert(1)' },
        { kind: 'foreignObject', html: '<script>alert(2)</script>' },
        { kind: 'label', x: 0.1, y: 0.2, text: 'https://example.com/a' },
        { kind: 'label', x: 0.1, y: 0.3, text: 'example.com' },
        { kind: 'label', x: 0.1, y: 0.4, text: '<script>alert(3)</script>' },
        { kind: 'label', x: 0.1, y: 0.5, text: 'lens', href: 'https://example.com' },
      ],
    })
    expect(read.dropped).toBe(6)
    const { container } = render(<AnswerDrawing drawing={read.drawing} />)
    const text = container.textContent ?? ''
    expect(text).not.toMatch(/example\.com|alert|<script|<img/i)
    expect(text).toContain('lens')
    expect(container.querySelectorAll('script, img, image, a, iframe, foreignObject')).toHaveLength(0)
    expect(container.querySelector('[href], [src], [xlink:href]')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Parts of the drawing' })).getAllByRole('listitem')).toHaveLength(2)
  })

  it('speaks the parts in the chosen language', () => {
    act(() => initializeI18n().setPreference('ko'))
    render(<AnswerDrawing drawing={{ place: 'card', shapes: [shapes()[4]!] }} />)
    const list = screen.getByRole('list', { name: '그림의 구성 요소' })
    expect(within(list).getByRole('listitem').textContent).toBe('20%, 30% 위치의 이름표 “lens”')
  })

  it('turns a drawing into the same parts list as text for copying', () => {
    const t = (key: string, params?: Record<string, string | number>) => {
      let value = key
      for (const [name, param] of Object.entries(params ?? {})) value = value.replaceAll(`{${name}}`, String(param))
      return value
    }
    expect(answerDrawingParts({ place: 'card', shapes: shapes() }, t as never)).toHaveLength(6)
  })
})

describe('a drawn answer in the conversation', () => {
  const answer = (reply: string, extra: Partial<ReturnType<typeof homeTurnFixture>> = {}) =>
    homeTurnFixture('How does this work? Explain it with a picture.', { reply, ...extra })

  it('shows the sentences first and the drawing after them, and never shows the raw block', () => {
    const drawing: Drawing = { place: 'card', shapes: shapes() }
    const reply = `The lamp at the back lights the panel, and the lens throws the light forward.\n\n${block(drawing)}`
    const { container } = render(<ChatAnswer answer={answer(reply)} modelName={name} />)
    expect(screen.getByText('The lamp at the back lights the panel, and the lens throws the light forward.')).toBeTruthy()
    const figure = container.querySelector('figure.answer-drawing') as HTMLElement
    expect(figure).toBeTruthy()
    expect(container.textContent).not.toContain('solum-drawing')
    expect(container.textContent).not.toContain('"shapes"')
    // The sentences come before the drawing in reading order.
    const sentence = screen.getByText('The lamp at the back lights the panel, and the lens throws the light forward.')
    expect(sentence.compareDocumentPosition(figure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(figure).getAllByRole('listitem')).toHaveLength(6)
  })

  it('copies the sentences and the parts in words, not the JSON block', async () => {
    const reply = `The light goes from the lamp to the lens.\n\n${block({ shapes: [{ kind: 'arrow', from: p(0.2, 0.2), to: p(0.7, 0.5) }, { kind: 'label', x: 0.2, y: 0.1, text: 'lamp' }] })}`
    render(<ChatAnswer answer={answer(reply)} modelName={name} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy answer' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0]![0]).toBe('The light goes from the lamp to the lens.\n\nArrow from 20%, 20% to 70%, 50%\nLabel “lamp” at 20%, 10%')
  })

  it('keeps a normal answer exactly as before, with no drawing and the whole answer copied', async () => {
    const { container } = render(<ChatAnswer answer={answer('Just words, no drawing.')} modelName={name} />)
    expect(screen.getByText('Just words, no drawing.')).toBeTruthy()
    expect(container.querySelector('figure.answer-drawing')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy answer' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0]![0]).toBe('Just words, no drawing.')
  })

  it('shows the sentences while the block is still arriving, then adds the drawing without the sentences changing', () => {
    const sentences = 'The light goes through the panel to the lens.'
    const draft = `${sentences}\n\n\`\`\`solum-drawing\n{"place":"card","shapes":[{"kind":"arrow",`
    const { container, rerender } = render(<ChatAnswer answer={answer(draft, { unfinished: 'interrupted' })} modelName={name} />)
    expect(screen.getByText(sentences)).toBeTruthy()
    expect(container.querySelector('figure.answer-drawing')).toBeNull()
    expect(container.textContent).not.toContain('solum-drawing')
    expect(container.textContent).not.toContain('"shapes"')
    const before = screen.getByText(sentences).textContent

    const complete = `${sentences}\n\n${block({ place: 'card', shapes: [{ kind: 'arrow', from: p(0.2, 0.2), to: p(0.8, 0.5) }] })}`
    rerender(<ChatAnswer answer={answer(complete)} modelName={name} />)
    expect(screen.getByText(sentences).textContent).toBe(before)
    expect(container.querySelector('figure.answer-drawing')).toBeTruthy()
    expect(container.textContent).not.toContain('"shapes"')
  })

  it('keeps the block out of the partial answer while it streams, and draws it once it is whole', () => {
    const sentences = 'The light goes through the panel to the lens.'
    const draft = `${sentences}\n\n\`\`\`solum-drawing\n{"place":"card","shapes":[{"kind":"arrow",`
    const { container, rerender } = render(<PartialAnswer text={draft} writing />)
    expect(screen.getByText(sentences)).toBeTruthy()
    expect(container.querySelector('figure.answer-drawing')).toBeNull()
    expect(container.textContent).not.toContain('solum-drawing')
    expect(container.textContent).not.toContain('"shapes"')
    const complete = `${sentences}\n\n${block({ place: 'card', shapes: [{ kind: 'arrow', from: p(0.2, 0.2), to: p(0.8, 0.5) }] })}`
    rerender(<PartialAnswer text={complete} writing={false} />)
    expect(screen.getByText(sentences)).toBeTruthy()
    expect(container.querySelector('figure.answer-drawing')).toBeTruthy()
    expect(container.textContent).not.toContain('"shapes"')
  })

  it('draws a block with an unknown shape or an address without the part it cannot use', () => {
    const reply = `Here it is.\n\n${block({
      shapes: [
        { kind: 'arrow', from: p(0.2, 0.2), to: p(0.8, 0.5) },
        { kind: 'label', x: 0.1, y: 0.1, text: 'https://example.com/evil' },
        { kind: 'foreignObject', html: '<script>alert(1)</script>' },
        { kind: 'label', x: 0.5, y: 0.9, text: 'lens' },
      ],
    })}`
    const { container } = render(<ChatAnswer answer={answer(reply)} modelName={name} />)
    expect(screen.getByText('Here it is.')).toBeTruthy()
    expect(container.textContent).not.toMatch(/example\.com|alert|foreignObject/)
    expect(within(container.querySelector('figure.answer-drawing') as HTMLElement).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Arrow from 20%, 20% to 80%, 50%',
      'Label “lens” at 50%, 90%',
    ])
    expect(container.querySelectorAll('script, image, a')).toHaveLength(0)
  })
})
