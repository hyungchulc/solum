// @vitest-environment jsdom
import {useLayoutEffect} from 'react'
import {act,cleanup,render,screen} from '@testing-library/react'
import {afterEach,expect,it} from 'vitest'
import {useTries,type Why} from './useHomeTurn'

const first:Why={key:'Loading…',quiet:true},second:Why={key:'Choose which version of the draft to keep first.',quiet:true}
let press=()=>{}
function Tries({why,atOnce}:{why?:Why;atOnce?:boolean}) {
  const {tried,tell}=useTries(why);press=tell
  // As early as somebody can press Enter: the reason is on the screen, and nothing that runs afterwards has run yet.
  useLayoutEffect(()=>{if(atOnce)tell()},[why?.key,atOnce,tell])
  return <output>{tried}</output>
}
const tried=()=>screen.getByRole('status').textContent
afterEach(cleanup)

it('answers a try that comes in the moment the reason changes',()=>{
  const page=render(<Tries why={first}/>);expect(tried()).toBe('0')
  page.rerender(<Tries why={second} atOnce/>);expect(tried()).toBe('1')
})

it('counts each try, and begins anew with another reason and when the first one comes back',()=>{
  const page=render(<Tries why={first}/>)
  act(()=>press());act(()=>press());expect(tried()).toBe('2')
  page.rerender(<Tries why={second}/>);expect(tried()).toBe('0')
  act(()=>press());page.rerender(<Tries/>);page.rerender(<Tries why={second}/>);expect(tried()).toBe('0')
})
