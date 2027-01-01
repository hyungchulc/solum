// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Row } from './components/settingsParts'
import { initializeI18n } from './i18n'

afterEach(cleanup)

describe('settings layout parts (#948)', () => {
  it('puts the controls of a row straight into settings-control so its one gap and wrapping rule applies', () => {
    initializeI18n()
    const { container } = render(<Row label="Older chats"><button type="button">Import chats</button><button type="button">Show older chats</button></Row>)
    const control = container.querySelector('.settings-control')!
    expect([...control.children].map(child => child.tagName)).toEqual(['BUTTON', 'BUTTON'])
  })
})
