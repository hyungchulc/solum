// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeContextMenu, ContextMenuArea, ContextMenuLayer, contextMenuOpen, installContextMenu, keepsNativeMenu, openContextMenu, type ContextMenuItems } from './contextMenu'
import { initializeI18n } from './i18n'

let stop: (() => void) | undefined
const packaged = (onRefresh = vi.fn()) => { stop = installContextMenu({ development: false, onRefresh }); return onRefresh }
const select = (node: Node) => {
  const range = document.createRange()
  range.selectNodeContents(node)
  const selection = window.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
}

beforeEach(() => { act(() => { initializeI18n().setPreference('en') }) })
afterEach(() => { cleanup(); stop?.(); stop = undefined; window.getSelection()?.removeAllRanges(); vi.restoreAllMocks() })

const Thing = ({ items }: { items: () => ContextMenuItems }) => <ContextMenuArea as="button" items={items}>A record</ContextMenuArea>

describe('the packaged app refuses the menu of the web view', () => {
  it('everywhere but text and selected text', () => {
    packaged()
    const { container } = render(<div data-testid="plain"><textarea aria-label="message"/><input aria-label="name"/><input type="checkbox" aria-label="check"/><div aria-label="page" contentEditable suppressContentEditableWarning>text</div></div>)
    const press = (element: Element) => { const event = createEvent.contextMenu(element); fireEvent(element, event); return !event.defaultPrevented }
    expect(press(screen.getByTestId('plain'))).toBe(false)
    expect(press(screen.getByLabelText('check'))).toBe(false)
    // In text the menu of the system stays: Cut, Copy, Paste, Look Up and spelling are its own.
    expect(press(screen.getByLabelText('message'))).toBe(true)
    expect(press(screen.getByLabelText('name'))).toBe(true)
    expect(press(screen.getByLabelText('page'))).toBe(true)
  })

  it('keeps the menu of the system on selected text, and not on other text beside it', () => {
    packaged()
    render(<div><p data-testid="text">Hello selected world</p><p data-testid="other">Elsewhere</p></div>)
    const text = screen.getByTestId('text')
    select(text.firstChild!)
    expect(keepsNativeMenu({ target: text, clientX: 0, clientY: 0 })).toBe(true)
    expect(keepsNativeMenu({ target: screen.getByTestId('other'), clientX: 0, clientY: 0 })).toBe(false)
  })

  it('keeps the old menu in a build for development', () => {
    stop = installContextMenu({ development: true })
    const { container } = render(<div data-testid="plain">{'plain'}</div>)
    const event = createEvent.contextMenu(screen.getByTestId('plain'))
    fireEvent(screen.getByTestId('plain'), event)
    expect(event.defaultPrevented).toBe(false)
    expect(container.querySelector('[role="menu"]')).toBeNull()
  })
})

