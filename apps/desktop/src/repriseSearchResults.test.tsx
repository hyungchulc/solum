// @vitest-environment jsdom
import { useState } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MINIMUM_RESULTS_HEIGHT, RESULTS_PADDING, RepriseRecentSearchChips, RepriseSearchField, RepriseSearchFilters, RepriseSearchMatch,
  RepriseSearchResultGrid, RepriseSearchResults, formatAudioTimestamp,
} from './components/RepriseSearchResults'
import { initializeI18n } from './i18n'

const css = readFileSync(resolve(import.meta.dirname, 'components/repriseSearchResults.css'), 'utf8')

beforeEach(() => { initializeI18n().setPreference('en') })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks() })

describe('the Reprise search results viewport', () => {
  const results = (props: Partial<Parameters<typeof RepriseSearchResults>[0]> = {}) => (
    <RepriseSearchResults latestID="first" maxHeight={400} contentHeight={100} latest={<p>Latest answer</p>} {...props} />
  )

  it('keeps the viewport between 44px, the content and the maximum height', () => {
    const { container, rerender } = render(results({ hasHistory: true, history: <p>Earlier turns</p> }))
    const view = container.querySelector('.reprise-search-results') as HTMLElement
    expect(MINIMUM_RESULTS_HEIGHT).toBe(44)
    expect(RESULTS_PADDING).toBe(16)
    expect(view.style.height).toBe('100px')
    expect(view.getAttribute('data-scroll-bounce')).toBe('based-on-size')
    expect(container.querySelector('#search-history')!.textContent).toBe('Earlier turns')
    expect(container.querySelector('#first')!.textContent).toBe('Latest answer')
    // The latest section keeps the viewport minus its 32px of padding below a short follow-up.
    expect((container.querySelector('.reprise-search-latest') as HTMLElement).style.minHeight).toBe('68px')
    rerender(results({ contentHeight: 20 }))
    expect(view.style.height).toBe('44px')
    expect(parseFloat((container.querySelector('.reprise-search-latest') as HTMLElement).style.minHeight)).toBe(0)
    rerender(results({ contentHeight: 900, hasHistory: true }))
    expect(view.style.height).toBe('400px')
    expect((container.querySelector('.reprise-search-latest') as HTMLElement).style.minHeight).toBe('368px')
    expect(view.getAttribute('data-scroll-bounce')).toBe('always')
  })

  it('scrolls the latest answer to the top when it changes, and leaves the scroll alone when only the height grows', () => {
    const history = <p>Earlier turns</p>
    const { container, rerender } = render(results({ hasHistory: true, history }))
    const view = container.querySelector('.reprise-search-results') as HTMLElement
    const section = container.querySelector('#first') as HTMLElement
    Object.defineProperty(section, 'offsetTop', { value: 480, configurable: true })
    rerender(results({ latestID: 'answer-two', hasHistory: true, history }))
    const second = container.querySelector('#answer-two') as HTMLElement
    expect(second).toBe(section)
    expect(view.scrollTop).toBe(480)
    // Reading earlier turns must not snap back when the latest answer grows.
    view.scrollTop = 12
    rerender(results({ latestID: 'answer-two', contentHeight: 900, hasHistory: true, history }))
    expect(view.scrollTop).toBe(12)
    Object.defineProperty(second, 'offsetTop', { value: 700, configurable: true })
    rerender(results({ latestID: 'answer-three', contentHeight: 900, hasHistory: true, history }))
    expect(container.querySelector('#answer-three')).toBe(section)
    expect(view.scrollTop).toBe(700)
    expect(view.getAttribute('data-latest')).toBe('answer-three')
  })

  it('measures its padded content and reports changes of more than one pixel', () => {
    const callbacks: ResizeObserverCallback[] = []
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback) }
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const onContentHeightChange = vi.fn()
    const { container } = render(<RepriseSearchResults latestID="only" maxHeight={400} onContentHeightChange={onContentHeightChange} latest={<p>Answer</p>} />)
    const view = container.querySelector('.reprise-search-results') as HTMLElement
    const stack = container.querySelector('.reprise-search-stack') as HTMLElement
    expect(callbacks).toHaveLength(1)
    const notify = (entry: Partial<ResizeObserverEntry>) =>
      act(() => { callbacks[0]!([{ target: stack, ...entry } as unknown as ResizeObserverEntry], {} as ResizeObserver) })
    // A content box of 160px plus 16px padding on each side is the 192px Reprise measures.
    notify({ contentRect: { height: 160 } as DOMRectReadOnly })
    expect(onContentHeightChange).toHaveBeenCalledWith(192)
    expect(view.style.height).toBe('192px')
    // One pixel more is within tolerance and is not reported again; two is.
    notify({ contentRect: { height: 161 } as DOMRectReadOnly })
    expect(onContentHeightChange).toHaveBeenCalledTimes(1)
    notify({ borderBoxSize: [{ blockSize: 260, inlineSize: 300 } as ResizeObserverSize], contentRect: { height: 228 } as DOMRectReadOnly })
    expect(onContentHeightChange).toHaveBeenLastCalledWith(260)
    expect(view.style.height).toBe('260px')
    expect(onContentHeightChange).toHaveBeenCalledTimes(2)
  })

  it('keeps the caller-owned content height when one is given', () => {
    const callbacks: ResizeObserverCallback[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback) }
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    })
    const onContentHeightChange = vi.fn()
    const { container } = render(<RepriseSearchResults latestID="only" maxHeight={400} contentHeight={120} onContentHeightChange={onContentHeightChange} latest={<p>Answer</p>} />)
    const view = container.querySelector('.reprise-search-results') as HTMLElement
    const stack = container.querySelector('.reprise-search-stack') as HTMLElement
    act(() => { callbacks[0]!([{ target: stack, contentRect: { height: 300 } } as unknown as ResizeObserverEntry], {} as ResizeObserver) })
    expect(onContentHeightChange).toHaveBeenCalledWith(332)
    // The height stays what the caller holds until it passes the new one back.
    expect(view.style.height).toBe('120px')
  })
})

