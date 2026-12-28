import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

describe('locale layout preparation',()=>{
  it('retains Latin and Hangul bundled fonts and names regional CJK fallbacks',()=>{
    expect(css).toContain('InterVariable.woff2')
    expect(css).toContain('PretendardVariable.woff2')
    for(const [lang,font] of [['ko','Apple SD Gothic Neo'],['ja','Hiragino Sans'],['zh-Hans','PingFang SC'],['zh-Hant','PingFang TC']]) {
      expect(css).toMatch(new RegExp(':root:lang\\('+lang+'\\)[^{]*\\{[^}]*'+font))
    }
  })
  it('uses logical borders, positioning and alignment for workspace panels',()=>{
    expect(css).toMatch(/\.sidebar\s*\{[^}]*border-inline-end:/)
    expect(css).toMatch(/\.inspector\s*\{[^}]*border-inline-start:/)
    expect(css).toMatch(/\.sidebar\s*\{[^}]*inset-inline-start:\s*0/)
    expect(css).toMatch(/\.inspector\s*\{[^}]*inset-inline-end:\s*0/)
    expect(css).toMatch(/\.source-row\s*\{[^}]*text-align:\s*start/)
    expect(css).toMatch(/\.message-user\s*\{[^}]*margin-inline-start:\s*auto/)
    expect(css).toMatch(/\[dir="rtl"\][^{]*\{[^}]*--panel-shadow-direction:\s*-1/)
  })
})
