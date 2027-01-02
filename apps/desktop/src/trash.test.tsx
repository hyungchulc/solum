// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type OneDbRecord, type RecordChange, type TrashItem } from './api'
import { RecordForm } from './components/RecordForm'
import { TrashView } from './components/TrashView'
import { initializeI18n } from './i18n'

const at='2026-12-20T10:00:00Z'
const record:OneDbRecord={id:'a',title:'Budget',type:'note',body:'Text',status:'done',priority:'medium',tags:[],properties:{},provenance:'user_direct',attachments:[],createdAt:at,updatedAt:at}
const item=(id:number,title:string):TrashItem=>({id,recordId:'r'+id,record:{title,type:'note',body:'',tags:[],createdAt:at},attachments:[{name:'a.txt',sizeBytes:1}],deletedAt:at,deletedBy:'desktop_ui'})
const change=(id:number,action:RecordChange['action'],before:RecordChange['before']={}):RecordChange=>({id,at,actor:'desktop_ui',action,before})
const refresh=vi.fn(async()=>{}), close=vi.fn()
const button=(name:string)=>screen.getByRole('button',{name})
beforeEach(()=>{
  vi.clearAllMocks()
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  localStorage.clear();act(()=>initializeI18n().setPreference('en'))
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})

it('restores a record, and deletes one for good only after a second press',async()=>{
  const list=vi.spyOn(api,'trash').mockResolvedValue({items:[item(2,'Trip'),item(1,'Old')],found:2,total:2,through:2})
  const restore=vi.spyOn(api,'restore').mockResolvedValue({record}), purge=vi.spyOn(api,'purge').mockResolvedValue({removed:1,filesLeft:1})
  render(<TrashView close={close} refresh={refresh}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Restore Trip'}))
  await waitFor(()=>expect(list).toHaveBeenCalledTimes(2))
  expect(restore).toHaveBeenCalledExactlyOnceWith(2)
  expect(refresh).toHaveBeenCalledOnce()
  fireEvent.click(button('Delete Old for good'))
  expect(within(screen.getByRole('group')).getByText(/“Old” for good, with its files and history/)).toBeTruthy()
  expect(purge).not.toHaveBeenCalled()
  fireEvent.click(button('Yes, delete for good'))
  expect((await screen.findByText(/Removed for good: 1/)).textContent).toContain('could not be removed yet: 1')
  expect(purge).toHaveBeenCalledExactlyOnceWith(1)
})

it('empties only what the list was read with, and shows a refusal',async()=>{
  const list=vi.spyOn(api,'trash').mockResolvedValueOnce({items:[item(7,'Trip')],found:3,total:3,through:7})
    .mockResolvedValueOnce({items:[item(6,'Sixth'),item(5,'Fifth')],found:4,total:4,through:8}).mockResolvedValue({items:[item(7,'Trip')],found:1,total:3,through:7})
  const empty=vi.spyOn(api,'emptyTrash').mockResolvedValue({removed:3,filesLeft:0})
  vi.spyOn(api,'restore').mockRejectedValue(new Error('Stale item'))
  render(<TrashView close={close} refresh={refresh}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Show more'}))
  expect(await screen.findByText('Fifth')).toBeTruthy()
  expect(list).toHaveBeenLastCalledWith({query:'',before:7,limit:100})
  expect(screen.queryByRole('button',{name:'Show more'})).toBeNull()
  // The dialog still speaks of the list as it was first read.
  fireEvent.click(button('Empty Trash')); expect(screen.getByText(/Records: 3\./)).toBeTruthy(); fireEvent.click(button('Cancel'))
  fireEvent.click(button('Restore Trip'))
  expect((await screen.findByRole('alert')).textContent).toBe('Stale item')
  await waitFor(()=>expect((button('Empty Trash') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button('Empty Trash'))
  expect(screen.getByText(/Records: 3\./)).toBeTruthy()
  fireEvent.click(button('Yes, delete for good'))
  await waitFor(()=>expect(empty).toHaveBeenCalledExactlyOnceWith(7))
})

it('finds a record in the trash, and shows only the answer to the last search',async()=>{
  const answers:Record<string,()=>void>={}
  vi.spyOn(api,'trash').mockImplementation(({query=''}={})=>new Promise(resolve=>{answers[query]=()=>resolve({items:query==='none'?[]:[item(1,'For '+query)],found:query==='none'?0:1,total:9,through:9})}))
  render(<TrashView close={close} refresh={refresh}/>)
  await act(async()=>answers['']())
  const search=(value:string)=>fireEvent.change(screen.getByRole('searchbox'),{target:{value}})
  search('a'); search('ab')
  await act(async()=>answers.ab()); await act(async()=>answers.a())
  expect(screen.getByText('For ab')).toBeTruthy()
  // It would remove more than what is shown.
  expect(screen.queryByRole('button',{name:'Empty Trash'})).toBeNull()
  search('none'); await act(async()=>answers.none())
  expect(screen.getByText('Nothing in the trash fits this search.')).toBeTruthy()
})

it('asks about the list as it was read, and lets nothing be pressed while another list is on its way',async()=>{
  const answers:(()=>void)[]=[]
  vi.spyOn(api,'trash').mockImplementation(()=>new Promise(resolve=>{const n=answers.length+1;answers.push(()=>resolve({items:Array.from({length:n},(_,i)=>item(n-i,'Item '+(n-i))),found:n,total:n,through:n}))}))
  const empty=vi.spyOn(api,'emptyTrash').mockResolvedValue({removed:2,filesLeft:0})
  render(<TrashView close={close} refresh={refresh}/>)
  await act(async()=>answers[0]())
  const search=(value:string)=>fireEvent.change(screen.getByRole('searchbox'),{target:{value}})
  const off=(name:string)=>(button(name) as HTMLButtonElement).disabled
  fireEvent.click(button('Empty Trash')); expect(screen.getByText(/Records: 1\./)).toBeTruthy()
  // The question goes away with the list that it was about.
  search('x'); expect(screen.queryByRole('group')).toBeNull()
  search(''); expect(['Empty Trash','Restore Item 1','Delete Item 1 for good'].map(off)).toEqual([true,true,true])
  fireEvent.click(button('Empty Trash')); expect(screen.queryByRole('group')).toBeNull()
  await act(async()=>answers[2]())
  expect(off('Empty Trash')).toBe(false)
  fireEvent.click(button('Empty Trash')); expect(screen.getByText(/Records: 3\./)).toBeTruthy()
  fireEvent.click(button('Yes, delete for good'))
  await waitFor(()=>expect(empty).toHaveBeenCalledExactlyOnceWith(3))
})

it('moves a record to the trash, and says that it can come back',async()=>{
  const remove=vi.spyOn(api,'remove').mockResolvedValue({deleted:true})
  render(<RecordForm record={record} flagDirectives records={[record]} open={()=>{}} close={close} refresh={refresh}/>)
  fireEvent.click(button('Delete record'))
  expect(screen.getByText(/to the trash\? You can restore it there\./)).toBeTruthy()
  fireEvent.click(button('Move to trash'))
  await waitFor(()=>expect(close).toHaveBeenCalled())
  expect(remove).toHaveBeenCalledExactlyOnceWith('a')
})

it('shows what a record was like before each change, and goes back there',async()=>{
  vi.spyOn(api,'recordHistory').mockResolvedValue({createdAt:at,changes:[change(9,'bookmark'),change(8,'edit',{status:'todo',dueAt:null}),change(5,'edit',{title:'Budgte'})]})
  const revert=vi.spyOn(api,'revertRecord').mockResolvedValue({record})
  render(<RecordForm record={record} flagDirectives records={[record]} open={()=>{}} close={close} refresh={refresh}/>)
  fireEvent.click(button('History'))
  const entries=within(await screen.findByRole('list',{name:'History'})).getAllByRole('listitem')
  expect(entries.map(entry=>within(entry).queryAllByRole('button').length)).toEqual([0,1,1,0])
  expect(entries[1].textContent).toMatch(/Changed · You.*Status before: To Do.*Due date before: Empty/)
  fireEvent.click(within(entries[2]).getByRole('button'))
  await waitFor(()=>expect(close).toHaveBeenCalled())
  expect(revert).toHaveBeenCalledExactlyOnceWith('a',5)
})

it('offers Undo in the history only for a change of an assistant, an agent or a paired device that can be taken back',async()=>{
  const receipt=(id:string,state:'current'|'changed'|'undone',from:{by:'home'}|{by:'task'}|{by:'agent';way:string;name?:string}|{by:'device';name:string})=>({receipt:{id,from,state}})
  vi.spyOn(api,'recordHistory').mockResolvedValue({createdAt:at,changes:[
    {...change(9,'edit',{status:'todo'}),actor:'assistant',...receipt('r9','current',{by:'home'})},{...change(8,'edit',{title:'Old'}),actor:'assistant',...receipt('r8','undone',{by:'task'})},
    {...change(5,'create'),actor:'mcp_http',...receipt('r5','changed',{by:'agent',way:'mcp_http',name:'codex'})},
    {...change(4,'edit',{status:'todo'}),actor:'device',...receipt('r4','current',{by:'device',name:'Phone'})}]})
  const undo=vi.spyOn(api,'undoRecordChange').mockResolvedValue({state:'undone'})
  render(<RecordForm record={record} flagDirectives records={[record]} open={()=>{}} close={close} refresh={refresh}/>)
  fireEvent.click(button('History'))
  const entries=within(await screen.findByRole('list',{name:'History'})).getAllByRole('listitem')
  // Its own row says who made it, so there is no second line about that.
  expect(entries).toHaveLength(4); expect(entries[3]!.textContent).toContain('A paired device (“Phone”)')
  expect(entries[0]!.textContent).toContain('Your assistant, as you asked in the chat'); expect(entries[1]!.textContent).toMatch(/Solum, with the result of this task.*This was undone\./); expect(entries[2]!.textContent).toContain('An agent at the MCP address (“codex”)')
  expect(entries.map(entry=>within(entry).queryAllByRole('button').map(one=>one.textContent))).toEqual([['Undo'],['Go back to before this'],[],['Undo','Go back to before this']])
  fireEvent.click(within(entries[0]!).getByRole('button',{name:'Undo'}))
  await waitFor(()=>expect(close).toHaveBeenCalled())
  expect(undo).toHaveBeenCalledExactlyOnceWith('a','r9')
})