describe('the search field', () => {
  function Harness({ onFocusChange, onSubmit }: { onFocusChange?: (focused: boolean) => void; onSubmit: (value: string) => void }) {
    const [value, setValue] = useState('before commit')
    const [focused, setFocused] = useState(false)
    return (
      <>
        <RepriseSearchField
          value={value}
          onChange={setValue}
          focused={focused}
          onFocusChange={next => { setFocused(next); onFocusChange?.(next) }}
          placeholder="Search your memory"
          onSubmit={() => onSubmit(value)}
        />
        <button type="button" onClick={() => setFocused(true)}>Focus</button>
      </>
    )
  }

  it('commits the text, puts the caret at the end and leaves focus on Return', () => {
    const onSubmit = vi.fn(), onFocusChange = vi.fn()
    render(<Harness onSubmit={onSubmit} onFocusChange={onFocusChange} />)
    const input = screen.getByRole('textbox', { name: 'Search your memory' }) as HTMLInputElement
    expect(input.placeholder).toBe('Search your memory')
    fireEvent.click(screen.getByRole('button', { name: 'Focus' }))
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'Find the earlier memory' } })
    expect(input.value).toBe('Find the earlier memory')
    input.setSelectionRange(0, input.value.length)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('Find the earlier memory')
    expect(onFocusChange).toHaveBeenLastCalledWith(false)
    expect(input.selectionStart).toBe(input.value.length)
    expect(document.activeElement).not.toBe(input)
  })

  it('does not submit on Return while an input method is composing text', () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)
    const input = screen.getByRole('textbox', { name: 'Search your memory' })
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(input, { key: 'a' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})

describe('the recent search chips', () => {
  it('shows the recent queries and opens or forgets one', () => {
    const onOpen = vi.fn(), onForget = vi.fn()
    const { rerender } = render(<RepriseRecentSearchChips queries={['meeting notes', 'café']} onOpen={onOpen} />)
    expect(screen.getByRole('group', { name: 'Recent searches' })).toBeTruthy()
    const chip = screen.getByRole('button', { name: 'meeting notes' })
    expect(chip.getAttribute('title')).toBe('meeting notes')
    fireEvent.click(chip)
    expect(onOpen).toHaveBeenCalledWith('meeting notes')
    expect(screen.queryByRole('button', { name: 'Forget meeting notes' })).toBeNull()
    rerender(<RepriseRecentSearchChips queries={['meeting notes', 'café']} onOpen={onOpen} onForget={onForget} />)
    fireEvent.click(screen.getByRole('button', { name: 'Forget meeting notes' }))
    expect(onForget).toHaveBeenCalledWith('meeting notes')
    rerender(<RepriseRecentSearchChips queries={[]} onOpen={onOpen} onForget={onForget} />)
    expect(screen.queryByRole('group', { name: 'Recent searches' })).toBeNull()
  })
})

