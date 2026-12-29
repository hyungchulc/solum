import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8')
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

describe('locked app shell scrolling', () => {
  it('keeps the document from scrolling or rubber-banding', () => {
    expect(html).toContain('id="root"')
    expect(css).toMatch(/(?:^|\n)\s*html\s*\{[^}]*height:\s*100%/)
    expect(css).toMatch(/(?:^|\n)\s*html\s*\{[^}]*overflow:\s*hidden/)
    expect(css).toMatch(/(?:^|\n)\s*html\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/(?:^|\n)\s*body\s*\{[^}]*height:\s*100%/)
    expect(css).toMatch(/(?:^|\n)\s*body\s*\{[^}]*overflow:\s*hidden/)
    expect(css).toMatch(/(?:^|\n)\s*body\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/#root\s*\{[^}]*height:\s*100%/)
    expect(css).toMatch(/#root\s*\{[^}]*overflow:\s*hidden/)
  })

  it('locks the workspace shell to the viewport so inner panes can shrink', () => {
    expect(css).toMatch(/\.workspace-window\s*\{[^}]*overflow:\s*hidden/)
    expect(css).toMatch(/\.workspace-window\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.workspace-main\s*\{[^}]*min-height:\s*0/)
    expect(css).toMatch(/\.workspace-main\s*\{[^}]*overflow:\s*hidden/)
    expect(css).toMatch(/\.workspace-body\s*\{[^}]*min-height:\s*0/)
    expect(css).toMatch(/\.workspace-body\s*\{[^}]*overflow:\s*hidden/)
  })

  it('scrolls the sidebar, content canvas and inspector independently', () => {
    expect(css).toMatch(/\.content-canvas\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.content-canvas\s*\{[^}]*overscroll-behavior:\s*contain/)
    expect(css).toMatch(/\.sidebar\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.sidebar\s*\{[^}]*overscroll-behavior:\s*contain/)
    expect(css).toMatch(/\.inspector\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.inspector\s*\{[^}]*overscroll-behavior:\s*contain/)
    expect(css).toMatch(/\.page\s*\{[^}]*overflow:\s*auto/)
    expect(css).toMatch(/\.page\s*\{[^}]*overscroll-behavior:\s*contain/)
    expect(css).toMatch(/\.page\s*\{[^}]*contain:\s*paint/)
    expect(css).toMatch(/\.chat-thread\s*\{[^}]*overflow:\s*auto/)
    expect(css).toMatch(/\.chat-thread\s*\{[^}]*overscroll-behavior:\s*contain/)
    expect(css).toMatch(/\.home-view\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.home-view\s*\{[^}]*overscroll-behavior:\s*contain/)
    expect(css).toMatch(/\.settings-pane\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.settings-pane\s*\{[^}]*overscroll-behavior:\s*contain/)
  })
})
