// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api, type OneDbRecord } from './api'
import { RecordLinks } from './components/RecordLinks'

const record=(id:string,more:Partial<OneDbRecord>={}):OneDbRecord=>({id,title:'Title '+id,type:'note',body:'',status:'todo',priority:'medium',tags:[],properties:{},provenance:'user_direct',attachments:[],createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',...more})
const shot=(id:string,title:string):OneDbRecord=>record(id,{title,type:'capture',status:'inbox',provenance:'ocr',startAt:'2026-12-01T09:00:00Z'})
afterEach(()=>{cleanup();vi.restoreAllMocks()})

it('shows a moment that a record was made from as a row, opens it in the Timeline, and offers no moment to link (#957)', async()=>{
  const open=vi.fn(), run=vi.fn(async (_id:string, action:()=>Promise<unknown>)=>{ await action(); return true })
  const unlink=vi.spyOn(api,'linkRecord').mockResolvedValue({record:record('a')})
  const note=record('a',{title:'Follow up',partOf:['m1']})
  render(<RecordLinks record={note} records={[note,record('b',{title:'Another note'}),shot('m1','Window with the launch date')]} busy={false} run={run} open={open}/>)
  const section=screen.getByRole('region',{name:'Linked records'})
  // A record made from a moment is part of it: the moment is a row of its own, and opens the Timeline.
  const row=within(section).getByRole('button',{name:'Window with the launch date'})
  expect(row.closest('li')!.textContent).toContain('Moments')
  expect(row.getAttribute('title')).toBe('Show on the timeline')
  fireEvent.click(row)
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({id:'m1',type:'capture'}))
  fireEvent.click(within(section).getByRole('button',{name:'Remove the link to Window with the launch date'}))
  await waitFor(()=>expect(unlink).toHaveBeenCalledWith('a','m1',false))
  // One DB links records to records only: a moment is never among the choices.
  fireEvent.click(within(section).getByRole('button',{name:'Link a record'}))
  const find=within(section).getByRole('searchbox',{name:'Find a record to link'})
  fireEvent.change(find,{target:{value:'Window'}})
  const picker=find.closest('.card') as HTMLElement
  expect(within(picker).queryByText('Window with the launch date')).toBeNull()
  expect(within(picker).getByText('No matching records')).toBeTruthy()
  fireEvent.change(find,{target:{value:'Another'}})
  expect(within(picker).getByRole('button',{name:/Another note/})).toBeTruthy()
})

it('keeps opening a linked record as before, with its status and type', ()=>{
  const open=vi.fn(), run=vi.fn(async()=>true)
  const task=record('t',{title:'Task in project',partOf:['p'],status:'in_progress',type:'task'})
  const project=record('p',{title:'Project',type:'project',status:'todo'})
  render(<RecordLinks record={task} records={[task,project]} busy={false} run={run} open={open}/>)
  const section=screen.getByRole('region',{name:'Linked records'})
  const row=within(section).getByRole('button',{name:'Project'})
  expect(row.closest('li')!.textContent).toContain('Project')
  fireEvent.click(row)
  expect(open).toHaveBeenCalledExactlyOnceWith(project)
})