describe('the app filter and recordings toggle', () => {
  it('lists all apps and the apps with memories, and toggles recordings only', () => {
    const onAppFilterChange = vi.fn(), onAudioOnlyChange = vi.fn()
    const filters = (props: Partial<Parameters<typeof RepriseSearchFilters>[0]> = {}) => (
      <RepriseSearchFilters apps={['Notes', 'Safari']} appFilter={null} onAppFilterChange={onAppFilterChange} audioOnly={false} onAudioOnlyChange={onAudioOnlyChange} {...props} />
    )
    const { rerender } = render(filters())
    const select = screen.getByRole('combobox', { name: 'Apps' }) as HTMLSelectElement
    expect([...select.options].map(option => option.textContent)).toEqual(['All apps', 'Notes', 'Safari'])
    expect(select.value).toBe('')
    fireEvent.change(select, { target: { value: 'Safari' } })
    expect(onAppFilterChange).toHaveBeenCalledWith('Safari')
    fireEvent.change(select, { target: { value: '' } })
    expect(onAppFilterChange).toHaveBeenLastCalledWith(null)
    const audio = screen.getByRole('button', { name: 'Meetings' })
    expect(audio.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(audio)
    expect(onAudioOnlyChange).toHaveBeenCalledWith(true)
    // A chosen app that is not in the list stays shown.
    rerender(filters({ appFilter: 'Mail', audioOnly: true }))
    expect([...select.options].map(option => option.textContent)).toEqual(['All apps', 'Mail', 'Notes', 'Safari'])
    expect(select.value).toBe('Mail')
    expect(audio.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('the citation result grid', () => {
  const at = Date.parse('2027-01-02T10:00:00Z')
  const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at)
  const matches: RepriseSearchMatch[] = [
    { id: 'rec', appName: 'Zoom', windowTitle: 'Weekly call', timestamp: at, kind: 'meeting', audioDuration: 65 },
    { id: 'a', appName: 'Notes', windowTitle: 'Budget', timestamp: at, thumbnailUrl: 'data:image/webp;base64,QUJD' },
    { id: 'b', appName: 'Safari', timestamp: at, thumbnailUrl: 'data:image/webp;base64,REVG' },
  ]

  it('shows recordings as rows above the picture cards, with count, citation and selection', () => {
    const onOpen = vi.fn()
    const { container, rerender } = render(
      <RepriseSearchResultGrid matches={matches} citations={{ a: 'Evidence 2' }} selectedId="a" onOpen={onOpen} />,
    )
    expect(container.querySelector('.reprise-search-count')!.textContent).toBe('Results (3)')
    const recording = container.querySelector('.reprise-search-recording') as HTMLButtonElement
    expect(recording.textContent).toContain('Weekly call')
    expect(recording.textContent).toContain(when)
    expect(recording.textContent).toContain('1:05')
    expect(recording.getAttribute('data-open')).toBe('false')
    expect(recording.querySelector('.reprise-search-recording-tail svg')!.getAttribute('class')).toContain('chevron-right')
    expect(container.querySelectorAll('.reprise-search-divider')).toHaveLength(1)
    fireEvent.click(recording)
    expect(onOpen).toHaveBeenCalledWith(matches[0])

    const cards = [...container.querySelectorAll('.reprise-search-card')] as HTMLButtonElement[]
    expect(cards).toHaveLength(2)
    expect(cards[0]!.querySelector('.reprise-search-match-title')!.textContent).toBe('Budget')
    expect(cards[0]!.querySelector('img')!.getAttribute('src')).toBe('data:image/webp;base64,QUJD')
    expect(cards[0]!.querySelector('.reprise-search-citation')!.textContent).toBe('Evidence 2')
    expect(cards[0]!.querySelector('.reprise-search-card-meta')!.textContent).toContain('Notes')
    expect(cards[0]!.querySelector('.reprise-search-card-meta')!.textContent).toContain(when)
    expect(cards[0]!.getAttribute('data-selected')).toBe('true')
    expect(cards[0]!.getAttribute('aria-current')).toBe('true')
    // A card without a window title is named by its app, and has no citation.
    expect(cards[1]!.querySelector('.reprise-search-match-title')!.textContent).toBe('Safari')
    expect(cards[1]!.querySelector('.reprise-search-citation')).toBeNull()
    expect(cards[1]!.getAttribute('data-selected')).toBe('false')
    expect(cards[1]!.getAttribute('aria-current')).toBeNull()
    fireEvent.click(cards[1]!)
    expect(onOpen).toHaveBeenLastCalledWith(matches[2])

    rerender(<RepriseSearchResultGrid matches={matches} openRecordingId="rec" />)
    const open = container.querySelector('.reprise-search-recording') as HTMLButtonElement
    expect(open.getAttribute('data-open')).toBe('true')
    expect(open.getAttribute('aria-current')).toBe('true')
    expect(open.querySelector('.reprise-search-recording-tail svg')!.getAttribute('class')).toContain('volume-2')
  })

  it('names a recording without a title and leaves the picture frame blank without a picture', () => {
    const { container } = render(
      <RepriseSearchResultGrid matches={[{ id: 'r', appName: 'Zoom', timestamp: at, kind: 'meeting' }]} />,
    )
    expect(container.querySelector('.reprise-search-recording .reprise-search-match-title')!.textContent).toBe('Recording')
    expect(container.querySelector('.reprise-search-recording-tail')!.textContent).toBe('')
    cleanup()
    const blank = render(<RepriseSearchResultGrid matches={[{ id: 'p', appName: 'Notes', timestamp: at }]} />)
    expect(blank.container.querySelector('.reprise-search-thumb')!.querySelector('img')).toBeNull()
  })

  it('says nothing matched when there is a query, and otherwise shows what the caller gave', () => {
    const { container, rerender } = render(<RepriseSearchResultGrid matches={[]} query="nothing" />)
    expect(container.textContent).toBe('Nothing matches “nothing”.')
    rerender(<RepriseSearchResultGrid matches={[]} empty={<p>No recent searches</p>} />)
    expect(container.textContent).toBe('No recent searches')
    rerender(<RepriseSearchResultGrid matches={[]} />)
    expect(container.textContent).toBe('')
  })

  it('formats a recording duration as Reprise does', () => {
    expect(formatAudioTimestamp(0)).toBe('0:00')
    expect(formatAudioTimestamp(9)).toBe('0:09')
    expect(formatAudioTimestamp(65)).toBe('1:05')
    expect(formatAudioTimestamp(3599)).toBe('59:59')
    expect(formatAudioTimestamp(3600)).toBe('1:00:00')
    expect(formatAudioTimestamp(359_999)).toBe('99:59:59')
    expect(formatAudioTimestamp(400_000)).toBe('99:59:59')
    expect(formatAudioTimestamp(-1)).toBe('0:00')
    expect(formatAudioTimestamp(Number.NaN)).toBe('0:00')
  })
})

describe('the search results stylesheet', () => {
  it('uses semantic colors only and keeps the Reprise layout measurements', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i)
    for (const token of ['var(--accent)', 'var(--accent-soft)', 'var(--label-primary)', 'var(--label-secondary)', 'var(--label-tertiary)', 'var(--separator)', 'var(--fill-subtle)', 'var(--fill-active)']) {
      expect(css).toContain(token)
    }
    // Adaptive grid of 180px columns, 12px apart with 14px between rows, 1.6 pictures, 160px chips.
    expect(css).toContain('grid-template-columns: repeat(auto-fill, minmax(180px, 1fr))')
    expect(css).toContain('gap: 14px 12px')
    expect(css).toContain('aspect-ratio: 1.6 / 1')
    expect(css).toContain('max-inline-size: 160px')
    expect(css).toContain('border-radius: 999px')
    expect(css).toContain('padding: 16px')
    expect(css).toContain('gap: 16px')
    // A 1px tinted outline, and 2px accent when the card is selected; the chip capsule is a soft glass surface.
    expect(css).toContain('color-mix(in srgb, var(--label-primary) 8%, transparent)')
    expect(css).toContain('inset 0 0 0 2px var(--accent)')
    expect(css).toContain('border: 1px solid var(--separator)')
  })
})
