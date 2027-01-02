// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { MarkAnswerCard, markAnswerPlacement } from './components/MarkAnswerCard'
import { initializeI18n } from './i18n'

const mark = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 }
const drawn = (text: string) =>
  text + '\n\n```solum-drawing\n' + JSON.stringify({
    place: 'card',
    shapes: [
      { kind: 'line', from: { x: 0.1, y: 0.2 }, to: { x: 0.5, y: 0.2 } },
      { kind: 'label', x: 0.2, y: 0.3, text: 'lens' },
    ],
  }) + '\n```'
const answer = drawn('The lamp shines through the panel.')
const pictureDrawn = (text: string) =>
  text + '\n\n```solum-drawing\n' + JSON.stringify({
    place: 'picture',
    shapes: [
      { kind: 'line', from: { x: 0.1, y: 0.2 }, to: { x: 0.5, y: 0.2 } },
      { kind: 'circle', x: 0.5, y: 0.5, r: 0.2 },
      { kind: 'label', x: 0.2, y: 0.3, text: 'lens' },
    ],
  }) + '\n```'
const pictureAnswer = pictureDrawn('The lamp shines through the panel.')

const writeText = vi.fn(async (_: string) => {})
const created = { record: { id: 'note-1', type: 'note', title: 'x' } }

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  writeText.mockClear()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  Object.assign(document.defaultView!, { PointerEvent: class extends MouseEvent { pointerId = 1 } })
  vi.spyOn(api, 'create').mockResolvedValue(created as never)
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks()
  act(() => initializeI18n().setPreference('en'))
})

const renderCard = (props: Partial<Parameters<typeof MarkAnswerCard>[0]> = {}) => {
  const onClose = vi.fn(), onNextQuestion = vi.fn()
  const view = render(<MarkAnswerCard mark={mark} question="How does this work?" text={answer} onClose={onClose} onNextQuestion={onNextQuestion} {...props} />)
  const card = screen.getByRole('region', { name: 'Answer beside the mark' })
  return { view, card, onClose, onNextQuestion }
}

