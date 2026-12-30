import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

describe('locale layout preparation',()=>{
  it('retains Latin and Hangul bundled fonts and names regional CJK fallbacks',()=>{
    expect(css).toContain('InterVariable.woff2')
    expect(css).toContain('PretendardVariable.woff2')
    for(const [lang,font] of [['ko','Apple SD Gothic Neo'],['ja','Hiragino Sans'],['zh-Hans','PingFang SC'],['zh-Hant','PingFang TC'],['zh-Hans','Microsoft YaHei UI'],['zh-Hans','Noto Sans CJK SC'],['zh-Hant','Microsoft JhengHei UI'],['zh-Hant','Noto Sans CJK TC'],['pt','Segoe UI']]) {
      expect(css).toMatch(new RegExp(':root:lang\\('+lang+'\\)[^{]*\\{[^}]*'+font))
    }
  })
  it('scopes Korean word-based wrapping and Japanese strict breaks to their root languages',()=>{
    const ruleBodies = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, head])=>head.trim().endsWith(selector))
      .map(([, , body])=>body)
    const korean = ruleBodies(':root:lang(ko)').join('\n')
    const japanese = ruleBodies(':root:lang(ja)').join('\n')
    expect(korean).toMatch(/word-break:\s*keep-all/)
    expect(korean).toMatch(/overflow-wrap:\s*anywhere/)
    expect(japanese).toMatch(/line-break:\s*strict/)
    expect(japanese).not.toMatch(/word-break:\s*keep-all/)
    // A global keep-all would also stop ordinary Chinese and Japanese character wrapping.
    expect(css.match(/word-break:\s*keep-all/g)).toHaveLength(1)
    expect(css.match(/line-break:\s*strict/g)).toHaveLength(1)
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
