// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap } from './api'
import { OneDbView } from './components/OneDbView'
import { useRowDrag } from './components/rowDrag'
import { pointer } from './rowPointer'

const drop = vi.fn()
function Rows() {
  const list = useRef<HTMLOListElement>(null), { hold } = useRowDrag(list, 'rows', drop)
  return <ol ref={list}>{['a', 'b'].map(id => <li key={id} data-id={id} onPointerDown={event => hold(event, id)}>{id}</li>)}</ol>
}
const scroller = () => screen.getByTestId('scrolls')
// jsdom lays nothing out: what scrolls is 400 high, from 100 to 500, with 1000 in it.
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return (this === scroller() ? { left: 0, right: 300, top: 100, bottom: 500 } : { left: 0, right: 300, top: 100, bottom: 200, height: 100 }) as DOMRect })
  for (const [name, size] of [['scrollHeight', 1000], ['clientHeight', 400]] as const) vi.spyOn(Element.prototype, name, 'get').mockImplementation(function (this: Element) { return this === scroller() ? size : 0 })
  document.elementFromPoint = () => screen.getAllByText('a').at(-1)!
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); delete (document as Partial<Document>).elementFromPoint })
const wait = (ms = 200) => { act(() => { vi.advanceTimersByTime(ms) }); return scroller().scrollTop }

it('scrolls what the rows are in while one is held near its edge, and stops with the drag', () => {
  render(<div data-testid="scrolls" style={{ overflowY: 'auto' }}><Rows/></div>)
  pointer('down', screen.getByText('b'), 10, 490); expect(wait()).toBe(0)
  pointer('move', window, 10, 300); expect(wait()).toBe(0)
  pointer('move', window, 10, 495); const slow = wait(); expect(slow).toBeGreaterThan(50)
  // Beside it is somewhere else.
  pointer('move', window, 400, 495); expect(wait()).toBe(slow)
  pointer('move', window, 10, 90); expect(wait(100)).toBeLessThan(slow)
  pointer('move', window, 10, 495); const before = wait(); pointer('up', window, 10, 495)
  expect(drop).toHaveBeenCalledOnce(); expect(wait()).toBe(before)
})

it('scrolls the board of One DB in the same way, and marks the column that is below the pointer by then', () => {
  const record = { id: 'r', type: 'task', title: 'Card', body: '', status: 'todo', priority: 'medium', createdAt: '2026-07-01T10:00:00.000Z', updatedAt: '2026-07-01T10:00:00.000Z', tags: [], properties: {}, attachments: [], partOf: [], blockedBy: [], provenance: { source: 'user' } }
  const data = { workspaceKey: 'k', workspaceDir: '/w', settings: DEFAULT_SOLUM_SETTINGS, records: [record], captures: { total: 0 }, savedViews: [], evaluatedDashboards: [], dashboards: [], jobs: [], models: [] } as unknown as Bootstrap
  vi.spyOn(api, 'update')
  render(<div data-testid="scrolls" style={{ overflowY: 'auto' }}><OneDbView data={data} refresh={async () => {}} savedId={undefined} setSavedId={() => {}}/></div>)
  fireEvent.click(screen.getByRole('radio', { name: 'Board' }))
  const column = (name: string) => screen.getByRole('region', { name })
  document.elementFromPoint = () => column('To Do')
  pointer('down', screen.getByRole('button', { name: 'Card' }), 10, 300); pointer('move', window, 10, 495)
  expect(wait()).toBeGreaterThan(50)
  document.elementFromPoint = () => column('Done'); fireEvent.scroll(scroller())
  expect(column('Done').dataset.dragging).toBe('true')
  pointer('cancel', window, 10, 495); const end = scroller().scrollTop; expect(wait()).toBe(end)
})
