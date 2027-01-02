// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { watchPointer } from './focusRing'

it('takes the ring away with the pointer, and gives it back with the first key that leads through the controls', () => {
  const root = document.documentElement, press = (key: string, more = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, ...more }))
  watchPointer()
  expect(root.hasAttribute('data-pointer')).toBe(true)
  press('Shift'); press('k', { metaKey: true }); press('n', { ctrlKey: true })
  expect(root.hasAttribute('data-pointer')).toBe(true)
  press('Tab')
  expect(root.hasAttribute('data-pointer')).toBe(false)
  window.dispatchEvent(new MouseEvent('pointerdown'))
  expect(root.hasAttribute('data-pointer')).toBe(true)
  press('ArrowDown')
  expect(root.hasAttribute('data-pointer')).toBe(false)
})
