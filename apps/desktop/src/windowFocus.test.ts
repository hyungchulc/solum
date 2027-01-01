// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { onWindowFocus } from './windowFocus'

afterEach(() => vi.restoreAllMocks())

it('shares a single focus listener and lets permission checks bypass the freshness window', () => {
  const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
  const permission = vi.fn(), summary = vi.fn()
  const first = onWindowFocus(permission), second = onWindowFocus(summary, 60_000)
  try {
    expect(add.mock.calls.filter(([type]) => type === 'focus')).toHaveLength(1)
    window.dispatchEvent(new Event('focus'))
    expect(permission).toHaveBeenCalledTimes(1)
    expect(summary).not.toHaveBeenCalled()
    first()
    first()
    clock.mockReturnValue(60_000)
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('focus'))
    expect(permission).toHaveBeenCalledTimes(1)
    expect(summary).toHaveBeenCalledTimes(1)
  } finally {
    first()
    second()
  }
  expect(remove.mock.calls.filter(([type]) => type === 'focus')).toHaveLength(1)
})

it('keeps window focus subscriptions in windowFocus.ts', () => {
  function listeners(path: string): string[] {
    return readdirSync(path, {withFileTypes:true}).flatMap(entry => {
      const file = join(path, entry.name)
      if (entry.isDirectory()) return listeners(file)
      if (!/\.tsx?$/.test(file) || /\.(test|spec)\./.test(file)) return []
      return readFileSync(file,'utf8').match(/\b(?:window|globalThis)\s*\.\s*addEventListener\s*\(\s*['"`]+focus['"`]/g)?.map(() => file) ?? []
    })
  }
  expect(listeners(import.meta.dirname)).toEqual([join(import.meta.dirname, 'windowFocus.ts')])
})
