import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8')
const memory = readFileSync(new URL('./components/memoryPages.css', import.meta.url), 'utf8')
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
    expect(css).toMatch(/#root\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0/)
    for (const root of ['html','body','#root']) expect(css).toMatch(new RegExp('(?:^|\\n)\\s*'+root+'\\s*\\{[^}]*overflow:\\s*clip'))
  })

  it('locks the workspace shell to the viewport so inner panes can shrink', () => {
    expect(css).toMatch(/\.workspace-window\s*\{[^}]*overflow:\s*hidden/)
    expect(css).toMatch(/\.workspace-window\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.workspace-main\s*\{[^}]*min-height:\s*0/)
    expect(css).toMatch(/\.workspace-main\s*\{[^}]*overflow:\s*hidden/)
    expect(css).toMatch(/\.workspace-body\s*\{[^}]*min-height:\s*0/)
    expect(css).toMatch(/\.workspace-body\s*\{[^}]*overflow:\s*hidden/)
  })

  it('scrolls the sidebar, content canvas and inspector independently without local rubber-band', () => {
    expect(css).toMatch(/\.content-canvas\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.content-canvas\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.sidebar\s*\{[^}]*overflow:\s*clip/)
    expect(css).toMatch(/\.sidebar\s*>\s*nav\s*\{[^}]*min-block-size:\s*0[^}]*overflow-y:\s*auto[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.inspector\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.inspector\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.page\s*\{[^}]*overflow:\s*auto/)
    expect(css).toMatch(/\.page\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.page\s*\{[^}]*contain:\s*paint/)
    expect(css).toMatch(/\.chat-thread\s*\{[^}]*overflow:\s*auto/)
    expect(css).toMatch(/\.chat-thread\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.home-view\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.home-view\s*\{[^}]*overscroll-behavior:\s*none/)
    expect(css).toMatch(/\.settings-pane\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.settings-pane\s*\{[^}]*overscroll-behavior:\s*none/)
  })

  it('keeps a permanent gap below pinned Usage/Sent tabs and clearance after the last card', () => {
    // Padding on the fixed header remains when the independently scrollable page reaches its end.
    expect(css).toMatch(/\.usage-tabs\s*\{[^}]*flex-shrink:\s*0[^}]*padding:\s*0 4px 12px[^}]*background:\s*var\(--bg-canvas\)/)
    expect(css).toMatch(/\.usage-page\s*\{[^}]*padding:\s*4px 4px 16px[^}]*scroll-padding-block:\s*8px 16px/)
  })

  it('clips structural wrappers without turning them into scroll containers', () => {
    for(const selector of ['workspace-window','workspace-main','workspace-body']) expect(css).toMatch(new RegExp('\\.'+selector+'\\s*\\{[^}]*overflow:\\s*clip'))
  })

  it('removes bounce on independent dialog and overlay panes without disabling scrolling', () => {
    for (const selector of ['notice-panel','chat-list','settings-sidebar','command-palette-list','timeline-panel','transcript','captions','captions-answers','native-quick-capture-window','record-main','record-side']) {
      const rule = css.match(new RegExp('\\.'+selector+'\\s*\\{([^}]*)\\}'))?.[1]
      expect(rule,selector).toMatch(/overflow(?:-y)?:\s*auto/)
      expect(rule,selector).toMatch(/overscroll-behavior:\s*none/)
    }
    expect(css).toMatch(/dialog\s*\{[^}]*overflow:\s*auto[^}]*overscroll-behavior:\s*none/)
    for (const selector of ['memory-list','memory-page-body','memory-editor-text.field','memory-waiting-text']) expect(memory,selector).toMatch(new RegExp('\\.'+selector+'\\s*\\{[^}]*overflow-y:auto;[^}]*overscroll-behavior:none'))
  })
})
