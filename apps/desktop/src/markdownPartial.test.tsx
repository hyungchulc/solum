// @vitest-environment jsdom
import {cleanup,render} from '@testing-library/react'
import {afterEach,describe,expect,it} from 'vitest'
import {closeMarkdown} from './markdown/partial'
import {Markdown} from './components/Markdown'

afterEach(cleanup)
const html=(text:string)=>{const page=render(<Markdown text={text}/>),out=page.container.querySelector('.markdown')!;return out as HTMLElement}
const answer=`# What is due

You have **three open tasks**, and *two* of them are \`late\`. See [the plan](https://plan.example/a_b) and ~~the old one~~ [1].

- **Report**: send it to *the team*
- [x] Call back
1. First __init__ of snake_case

| Task | **Due** |
| --- | --- |
| Report | *Friday* |

> A **quote** of it

\`\`\`py
a = b ** 2  # \`not a mark\`
\`\`\`

The end with 2 * 3 and _emphasis_.`

describe('an answer that is still written',()=>{
  it('never shows a mark that has not ended, at any point',()=>{
    for(let end=1;end<=answer.length;end++){
      const page=html(closeMarkdown(answer.slice(0,end)))
      page.querySelectorAll('pre').forEach(code=>code.remove())
      const text=page.textContent!.replace('__init__','').replace('2 * 3','')
      expect(text,JSON.stringify(answer.slice(0,end).slice(-40))).not.toMatch(/\*\*|~~|`|\]\(|\*\S|^#|\| ?-|\|/)
      cleanup()
    }
  })
  it('is the text itself once everything has ended',()=>{expect(closeMarkdown(answer)).toBe(answer)})
  it.each([
    ['A **bold wo','A **bold wo**'],['A **bold*','A **bold**'],['A **bold and *it','A **bold and *it***'],['A **','A'],['Use `npm ru','Use `npm ru`'],
    ['2 * 3','2 * 3'],['snake_case and file_na','snake_case and file_na'],['See [the pla','See the pla'],['See [the plan](https://pl','See the plan'],['Known [','Known'],['Known [R1','Known'],
    ['list[i','list[i'],['https://a.example/_x_y','https://a.example/_x_y'],['Text\n##','Text'],['Text\n- ','Text'],['Text\n1.','Text'],['It has 5','It has 5'],
    ['Hidden <!-- not yet','Hidden '],['The mark `<!--` opens it','The mark `<!--` opens it'],
    ['```js\nconst a = `x','```js\nconst a = `x'],['```js\na\n``','```js\na'],
  ])('%j looks like %j',(text,closed)=>{expect(closeMarkdown(text)).toBe(closed)})
  it('is a table from its first row on',()=>{
    for(const text of ['| A | B |','| A | B |\n','| A | B |\n|','| A | B |\n| -','| A | B |\n| --- | --','| A | B |\n| --- | --- |\n| 1']){expect(html(closeMarkdown('Look:\n\n'+text)).querySelectorAll('th'),text).toHaveLength(2);cleanup()}
    expect(html(closeMarkdown('| A')).textContent).toBe('')
  })
})
