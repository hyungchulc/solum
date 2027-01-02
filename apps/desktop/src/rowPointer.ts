import { fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

/** For tests of `useRowDrag`. jsdom lays nothing out, so here each row is 88 high with a gap of 12, and what is right of 500 is not the list. */
export function layRows(list: () => HTMLElement) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const top = [...list().children].indexOf(this) * 100
    return { top, bottom: top + 88, height: 88 } as DOMRect
  })
  document.elementFromPoint = x => x < 500 ? list() : document.body
}

/** The same for the cards of the dashboard (see `useCardBoard`): the row is this wide, and a card as high as it was made, or else as its content. Both can be changed later. */
export function layBoard(board: { width: number; height: (card: HTMLElement) => number }) {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) { return this.classList.contains('first-grid') ? board.width : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.cardId ? parseInt(this.style.blockSize) || board.height(this) : 0 })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ left: 0, top: 0, right: board.width, bottom: 0, width: board.width, height: 0 }) as DOMRect)
  return board
}

/** This jsdom has no PointerEvent, and `fireEvent.pointerMove` then sends one without coordinates, buttons and id. */
export function pointer(kind: 'down' | 'move' | 'up' | 'cancel', target: Element | Window, clientX: number, clientY: number, { pointerId = 1, pointerType = 'mouse', ...more } = {} as { pointerId?: number; pointerType?: string } & MouseEventInit) {
  const event = new MouseEvent('pointer' + kind, { bubbles: true, cancelable: true, buttons: kind === 'up' ? 0 : 1, clientX, clientY, ...more })
  fireEvent(target, Object.assign(event, { pointerId, pointerType }))
}
