// @vitest-environment jsdom
import {expect,it} from 'vitest'
import {refuseStrayDrops} from './components/uploads'

it('lets nothing that is dropped beside the places for it take the place of Solum, and leaves these places and words for a field alone',()=>{
  const stop=refuseStrayDrops()
  document.body.innerHTML='<div id="page"><textarea></textarea><div id="files"></div></div>'
  document.querySelector('#files')!.addEventListener('drop',event=>event.preventDefault())
  const drop=(place:string,types:string[],type='drop')=>{
    const transfer={types,dropEffect:'copy'},event=Object.assign(new Event(type,{bubbles:true,cancelable:true}),{dataTransfer:transfer})
    document.querySelector(place)!.dispatchEvent(event)
    return [event.defaultPrevented,transfer.dropEffect]
  }
  for(const type of ['dragover','drop']){
    expect(drop('#page',['Files'],type)).toEqual([true,'none'])
    expect(drop('#page',['text/uri-list'],type)).toEqual([true,'none'])
    expect(drop('textarea',['Files'],type)).toEqual([true,'none'])
    expect(drop('textarea',['text/plain'],type)).toEqual([false,'copy'])
  }
  expect(drop('#files',['Files'])).toEqual([true,'copy'])
  stop();document.body.innerHTML=''
})
