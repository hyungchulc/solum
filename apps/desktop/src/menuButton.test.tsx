// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bestMatch, MenuButton, MenusInFlow, type MenuEntry } from './components/MenuButton'

afterEach(() => { cleanup(); vi.useRealTimers() })

const programs: MenuEntry[] = [
  { id: 'quota', label: 'Quota', line: 'Uses the program with the most left until its reset.', checked: false },
  { id: 'claude', label: 'Claude Code', checked: false }, { id: 'codex', label: 'Codex', checked: true }, { id: 'grok', label: 'Grok CLI', checked: false, disabled: true },
  { id: 'cursor-agent', label: 'Grok Build', checked: false }, { id: 'connect', label: 'Connect another…', apart: true },
]
const show = (entries = programs, more = {}) => { const choose = vi.fn(), around = vi.fn(); render(<div onKeyDown={around}><MenuButton label="Provider" value="Codex" entries={entries} onChoose={choose} {...more}/></div>); return { choose, around } }
const button = () => screen.getByRole('button', { name: 'Provider: Codex' })
const marked = () => document.activeElement!.querySelector('.menu-row-name')!.firstChild!.textContent
const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key, ...(/^[a-z]$/i.test(key) && { code: 'Key' + key.toUpperCase() }), ...more })

describe('a menu button', () => {
  it('opens the choices on the one that is chosen, and says all of it to a screen reader', () => {
    show()
    expect([button().getAttribute('aria-haspopup'), button().getAttribute('aria-expanded')]).toEqual(['menu', 'false'])
    fireEvent.click(button())
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('menu', { name: 'Provider' }).id).toBe(button().getAttribute('aria-controls'))
    expect(screen.getAllByRole('menuitemradio').map(row => row.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false', 'false'])
    expect(screen.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Connect another…'])
    expect(marked()).toBe('Codex')
  })

  it('goes to the best match of the letters that are typed, and Return takes it and nothing before', () => {
    const { choose, around } = show()
    fireEvent.click(button())
    press('g'); expect(marked()).toBe('Grok CLI')
    for (const letter of 'rok') press(letter)
    press(' '); press('b'); expect(marked()).toBe('Grok Build')
    expect(choose).not.toHaveBeenCalled()
    press('Enter')
    expect(choose).toHaveBeenCalledExactlyOnceWith('cursor-agent')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button())
    // What is typed here is not meant for the view around it.
    expect(around).not.toHaveBeenCalled()
  })

  it('can also only open what can be done, where nothing is chosen', () => {
    const choose = vi.fn()
    render(<MenuButton label="Options for Notes" entries={[{ id: 'up', label: 'Move up', disabled: true }, { id: 'hide', label: 'Hide' }]} onChoose={choose}>…</MenuButton>)
    const opens = screen.getByRole('button', { name: 'Options for Notes' })
    expect(opens.textContent).toBe('…')
    fireEvent.click(opens)
    expect(screen.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Move up', 'Hide'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide' }))
    expect(choose).toHaveBeenCalledExactlyOnceWith('hide'); expect(document.activeElement).toBe(opens)
  })

  it('begins a new word after a moment', () => {
    vi.useFakeTimers()
    show(); fireEvent.click(button())
    press('c'); press('l'); expect(marked()).toBe('Claude Code')
    vi.setSystemTime(Date.now() + 1500)
    press('q'); expect(marked()).toBe('Quota')
  })

  it('knows the Latin letter of a key that writes Korean', () => {
    show(); fireEvent.click(button())
    press('ㅂ', { code: 'KeyQ' }); expect(marked()).toBe('Quota')
    expect(bestMatch(['Low', 'Medium', 'High'], ['ㅗ', 'h'])).toBe(2)
    expect(bestMatch(['낮음', '보통', '높음'], ['높'])).toBe(2)
    expect(bestMatch(['Low', 'Medium', 'High'], ['z'])).toBeUndefined()
  })

  it('moves with the arrows, Home and End, and takes nothing that is not available', () => {
    const { choose } = show()
    fireEvent.keyDown(button(), { key: 'ArrowDown' })
    expect(marked()).toBe('Codex')
    press('ArrowDown'); expect(marked()).toBe('Grok CLI')
    press('Enter'); expect(choose).not.toHaveBeenCalled(); expect(screen.getByRole('menu')).toBeTruthy()
    press('End'); expect(marked()).toBe('Connect another…')
    press('ArrowDown'); expect(marked()).toBe('Quota')
    press('ArrowUp'); press('Home'); expect(marked()).toBe('Quota')
    press(' '); expect(choose).toHaveBeenCalledExactlyOnceWith('quota')
  })

  it('leaves everything as it is with Escape or Tab, and after a press somewhere else', () => {
    const { choose } = show()
    for (const key of ['Escape', 'Tab']) {
      fireEvent.click(button()); press('Home'); press(key)
      expect(screen.queryByRole('menu')).toBeNull(); expect(document.activeElement).toBe(button())
    }
    fireEvent.click(button())
    fireEvent(document.body, new Event('pointerdown', { bubbles: true }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(choose).not.toHaveBeenCalled()
  })

  it('shows a switch beside the choices as one', () => {
    const { choose } = show([...programs.slice(0, 3), { id: 'fast', label: 'Fast mode', checked: true, isSwitch: true, apart: true }])
    fireEvent.click(button())
    // The menu still begins at the choice, not at the switch that is on.
    expect(marked()).toBe('Codex')
    const fast = screen.getByRole('menuitemcheckbox', { name: 'Fast mode' })
    expect(fast.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(fast); expect(choose).toHaveBeenCalledExactlyOnceWith('fast')
  })

  it('opens below its row in a window that is only as high as what is in it', () => {
    render(<MenusInFlow.Provider value><div data-testid="row"><MenuButton label="Provider" value="Codex" entries={programs} onChoose={vi.fn()}/></div></MenusInFlow.Provider>)
    fireEvent.click(button())
    expect(screen.getByTestId('row').contains(screen.getByRole('menu'))).toBe(true)
    // The window grows then, which closes nothing.
    fireEvent(window, new Event('resize'))
    expect(screen.getByRole('menu')).toBeTruthy()
  })
})
