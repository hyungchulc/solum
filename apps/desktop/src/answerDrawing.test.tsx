// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDrawnAnswer, sanitizeAnswerDrawing, type AnswerDrawing as Drawing, type AnswerDrawingShape } from '../../../packages/core/src/capture/answerDrawing'
import { AnswerDrawing, PictureAnswerDrawing, answerDrawingParts } from './components/AnswerDrawing'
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

/** What the pen went over in a part of the drawing. */
const ink = (path: Element) => {
  const all = path.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number), xs = all.filter((_, at) => at % 2 === 0), ys = all.filter((_, at) => at % 2)
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}
/** A line by hand is never quite straight. */
const expectInk = (path: Element, where: number[], by = 4) => ink(path).forEach((value, at) => expect(Math.abs(value - where[at]!), `${ink(path)} is not ${where}`).toBeLessThanOrEqual(by))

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
    // All of it is strokes of a pen: the form of each part, and the letters of the label.
    const forms = [...svg.querySelectorAll('path.drawn-form')]
    expect(forms).toHaveLength(5)
    // Inside the margin of the card: 0.1 of 568, from 16 at the left and 24 at the top.
    expectInk(forms[0]!, [73, 138, 300, 138])
    expectInk(forms[2]!, [73, 81, 243, 194])
    expectInk(forms[3]!, [186, 194, 414, 422])
    expect(svg.querySelectorAll('path.drawn-words')).toHaveLength(1)
    expect(svg.querySelectorAll('text')).toHaveLength(0)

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

  it('reads parts by their words, and lines by the parts that they join', () => {
    const drawing: Drawing = { place: 'card', shapes: [
      { kind: 'box', id: 'a', x: 0.1, y: 0.3, width: 0.3, height: 0.3, text: 'lamp' }, { kind: 'circle', id: 'b', x: 0.8, y: 0.45, r: 0.15, text: 'lens' }, { kind: 'curve', points: [p(0.1, 0.8), p(0.5, 0.9)], text: 'wave' },
      { kind: 'arrow', from: 'a', to: 'b', text: 'light' }, { kind: 'arrow', from: 'b', to: 'a' }, { kind: 'line', from: 'a', to: 'b' }, { kind: 'arrow', from: 'a', to: p(0.5, 0.9) },
    ] }
    render(<AnswerDrawing drawing={drawing} />)
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Box “lamp”', 'Circle “lens”', 'Curve “wave”', 'Arrow “light” from “lamp” to “lens”', 'Arrow from “lens” to “lamp”', 'Line from “lamp” to “lens”', 'Arrow from 25%, 45% to 50%, 90%',
    ])
  })

  it('draws in the colours of the pens that the model takes, and fills a part with its colour', () => {
    const { drawing } = parseDrawnAnswer('```solum-drawing\ncard 50\nbox cup 20,10 30x35 blue "cup"\narea tea 20,25 30x20 orange "tea"\narrow 80,25 cup red "heat"\ntext 80,45 black "a warm hand"\n```')
    const { container } = render(<AnswerDrawing drawing={drawing!}/>), strokes = (kind: string) => [...container.querySelectorAll<SVGPathElement>(`path.${kind}`)].map(path => path.style.stroke)
    expect(strokes('drawn-form')).toEqual(['var(--pen-blue)', 'var(--pen-red)'])
    expect(strokes('drawn-color')).toEqual(['var(--tint-blue)', 'var(--tint-orange)'])
    expect(strokes('drawn-words')).toEqual(['var(--label-primary)', 'var(--label-primary)', 'var(--pen-red)', 'var(--label-primary)'])
    // What is filled ends at the edge of its part, and the tea at that of the cup.
    expect([...container.querySelectorAll('.drawn-color')].map(path => { let depth = 0, at = path.parentElement; while (at?.getAttribute('clip-path')) { depth++; at = at.parentElement } return depth })).toEqual([1, 2])
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Box “cup”', 'Area “tea”', 'Arrow “heat”', 'Label “a warm hand” at 80%, 90%'])
  })

  it('is as high as the model wants it, and has letters of a font only where it has no strokes', () => {
    const { container } = render(<AnswerDrawing drawing={{ place: 'card', height: 0.5, shapes: [{ kind: 'label', x: 0.1, y: 0.2, text: '렌즈 レンズ 2.5m' }] }} />)
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 600 332')
    expect([...container.querySelectorAll('text')].map(text => text.textContent).join('')).toBe('レンズ')
    expect(container.querySelectorAll('path.drawn-words')).toHaveLength(1)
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

describe('a drawing placed on the picture itself (place: picture)', () => {
  it('lays every known shape over the picture in the picture’s own 0–1 coordinates, letting pointer events through', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
    const { container } = render(<div className="timeline-picture" style={{ position: 'relative' }}><PictureAnswerDrawing drawing={{ place: 'picture', shapes: shapes() }}/></div>)
    const overlay = container.querySelector('.answer-on-picture') as HTMLElement
    expect(overlay.parentElement?.className).toBe('timeline-picture')
    // It fills the picture's box like the mark does, beneath the answer card, and lets the pointer through.
    expect(overlay.style.position).toBe('absolute')
    expect([overlay.style.top, overlay.style.right, overlay.style.bottom, overlay.style.left]).toEqual(['0px', '0px', '0px', '0px'])
    expect(overlay.style.pointerEvents).toBe('none')
    expect(Number(overlay.style.zIndex)).toBeLessThan(2)
    // The shapes are decoration beside the parts list, which the answer card reads for VoiceOver.
    expect(overlay.getAttribute('aria-hidden')).toBe('true')
    expect(within(overlay).queryByRole('list')).toBeNull()

    const svg = overlay.querySelector('svg')!
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('focusable')).toBe('false')
    // The box is the picture's box, so 0–1 covers the whole picture width and height, not a square.
    expect(svg.getAttribute('viewBox')).toBe('0 0 1000 500')
    expect(svg.getAttribute('preserveAspectRatio')).toBe('none')
    expect([svg.style.position, svg.style.width, svg.style.height]).toEqual(['absolute', '100%', '100%'])

    // First the edge of everything, as a picture can have any colour, and over it the ink.
    const [edge, drawn] = [...svg.querySelectorAll('g')]
    const [line, arrow, rect, circle, curve] = [...drawn!.querySelectorAll('path.drawn-form')]
    expectInk(line!, [100, 100, 500, 100])
    // Exactly from and to where the model says, because that is a place in the picture.
    expectInk(arrow!, [300, 100, 500, 250])
    expectInk(rect!, [100, 50, 400, 150])
    // Centre 0.5, 0.5 of 1000×500; radius 0.2 of the shorter side (500), round and inside the picture.
    expectInk(circle!, [400, 150, 600, 350], 6)
    expectInk(curve!, [100, 50, 400, 150], 8)
    // The label is at 200, 150, moved only as far as it needs to be read beside the edge of the box that is there.
    const [left, top] = ink(drawn!.querySelector('path.drawn-words')!)
    expect(Math.hypot(left! - 200, top! - 150)).toBeLessThan(18)
    const strokes = (group: Element) => [...group.querySelectorAll('path')].map(path => path.getAttribute('d'))
    expect(strokes(edge!)).toEqual(strokes(drawn!))
    const colours = (group: Element) => [...new Set([...group.querySelectorAll('path')].map(path => /stroke: ([^;]+);/.exec(path.getAttribute('style')!)![1]))]
    expect([colours(edge!), colours(drawn!)]).toEqual([['var(--accent-contrast)'], ['var(--accent)']])

    // Nothing is loaded or linked from what a model wrote.
    expect(overlay.querySelectorAll('script,img,a,iframe,image,foreignObject')).toHaveLength(0)
    expect(overlay.querySelector('[href],[src]')).toBeNull()
  })

  it('stays on the same spot of the picture when it is zoomed or resized', () => {
    let notify: ((entries: { contentRect: { width: number; height: number } }[]) => void) | undefined
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: { contentRect: { width: number; height: number } }[]) => void) { notify = callback }
      observe = observe
      disconnect = disconnect
    })
    // Zoomed to 150%: the shown rectangle is 1200×750, but the picture's layout box is still 800×500.
    const ownWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    const ownHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 500 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 750 } as DOMRect)
    try {
      const drawing: Drawing = { place: 'picture', shapes: [{ kind: 'circle', x: 0.5, y: 0.5, r: 0.2 }] }
      const { container, unmount } = render(<div className="timeline-picture"><PictureAnswerDrawing drawing={drawing}/></div>)
      const svg = container.querySelector('.answer-on-picture svg')!
      // The unzoomed layout size is the drawing's box, so zooming the picture carries the overlay with it unchanged.
      expect(svg.getAttribute('viewBox')).toBe('0 0 800 500')
      const circle = () => container.querySelectorAll('.answer-on-picture path.drawn-form')[1]!
      expectInk(circle(), [300, 150, 500, 350], 6)
      expect(observe).toHaveBeenCalledTimes(1)

      // The window is resized: the observer reports the new content box and the drawing follows it.
      act(() => { notify!([{ contentRect: { width: 400, height: 400 } }]) })
      expect(svg.getAttribute('viewBox')).toBe('0 0 400 400')
      expectInk(circle(), [120, 120, 280, 280], 6)

      unmount()
      expect(disconnect).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      if (ownWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', ownWidth)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
      if (ownHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', ownHeight)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
    }
  })

  it('draws a picture-placed block with an unknown shape or an address without the part it cannot use', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
    const read = sanitizeAnswerDrawing({
      place: 'picture',
      shapes: [
        { kind: 'arrow', from: p(0.2, 0.2), to: p(0.8, 0.5) },
        { kind: 'label', x: 0.1, y: 0.1, text: 'https://example.com/evil' },
        { kind: 'foreignObject', html: '<script>alert(1)</script>' },
        { kind: 'label', x: 0.5, y: 0.9, text: 'lens' },
      ],
    })
    expect(read.drawing.place).toBe('picture')
    const { container } = render(<PictureAnswerDrawing drawing={read.drawing}/>)
    expect(container.textContent).not.toMatch(/example\.com|alert|foreignObject/)
    expect(container.querySelectorAll('script, img, image, a, iframe, foreignObject')).toHaveLength(0)
    expect(container.querySelector('[href], [src]')).toBeNull()
    // The arrow and the one label, each with its edge.
    expect([container.querySelectorAll('path.drawn-form').length, container.querySelectorAll('path.drawn-words').length]).toEqual([2, 2])
  })

  it('writes a name in the colour of its part, and where the card with the answer does not lie', () => {
    const at = (left: number, top: number, width: number, height: number) => ({ left, top, width, height }) as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.id === 'card' ? at(550, 250, 350, 200) : at(50, 50, 1000, 500) })
    const { drawing } = parseDrawnAnswer('```solum-drawing\npicture\ncircle lens 55,40 4 red "lens"\n```'), over = [{ current: null as Element | null }]
    const top = () => ink([...container.querySelectorAll('path.drawn-words')].at(-1)!)[1]!
    const { container, rerender } = render(<><div id="card" ref={node => { over[0]!.current = node }}/><PictureAnswerDrawing drawing={drawing!} over={[]}/></>)
    expect([...container.querySelectorAll<SVGPathElement>('path.drawn-words')].map(path => path.style.stroke)).toEqual(['var(--bg-elevated)', 'var(--pen-red)'])
    // Under the lens, where the card begins at 200 of this picture, and then over it.
    expect(top()).toBeGreaterThan(200)
    rerender(<><div id="card" ref={node => { over[0]!.current = node }}/><PictureAnswerDrawing drawing={drawing!} over={over}/></>)
    expect(top()).toBeLessThan(180)
  })

  it('moves a label to where it is read whole', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
    const shapes: AnswerDrawingShape[] = [{ kind: 'label', x: 0.97, y: 0.99, text: 'at the right edge' }]
    const { container, rerender } = render(<PictureAnswerDrawing drawing={{ place: 'picture', shapes }}/>)
    const within = (width: number, height: number) => {
      const [left, top, right, bottom] = ink(container.querySelector('path.drawn-words')!)
      expect(left).toBeGreaterThan(0); expect(top).toBeGreaterThan(0); expect(right).toBeLessThan(width); expect(bottom).toBeLessThan(height)
    }
    within(1000, 500)
    rerender(<AnswerDrawing drawing={{ place: 'card', shapes }}/>)
    within(600, 616)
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
