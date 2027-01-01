// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AboutSolum, NOTICE_GROUPS } from './components/AboutSolum'
import { thirdPartyNotices } from './thirdPartyNotices'
import { initializeI18n } from './i18n'

const fontText = (file: string) => readFileSync(join(__dirname, 'assets/fonts', file), 'utf8')

afterEach(() => { cleanup(); vi.unstubAllGlobals(); initializeI18n().setPreference('system') })

describe('About Solum → Licences', () => {
  it('shows every bundled font, Node.js and every library with name, version, licence and text', () => {
    render(<AboutSolum />)
    expect(screen.getByRole('heading', { name: 'Licences' })).toBeTruthy()
    expect(screen.getByText('The list is made from the lock files when Solum is built.')).toBeTruthy()
    for (const { id, title } of NOTICE_GROUPS) {
      const group = thirdPartyNotices.groups.find(item => item.id === id)!
      const table = screen.getByRole('table', { name: title })
      expect(within(table).getAllByRole('row'), id).toHaveLength(group.components.length + 1)
      for (const heading of ['Name', 'Version', 'Licence', 'Text']) expect(within(table).getByRole('columnheader', { name: heading })).toBeTruthy()
    }
    // The two font texts are the original files, byte for byte.
    const fonts = screen.getByRole('table', { name: 'Fonts' })
    const interRow = within(fonts).getAllByRole('row').find(row => row.textContent?.includes('InterVariable.woff2'))!
    expect(interRow.textContent).toContain('4.0')
    expect(interRow.textContent).toContain('OFL-1.1')
    expect(interRow.querySelector('pre')!.textContent).toBe(fontText('OFL-Inter.txt'))
    const pretendardRow = within(fonts).getAllByRole('row').find(row => row.textContent?.includes('PretendardVariable.woff2'))!
    expect(pretendardRow.textContent).toContain('1.3.9')
    expect(pretendardRow.textContent).toContain('OFL-1.1')
    expect(pretendardRow.querySelector('pre')!.textContent).toBe(fontText('OFL-Pretendard.txt'))
    // Node.js is there, with its licence text.
    const node = screen.getByRole('table', { name: 'Node.js' })
    expect(within(node).getByText('Node.js')).toBeTruthy()
    expect(node.querySelector('pre')!.textContent).toContain('Node.js is licensed for use as follows:')
  })

  it('needs no network, and speaks Korean when that is the language of the app', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    initializeI18n().setPreference('ko')
    render(<AboutSolum />)
    expect(screen.getByRole('heading', { name: '라이선스' })).toBeTruthy()
    const fonts = screen.getByRole('table', { name: '폰트' })
    expect(within(fonts).getByRole('columnheader', { name: '라이선스' })).toBeTruthy()
    expect(screen.getByRole('table', { name: '앱 라이브러리' })).toBeTruthy()
    expect(fetch).not.toHaveBeenCalled()
  })
})
