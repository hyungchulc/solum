// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type Bootstrap } from './api'
import { ExampleBadge, ExampleNotice } from './components/Examples'
import { initializeI18n } from './i18n'

const data = (examples: Bootstrap['examples']) => ({ examples } as Bootstrap)

describe('the line about the examples of a new workspace', () => {
  beforeEach(() => { act(() => initializeI18n().setPreference('en')) })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('says what they are, removes them in one press, and offers Undo', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const remove = vi.spyOn(api, 'removeExamples').mockResolvedValue({ removed: 13, undo: 'token-1', count: 0, ask: false })
    const undo = vi.spyOn(api, 'undoExamples').mockResolvedValue({ restored: 13, count: 13, ask: false })
    render(<ExampleNotice data={data({ count: 13, ask: false })} refresh={refresh} />)
    expect(screen.getByText('These are examples. Remove them')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove examples' })) })
    expect(remove).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledOnce()
    expect(screen.getByText('Examples removed.')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })) })
    expect(undo).toHaveBeenCalledWith('token-1')
  })

  it('asks once with the first own record and keeps the examples when told to', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const keep = vi.spyOn(api, 'keepExamples').mockResolvedValue({ count: 13, ask: false })
    render(<ExampleNotice data={data({ count: 13, ask: true })} refresh={refresh} />)
    expect(screen.getByText('You have your own records now. Can the examples go?')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep examples' })) })
    expect(keep).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('shows nothing without examples and marks one with Example', () => {
    const { container } = render(<ExampleNotice data={data({ count: 0, ask: false })} refresh={vi.fn()} />)
    expect(container.textContent).toBe('')
    render(<ExampleBadge />)
    expect(screen.getByText('Example')).toBeTruthy()
  })
})