describe('the answer card beside the mark', () => {
  it('shows the question, then the sentences, then the drawn answer with its parts read aloud, and loads nothing', () => {
    const { card } = renderCard({ identity: { assistantName: 'Solum', assistantIcon: 'solum' }, modelName: 'Fixture Model' })
    expect(card.textContent).toContain('How does this work?')
    expect(card.textContent).toContain('The lamp shines through the panel.')
    expect(card.textContent).toContain('Fixture Model')
    const text = card.querySelector('.mark-answer-text')!, figure = card.querySelector('figure.answer-drawing')!
    // First the sentences and then the drawing.
    expect(text.compareDocumentPosition(figure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The raw drawing block never shows as text.
    expect(card.textContent).not.toContain('solum-drawing')
    // VoiceOver reads the drawing as an ordered list of its parts.
    const parts = within(card).getByRole('list', { name: 'Parts of the drawing' })
    expect(within(parts).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Line from 10%, 20% to 50%, 20%',
      'Label “lens” at 20%, 30%',
    ])
    // Nothing is loaded or linked from what a model wrote.
    expect(card.querySelectorAll('script,img,a,iframe,image,foreignObject')).toHaveLength(0)
    expect(card.querySelector('[href],[src]')).toBeNull()
    // A card-placed drawing stays in the card and makes no overlay on any picture.
    expect(document.querySelector('.answer-on-picture')).toBeNull()
    expect(card.getAttribute('data-drawing-place')).toBe('card')
  })

  it('stands beside the mark on the side of the picture that has room', () => {
    expect(markAnswerPlacement({ x: 0.1, y: 0.1, width: 0.2, height: 0.2 })).toEqual({ side: 'right', low: false })
    expect(markAnswerPlacement({ x: 0.7, y: 0.7, width: 0.2, height: 0.2 })).toEqual({ side: 'left', low: true })
    const left = renderCard().card as HTMLElement
    expect(left.style.left).not.toBe('')
    expect(left.style.top).not.toBe('')
    expect(left.getAttribute('data-side')).toBe('right')
    cleanup()
    const right = renderCard({ mark: { x: 0.6, y: 0.6, width: 0.3, height: 0.3 } }).card as HTMLElement
    expect(right.style.right).not.toBe('')
    expect(right.style.bottom).not.toBe('')
    expect(right.getAttribute('data-side')).toBe('left')
  })

  it('is moved by dragging its handle or with the arrow keys, and Home puts it back', () => {
    const { card } = renderCard()
    const handle = within(card).getByRole('button', { name: 'Move the answer' })
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect((card as HTMLElement).style.transform).toBe('translate(16px, 0px)')
    fireEvent.keyDown(handle, { key: 'ArrowDown' })
    expect((card as HTMLElement).style.transform).toBe('translate(16px, 16px)')
    fireEvent.pointerDown(handle, { clientX: 10, clientY: 10, button: 0, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 30, clientY: 25, pointerId: 1 })
    fireEvent.pointerUp(handle, { clientX: 30, clientY: 25, pointerId: 1 })
    expect((card as HTMLElement).style.transform).toBe('translate(36px, 31px)')
    fireEvent.pointerMove(handle, { clientX: 90, clientY: 90, pointerId: 1 })
    expect((card as HTMLElement).style.transform).toBe('translate(36px, 31px)')
    fireEvent.keyDown(handle, { key: 'Home' })
    expect((card as HTMLElement).style.transform).toBe('translate(0px, 0px)')
  })

  it('is made larger and small again, and closes by its button or Escape without closing the window behind it', () => {
    const parent = vi.fn()
    render(<div onKeyDown={parent}><MarkAnswerCard mark={mark} question="Q" text={answer} onClose={() => parent('closed')} onNextQuestion={vi.fn()} /></div>)
    const card = screen.getByRole('region', { name: 'Answer beside the mark' }) as HTMLElement
    const enlarge = within(card).getByRole('button', { name: 'Enlarge' })
    fireEvent.click(enlarge)
    expect(card.getAttribute('data-expanded')).toBe('true')
    expect(within(card).getByRole('button', { name: 'Make smaller' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(card).getByRole('button', { name: 'Make smaller' }))
    expect(card.getAttribute('data-expanded')).toBeNull()
    expect(within(card).getByRole('button', { name: 'Enlarge' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(within(card).getByRole('button', { name: 'Close the answer' }))
    expect(parent).toHaveBeenCalledWith('closed')
    // Escape inside the card closes it, and does not reach the conversation or the Timeline behind it.
    parent.mockClear()
    fireEvent.keyDown(within(card).getByRole('button', { name: 'Enlarge' }), { key: 'Escape' })
    expect(parent).toHaveBeenCalledExactlyOnceWith('closed')
  })

  it('copies the sentences and the parts in words, never the raw drawing block', () => {
    const { card } = renderCard()
    fireEvent.click(within(card).getByRole('button', { name: 'Copy answer' }))
    expect(writeText).toHaveBeenCalledExactlyOnceWith('The lamp shines through the panel.\n\nLine from 10%, 20% to 50%, 20%\nLabel “lens” at 20%, 30%')
  })

  it('saves the answer as a note, says so, and keeps the button off once it is saved', async () => {
    const { card } = renderCard()
    const save = within(card).getByRole<HTMLButtonElement>('button', { name: 'Save as note' })
    fireEvent.click(save)
    await waitFor(() => expect(api.create).toHaveBeenCalledExactlyOnceWith({
      type: 'note', title: 'How does this work?', provenance: 'user_direct',
      body: 'The lamp shines through the panel.\n\nLine from 10%, 20% to 50%, 20%\nLabel “lens” at 20%, 30%',
    }))
    await within(card).findByText('Saved as a note.')
    await waitFor(() => expect(save.disabled).toBe(true))
    fireEvent.click(save)
    expect(api.create).toHaveBeenCalledTimes(1)
  })

  it('shows why a note could not be saved and lets the person try again', async () => {
    vi.mocked(api.create).mockRejectedValueOnce(new Error('Invented failure'))
    const { card } = renderCard()
    const save = within(card).getByRole<HTMLButtonElement>('button', { name: 'Save as note' })
    fireEvent.click(save)
    await within(card).findByRole('alert')
    expect(within(card).getByRole('alert').textContent).toContain('Invented failure')
    await waitFor(() => expect(save.disabled).toBe(false))
    expect(within(card).queryByText('Saved as a note.')).toBeNull()
    fireEvent.click(save)
    await within(card).findByText('Saved as a note.')
    expect(api.create).toHaveBeenCalledTimes(2)
  })

  it('offers a next question on the same mark, unless the draft cannot take it yet', () => {
    const { card, onNextQuestion, view } = renderCard()
    fireEvent.click(within(card).getByRole('button', { name: 'Ask another question about this part' }))
    expect(onNextQuestion).toHaveBeenCalledOnce()
    view.rerender(<MarkAnswerCard mark={mark} question="Q" text={answer} nextDisabled onClose={vi.fn()} onNextQuestion={onNextQuestion} />)
    expect(within(screen.getByRole('region', { name: 'Answer beside the mark' })).getByRole<HTMLButtonElement>('button', { name: 'Ask another question about this part' }).disabled).toBe(true)
  })

  it('keeps an unfinished drawing block out of the text while the answer streams and adds the drawing once it is whole', () => {
    const partial = 'The lamp shines through the panel.\n\n```solum-drawing\n{"place":"card","shapes":[{"kind":"line","from":{"x":0.1,"y":0.2}'
    const { card, view } = renderCard({ text: partial, running: true })
    expect((card as HTMLElement).getAttribute('aria-busy')).toBe('true')
    expect(card.textContent).toContain('The lamp shines through the panel.')
    expect(card.textContent).not.toContain('solum-drawing')
    expect(card.querySelector('figure.answer-drawing')).toBeNull()
    expect(within(card).getByRole('status').textContent).toBe('Answering…')
    expect(within(card).getByRole<HTMLButtonElement>('button', { name: 'Save as note' }).disabled).toBe(true)
    expect(within(card).queryByRole('button', { name: 'Ask another question about this part' })).toBeNull()
    // The drawing appears when the block is complete; the sentences do not change.
    view.rerender(<MarkAnswerCard mark={mark} question="Q" text={answer} running onClose={vi.fn()} onNextQuestion={vi.fn()} status="Answering…" />)
    expect(card.textContent).toContain('The lamp shines through the panel.')
    expect(card.querySelector('figure.answer-drawing')).toBeTruthy()
  })

  it('does not offer to save an answer that private mode covers as a note', () => {
    const { card } = renderCard({ allowNote: false })
    expect(within(card).queryByRole('button', { name: 'Save as note' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Copy answer' })).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Ask another question about this part' })).toBeTruthy()
  })

  it('shows what the answer is doing, and marks an answer that was cut off', () => {
    const { card, view } = renderCard({ text: '', running: true, status: 'Thinking…' })
    expect(within(card).getByRole('status').textContent).toBe('Thinking…')
    view.rerender(<MarkAnswerCard mark={mark} question="Q" text="Half of it." running={false} incomplete onClose={vi.fn()} onNextQuestion={vi.fn()} />)
    expect(within(card).getByText('This answer is not complete.')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Enlarge' })).toBeTruthy()
    // One that the user stopped is as long as they wanted it.
    view.rerender(<MarkAnswerCard mark={mark} question="Q" text="Half of it." status="Stopped" onClose={vi.fn()} onNextQuestion={vi.fn()} />)
    expect(within(card).getByRole('status').textContent).toBe('Stopped')
    expect(within(card).queryByText('This answer is not complete.')).toBeNull()
  })

  it('lays a picture-placed drawing over the picture itself, not in the card body, and still reads its parts aloud', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
    const { card } = renderCard({ text: pictureAnswer })
    // The card body has no canvas of its own for this drawing.
    expect(card.getAttribute('data-drawing-place')).toBe('picture')
    expect(card.querySelector('figure.answer-drawing')).toBeNull()
    expect(card.querySelector('.answer-on-picture')).toBeNull()
    // The shapes lie over the picture, in the picture's own box: 1000×500 here.
    const overlay = document.querySelector('.answer-on-picture') as HTMLElement
    expect(overlay).toBeTruthy()
    expect(overlay.parentElement).toBe(card.parentElement)
    const svg = overlay.querySelector('svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 1000 500')
    const line = svg.querySelector('line')!
    expect([line.getAttribute('x1'), line.getAttribute('y1'), line.getAttribute('x2'), line.getAttribute('y2')]).toEqual(['100', '100', '500', '100'])
    const circle = svg.querySelector('circle')!
    expect([circle.getAttribute('cx'), circle.getAttribute('cy'), circle.getAttribute('r')]).toEqual(['500', '250', '100'])
    expect(svg.querySelector('text')!.textContent).toBe('lens')
    // VoiceOver still reads the drawing as an ordered list of its parts from the card.
    const parts = within(card).getByRole('list', { name: 'Parts of the drawing' })
    expect(within(parts).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Line from 10%, 20% to 50%, 20%',
      'Circle at 50%, 50% with radius 20%',
      'Label “lens” at 20%, 30%',
    ])
    // The raw block never shows as text, and nothing is loaded or linked.
    expect(card.textContent).not.toContain('solum-drawing')
    expect(overlay.querySelectorAll('script,img,a,iframe,image,foreignObject')).toHaveLength(0)
    expect(overlay.querySelector('[href],[src]')).toBeNull()
    // Copying still carries the sentences and the parts in words.
    fireEvent.click(within(card).getByRole('button', { name: 'Copy answer' }))
    expect(writeText).toHaveBeenCalledExactlyOnceWith('The lamp shines through the panel.\n\nLine from 10%, 20% to 50%, 20%\nCircle at 50%, 50% with radius 20%\nLabel “lens” at 20%, 30%')
  })

  it('adds the picture-placed drawing to the picture once the block is whole, never while it is arriving', () => {
    const partial = 'The lamp shines through the panel.\n\n```solum-drawing\n{"place":"picture","shapes":[{"kind":"line","from":{"x":0.1,"y":0.2}'
    const { card, view } = renderCard({ text: partial, running: true })
    expect(document.querySelector('.answer-on-picture')).toBeNull()
    expect(card.querySelector('figure.answer-drawing')).toBeNull()
    expect(card.textContent).not.toContain('solum-drawing')
    view.rerender(<MarkAnswerCard mark={mark} question="Q" text={pictureAnswer} running onClose={vi.fn()} onNextQuestion={vi.fn()} status="Answering…" />)
    expect(document.querySelector('.answer-on-picture')).toBeTruthy()
    expect(card.querySelector('figure.answer-drawing')).toBeNull()
    expect(within(card).getByRole('list', { name: 'Parts of the drawing' })).toBeTruthy()
  })

  it('removes the picture drawing with the card, and keeps it beside a private answer that cannot be saved as a note', () => {
    const { card, view } = renderCard({ text: pictureAnswer, allowNote: false })
    expect(document.querySelector('.answer-on-picture')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Save as note' })).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Close the answer' }))
    // Closing unmounts the card in Timeline; a card that leaves takes the drawing on the picture with it.
    view.unmount()
    expect(document.querySelector('.answer-on-picture')).toBeNull()
  })
})
