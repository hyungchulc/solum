import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from './index'

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

describe('locale layout preparation',()=>{
  it('retains Latin and Hangul bundled fonts and names regional CJK fallbacks',()=>{
    expect(css).toContain('InterVariable.woff2')
    expect(css).toContain('PretendardVariable.woff2')
    for(const [lang,font] of [['ko','Apple SD Gothic Neo'],['ja','Hiragino Sans'],['zh-Hans','PingFang SC'],['zh-Hant','PingFang TC'],['zh-Hans','Microsoft YaHei UI'],['zh-Hans','Noto Sans CJK SC'],['zh-Hant','Microsoft JhengHei UI'],['zh-Hant','Noto Sans CJK TC'],['pt','Segoe UI']]) {
      expect(css).toMatch(new RegExp(':root:lang\\('+lang+'\\)[^{]*\\{[^}]*'+font))
    }
  })
  it('has the letters of code only for code, and keeps the line breaks of what somebody has written',()=>{
    const mono = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body])=>/font(?:-family)?:[^;]*(?:--font-mono|monospace)/.test(body!)).map(([, head])=>head!.replace(/\/\*.*?\*\//gs,'').trim())
    expect(mono.filter(head=>/(?:^|[\s,])(?:pre|textarea|p)\b/.test(head))).toEqual([])
    expect(css).toMatch(/\n  pre, \.plain-text \{ font: inherit; white-space: pre-wrap;/)
  })
  it('never ends a line inside of a Korean word, and ends Japanese and Chinese ones between any two letters',()=>{
    const rules = [...css.matchAll(/^(:root[^{}]*|\[lang[^{}]*)\{([^{}]*)\}/gm)].map(([, heads, body])=>({heads:heads!.split(',').map(head=>head.trim()),body:body!}))
    /** What counts for an element with this language. They all weigh the same, so the last one wins. */
    const breaks = (lang: string, root: boolean) => rules.filter(({heads})=>heads.some(head=>
      head===':root' ? root : head===`[lang="${lang}"]` || head==='[lang^="zh"]' && lang.startsWith('zh'))).flatMap(({body})=>/(?:^|[;\s])word-break:\s*([\w-]+)/.exec(body)?.[1]??[]).at(-1)
    // The language of the app, which everything in it has that says nothing else.
    expect(SUPPORTED_LOCALES.map(lang=>breaks(lang,true))).toEqual(SUPPORTED_LOCALES.map(lang=>/^(ja|zh)/.test(lang)?'normal':'keep-all'))
    // A text in another language than the app says so itself.
    expect(['ko','ja','zh-CN','en'].map(lang=>breaks(lang,false))).toEqual(['keep-all','normal','normal',undefined])
    expect(css).toMatch(/^:root \{[^}]*overflow-wrap:\s*break-word/m)
    expect(css).toMatch(/^\[lang="ja"\] \{[^}]*line-break:\s*strict/m)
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