describe('Solum’s own menu', () => {
  it('opens on a thing that has one, runs what is chosen, and closes', async () => {
    packaged()
    const open = vi.fn(), rename = vi.fn()
    render(<><ContextMenuLayer/><Thing items={() => [{ id: 'open', label: 'Open', run: open }, { id: 'rename', label: 'Rename', run: rename }]}/></>)
    const event = createEvent.contextMenu(screen.getByRole('button', { name: 'A record' }), { clientX: 40, clientY: 60 })
    fireEvent(screen.getByRole('button', { name: 'A record' }), event)
    expect(event.defaultPrevented).toBe(true)
    const menu = screen.getByRole('menu')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Open', 'Rename'])
    expect(menu.style.left).toBe('40px'); expect(menu.style.top).toBe('60px')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(rename).toHaveBeenCalledExactlyOnceWith()
    expect(open).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('keeps the menu of the system inside an editable field of a thing', () => {
    packaged()
    render(<><ContextMenuLayer/><ContextMenuArea items={() => [{ id: 'open', label: 'Open', run: vi.fn() }]}><input aria-label="renaming"/></ContextMenuArea></>)
    const event = createEvent.contextMenu(screen.getByLabelText('renaming'))
    fireEvent(screen.getByLabelText('renaming'), event)
    expect(event.defaultPrevented).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens from the keyboard on what has the focus, moves with the arrows, skips a disabled item and goes back on Escape', () => {
    packaged()
    const open = vi.fn(), disabled = vi.fn()
    render(<><ContextMenuLayer/><Thing items={() => [{ id: 'open', label: 'Open', run: open }, { id: 'off', label: 'Off', disabled: true, run: disabled }, { id: 'rename', label: 'Rename', run: vi.fn() }]}/></>)
    const button = screen.getByRole('button', { name: 'A record' })
    button.focus()
    fireEvent.keyDown(button, { key: 'F10', shiftKey: true, code: 'F10' })
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Open' }))
    // The arrows go on the screen: the menu has the focus.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Off' }))
    expect(screen.getByRole('menuitem', { name: 'Off' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(disabled).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(screen.queryByRole('menu')).toBeNull()
    // Escape closes it and gives the focus back to the thing.
    fireEvent.keyDown(button, { key: 'F10', shiftKey: true, code: 'F10' })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button)
    // The Context Menu key opens it too.
    fireEvent.keyDown(button, { key: 'ContextMenu', code: 'ContextMenu' })
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }))
    expect(open).toHaveBeenCalledOnce()
  })

  it('is a menu with menu items that a screen reader reads, with its name when it has one', () => {
    packaged()
    render(<ContextMenuLayer/>)
    act(() => { openContextMenu({ x: 10, y: 20, label: 'A record', items: [{ id: 'a', label: 'Open', run: vi.fn() }, { id: 'b', label: 'Off', disabled: true }] }) })
    expect(screen.getByRole('menu', { name: 'A record' })).toBeTruthy()
    const items = screen.getAllByRole('menuitem')
    expect(items.map(item => item.textContent)).toEqual(['Open', 'Off'])
    expect(items[1]!.getAttribute('aria-disabled')).toBe('true')
    expect(items.every(item => item.tagName === 'BUTTON' && item.getAttribute('tabindex') === '-1')).toBe(true)
    act(() => closeContextMenu(false))
  })

  it('is drawn inside the dialog that is in front, so that it can be used there', () => {
    packaged()
    const { container } = render(<><dialog open data-testid="front"><ContextMenuLayer/></dialog></>)
    act(() => { openContextMenu({ x: 1, y: 2, items: [{ id: 'a', label: 'Open', run: vi.fn() }] }) })
    expect(screen.getByTestId('front').contains(screen.getByRole('menu'))).toBe(true)
    expect(container.querySelector('body > [role="menu"]')).toBeNull()
    act(() => closeContextMenu(false))
  })

  it('does not open in a build for development', () => {
    stop = installContextMenu({ development: true })
    render(<><ContextMenuLayer/><Thing items={() => [{ id: 'open', label: 'Open', run: vi.fn() }]}/></>)
    fireEvent.contextMenu(screen.getByRole('button', { name: 'A record' }))
    expect(contextMenuOpen()).toBeUndefined()
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('⌘R', () => {
  it('is Refresh in the packaged app, and sends nothing to the page to load again', () => {
    const onRefresh = packaged()
    const press = (more: object) => { const event = new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true, bubbles: true, cancelable: true, ...more }); fireEvent(window, event); return event }
    expect(press({}).defaultPrevented).toBe(true)
    expect(onRefresh).toHaveBeenCalledOnce()
    expect(press({ shiftKey: true }).defaultPrevented).toBe(false)
    expect(onRefresh).toHaveBeenCalledOnce()
  })

  it('stays the keys of the web view in a build for development', () => {
    const onRefresh = vi.fn()
    stop = installContextMenu({ development: true, onRefresh })
    const event = new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true, bubbles: true, cancelable: true })
    fireEvent(window, event)
    expect(event.defaultPrevented).toBe(false)
    expect(onRefresh).not.toHaveBeenCalled()
  })
})
