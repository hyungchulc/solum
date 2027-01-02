// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type OneDbRecord, type SavedView } from './api'
import { DEFAULT_VIEW } from '../../../packages/core/src/db/recordViews'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { OneDbView } from './components/OneDbView'
import { formatMoment } from './i18n'
import { createThumbnails } from './thumbnails'
import { ContextMenuLayer, installContextMenu } from './contextMenu'

const record=(id:string,more:Partial<OneDbRecord>={}):OneDbRecord=>({id,title:'Title '+id,type:'task',body:'',status:'todo',priority:'medium',tags:[],properties:{},provenance:'user_direct',attachments:[],createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',...more})
const image={id:'pic',name:'a.png',mimeType:'image/png',sizeBytes:4,relativePath:'uploads/a.png',kind:'image' as const,uploadedAt:''}
let data:Bootstrap
const refresh=vi.fn(async()=>{})
const view=(more:Partial<SavedView['view']>)=>({...DEFAULT_VIEW,...more})
const button=(name:string|RegExp)=>screen.getByRole('button',{name})
const pick=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}})
function View({opened}:{opened?:string}) {
  const [savedId,setSavedId]=useState(opened)
  return <OneDbView data={data} refresh={refresh} savedId={savedId} setSavedId={setSavedId}/>
}
const show=(opened?:string)=>render(<View opened={opened}/>)
const tab=(name:string)=>fireEvent.click(screen.getByRole('radio',{name}))
const showTable=()=>{const shown=show();tab('Table');return shown}
const titles=()=>screen.queryAllByRole('button',{name:/^Title /}).map(item=>item.textContent)
beforeEach(()=>{
  localStorage.clear()
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  data={records:[
    record('a',{partOf:['p'],status:'done',properties:{cost:3}}),record('b',{partOf:['p'],dueAt:'2030-01-02',tags:['work'],properties:{cost:20}}),
    record('p',{type:'project',priority:'high'}),record('c',{attachments:[image]}),
  ],savedViews:[],captures:{total:0,listed:0},evaluatedDashboards:[],settings:DEFAULT_SOLUM_SETTINGS} as unknown as Bootstrap
})
afterEach(()=>{ cleanup(); vi.restoreAllMocks(); refresh.mockReset() })

it('shows what is in a project, and sorts by a property with the empty ones last',()=>{
  showTable()
  const row=screen.getByRole('button',{name:'Title p'}).closest('tr')!
  expect(row.lastElementChild!.textContent).toBe('Records: 2 · 50% done · Next due Jan 2')
  fireEvent.click(button('Filters')); pick('Sort by','property:cost')
  expect(titles()).toEqual(['Title a','Title b','Title p','Title c'])
  fireEvent.click(button('Ascending'))
  expect(titles()).toEqual(['Title b','Title a','Title p','Title c'])
  expect(screen.getByRole('columnheader',{name:/cost/}).getAttribute('aria-sort')).toBe('descending')
  pick('Property','cost'); pick('Value','20'); fireEvent.click(button('Add filter'))
  expect(titles()).toEqual(['Title b'])
  fireEvent.click(button('Remove the filter cost')); pick('Tags','WORK, ')
  expect(titles()).toEqual(['Title b'])
  expect((screen.getByLabelText('Tags') as HTMLInputElement).value).toBe('WORK, ')
  fireEvent.click(button('Clear all filters'))
  expect(titles()).toHaveLength(4)
})

it('shows no capture of the screen in any view, counts none, and offers no Capture type (#957)',()=>{
  const notes=Array.from({length:5},(_,i)=>record('n'+i,{type:'note',title:'Title note '+i,status:'inbox'}))
  const tasks=Array.from({length:3},(_,i)=>record('t'+i,{title:'Title task '+i}))
  const shots=Array.from({length:3},(_,i)=>record('shot'+i,{type:'capture',title:'Title shot '+i,status:'inbox',provenance:'ocr',startAt:'2030-01-10',properties:{appName:'Notes'}}))
  data={...data,records:[...notes,...tasks,...shots],captures:{total:3,listed:3}}
  showTable()
  expect(titles().sort()).toEqual([...notes,...tasks].map(item=>item.title).sort())
  expect(screen.getByText(/^Records: 8/)).toBeTruthy()
  const options=[...(screen.getByLabelText('Filter record type') as HTMLSelectElement).options].map(option=>option.textContent)
  expect(options).toEqual(['All types','Task','Event','Project','Note','Artifact','Dashboard'])
  fireEvent.click(screen.getByRole('radio',{name:'Gallery'})); expect(titles()).toHaveLength(8)
  tab('Board'); pick('Filter record type',''); expect(titles().sort()).toEqual([...notes,...tasks].map(item=>item.title).sort())
  tab('Table')
  // A capture linked to a record is a moment, and is not offered as a linked record of One DB either.
  data={...data,records:[record('p',{type:'project',title:'Title p'}),record('n',{type:'note',title:'Title n',partOf:['p']}),record('shot',{type:'capture',title:'Title shot',status:'inbox',provenance:'ocr'})]}
  cleanup(); showTable()
  expect(titles().sort()).toEqual(['Title n','Title p'])
})

it('takes a property to filter by only once Korean or Japanese is not composed any more',()=>{
  showTable(); fireEvent.click(button('Filters')); pick('Property','cost'); pick('Value','20')
  // Safari says so only with the code.
  for(const label of ['Property','Value']) fireEvent.keyDown(screen.getByLabelText(label),{key:'Enter',keyCode:229})
  expect(titles()).toHaveLength(4)
  fireEvent.keyDown(screen.getByLabelText('Value'),{key:'Enter',keyCode:13})
  expect(titles()).toEqual(['Title b'])
})

it('shows an event on each of its days in the calendar, and one of a single day once',()=>{
  vi.useFakeTimers({now:new Date(2030,0,10,12),toFake:['Date']})
  try {
    const at=(day:number,hour:number,month=0)=>new Date(2030,month,day,hour).toISOString()
    data={...data,records:[
      record('trip',{type:'event',startAt:'2030-01-08',endAt:'2030-01-10'}),record('visit',{type:'event',startAt:at(28,15,-1),endAt:at(2,9)}),
      record('late',{type:'event',startAt:at(15,22),endAt:at(17,0)}),record('call',{type:'event',startAt:at(22,9),endAt:at(22,10)}),
      record('odd',{type:'event',startAt:at(24,9),endAt:at(23,9)}),record('open',{type:'event',startAt:'2030-01-25'}),record('due',{dueAt:'2030-01-26'}),
    ]}
    show(); fireEvent.click(screen.getByRole('radio',{name:'Calendar'}))
    // Of the days before this month, only New Year's Eve is on the page.
    const days=(id:string)=>screen.queryAllByRole('button',{name:'Title '+id}).map(item=>item.parentElement!.firstElementChild!.textContent)
    expect(Object.fromEntries(data.records.map(({id})=>[id,days(id)]))).toEqual({
      trip:['8','9','10'],visit:['31','1','2'],late:['15','16'],call:['22'],odd:['24'],open:['25'],due:['26'],
    })
    pick('Calendar range','Week')
    expect([days('trip'),days('visit')]).toEqual([['8','9','10'],[]])
  } finally { vi.useRealTimers() }
})

it('names both years above the week of the calendar in which a year ends',()=>{
  vi.useFakeTimers({now:new Date(2026,11,31,12),toFake:['Date']})
  try {
    show(); fireEvent.click(screen.getByRole('radio',{name:'Calendar'})); pick('Calendar range','Week')
    const heading=()=>screen.getByRole('button',{name:'Previous'}).parentElement!.querySelector('h3')!.textContent
    expect(heading()).toBe('Dec 28, 2026 – Jan 3, 2027')
    fireEvent.click(button('Next')); expect(heading()).toBe('Jan 4 – Jan 10, 2027')
  } finally { vi.useRealTimers() }
})

it('saves a view, opens it as it was saved, and saves changes to it only when asked',async()=>{
  const create=vi.spyOn(api,'createView').mockImplementation(async(name,view)=>{
    const made={id:'v',name,pinned:false,view}
    data={...data,savedViews:[made]}
    return {view:made}
  })
  const update=vi.spyOn(api,'updateView').mockResolvedValue({view:{} as SavedView})
  const {rerender,unmount}=show()
  refresh.mockImplementation(async()=>rerender(<View/>))
  pick('Filter record type','project'); fireEvent.click(screen.getByRole('radio',{name:'Board'}))
  fireEvent.click(button('Save as a view')); pick('Name of the view','Projects'); fireEvent.click(button('Save'))
  await waitFor(()=>expect((screen.getByLabelText('Saved view') as HTMLSelectElement).value).toBe('v'))
  expect(create).toHaveBeenCalledExactlyOnceWith('Projects',view({type:'project',mode:'Board'}))
  expect(screen.queryByRole('button',{name:'Save changes'})).toBeNull()
  pick('Filter record type','')
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(button('Save changes')); await waitFor(()=>expect(update).toHaveBeenCalledWith('v',{view:view({mode:'Board'})}))
  await waitFor(()=>expect((button('Show in the sidebar') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button('Show in the sidebar')); await waitFor(()=>expect(update).toHaveBeenLastCalledWith('v',{pinned:true}))
  unmount(); refresh.mockImplementation(async()=>{}); show('v')
  expect(titles()).toEqual(['Title p'])
  expect(screen.getByRole('radio',{name:'Board'}).getAttribute('aria-checked')).toBe('true')
  const remove=vi.spyOn(api,'deleteView').mockResolvedValue({deleted:true})
  fireEvent.click(button('Delete the view')); expect(remove).not.toHaveBeenCalled()
  fireEvent.click(button('Delete')); await waitFor(()=>expect(titles()).toHaveLength(4))
})

it('shows everything again when the open view was deleted elsewhere',()=>{
  const mine={id:'v',name:'Mine',pinned:true,view:view({mode:'Board',text:'nothing',tags:['x']})}
  data={...data,savedViews:[mine]}
  const {rerender}=show('v')
  expect(titles()).toEqual([])
  // A refresh in which it is still there changes nothing, also not what was typed.
  pick('Search records','title b'); fireEvent.click(button(/^Filters/)); fireEvent.click(button('Clear all filters')); pick('Search records','title b')
  data={...data,savedViews:[{...mine}]}; rerender(<View opened="v"/>)
  expect(titles()).toEqual(['Title b'])
  data={...data,savedViews:[]}; rerender(<View opened="v"/>)
  expect(titles()).toHaveLength(4)
  expect([(screen.getByLabelText('Saved view') as HTMLSelectElement).value,(screen.getByLabelText('Search records') as HTMLInputElement).value]).toEqual(['',''])
  expect(screen.getByRole('radio',{name:'Board'}).getAttribute('aria-checked')).toBe('true')
})

it('moves a card by dragging or with the arrows, and leaves types and other drags alone',async()=>{
  const update=vi.spyOn(api,'update').mockResolvedValue({record:data.records[0]})
  show(); fireEvent.click(screen.getByRole('radio',{name:'Board'}))
  const column=(name:string)=>screen.getByRole('region',{name})
  const card=()=>screen.getByRole('button',{name:'Title b'}).closest('article')!
  // Packaged macOS Tauri swallows HTML5 drag events, so cards move with the pointer.
  expect(card().draggable).toBe(false)
  const html5={types:['application/x-solum-record'],getData:()=>'b',setData(){},dropEffect:'',effectAllowed:''}
  fireEvent.drop(column('Done'),{dataTransfer:html5}); expect(update).not.toHaveBeenCalled()
  const over=(name:string)=>{document.elementFromPoint=()=>column(name)}
  const drag=(from:HTMLElement,to:string)=>{
    over(to)
    fireEvent.pointerDown(from,{button:0,pointerId:1,clientX:10,clientY:10})
    fireEvent.pointerMove(from,{pointerId:1,clientX:28,clientY:12})
    expect(column(to).dataset.dragging).toBe('true')
    fireEvent.pointerUp(from,{pointerId:1,clientX:28,clientY:12})
  }
  // A press that does not travel is a click, not a drop.
  fireEvent.pointerDown(card(),{button:0,pointerId:1,clientX:10,clientY:10})
  fireEvent.pointerUp(card(),{pointerId:1,clientX:11,clientY:10})
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Title b'}))
  expect(screen.getByLabelText('Title')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Close'}))
  drag(card(),'Done')
  await waitFor(()=>expect(update).toHaveBeenCalledExactlyOnceWith('b',{status:'done'},{status:'todo'}))
  fireEvent.click(within(card()).getByRole('button',{name:'Move to In Progress'})); await waitFor(()=>expect(update).toHaveBeenLastCalledWith('b',{status:'in_progress'},{status:'todo'}))
  fireEvent.click(button('Filters')); pick('Board columns','priority')
  await waitFor(()=>expect(card().draggable).toBe(false))
  drag(card(),'High'); await waitFor(()=>expect(update).toHaveBeenLastCalledWith('b',{priority:'high'},{priority:'medium'}))
  pick('Board columns','type')
  expect(card().draggable).toBe(false)
  expect(screen.queryByRole('button',{name:/^Move to/})).toBeNull()
  over('Task')
  fireEvent.pointerDown(card(),{button:0,pointerId:1,clientX:10,clientY:10})
  fireEvent.pointerMove(card(),{pointerId:1,clientX:28,clientY:12})
  fireEvent.pointerUp(card(),{pointerId:1,clientX:28,clientY:12})
  expect(update).toHaveBeenCalledTimes(3)
})

it('never moves a Board card on pointer cancellation, an outside drop, or a changed grouping',async()=>{
  const update=vi.spyOn(api,'update').mockResolvedValue({record:data.records[0]})
  show(); fireEvent.click(screen.getByRole('radio',{name:'Board'}))
  const card=()=>screen.getByRole('button',{name:'Title b'}).closest('article')!
  const target=()=>screen.getByRole('region',{name:'Done'})
  const start=()=>{document.elementFromPoint=target;fireEvent.pointerDown(card(),{button:0,pointerId:1,clientX:10,clientY:10});fireEvent.pointerMove(card(),{pointerId:1,clientX:30,clientY:10});expect(target().dataset.dragging).toBe('true')}
  start();fireEvent.pointerCancel(card(),{pointerId:1,clientX:30,clientY:10})
  expect(update).not.toHaveBeenCalled();expect(target().dataset.dragging).toBe('false')
  start();document.elementFromPoint=()=>null;fireEvent.pointerUp(card(),{pointerId:1,clientX:30,clientY:10})
  expect(update).not.toHaveBeenCalled()
  // Native mouse click can arrive after pointerup; do not open the record after a drag.
  fireEvent.click(screen.getByRole('button',{name:'Title b'}),{detail:1});expect(screen.queryByLabelText('Title')).toBeNull()
  // A fresh press remains a normal click.
  fireEvent.pointerDown(card(),{button:0,pointerId:1,clientX:10,clientY:10});fireEvent.pointerUp(card(),{pointerId:1,clientX:10,clientY:10})
  fireEvent.click(screen.getByRole('button',{name:'Title b'}),{detail:1});expect(screen.getByLabelText('Title')).toBeTruthy();fireEvent.click(button('Close'))
  start();fireEvent(window,new Event('blur'));fireEvent.pointerUp(card(),{pointerId:1,clientX:30,clientY:10})
  expect(update).not.toHaveBeenCalled()
  start();fireEvent.click(button('Filters'));pick('Board columns','priority')
  document.elementFromPoint=()=>screen.getByRole('region',{name:'High'});fireEvent.pointerUp(card(),{pointerId:1,clientX:30,clientY:10})
  expect(update).not.toHaveBeenCalled()
})

it('never sends a stale card drop across a refresh or workspace change; surfaces database conflict without retry',async()=>{
  const update=vi.spyOn(api,'update').mockRejectedValue(Object.assign(new Error('Stale record: it was changed elsewhere since it was opened. Nothing was saved.'),{status:409}))
  data={...data,workspaceKey:'one'}
  const rendered=show();fireEvent.click(screen.getByRole('radio',{name:'Board'}))
  const card=()=>screen.getByRole('button',{name:'Title b'}).closest('article')!
  const start=()=>{document.elementFromPoint=()=>screen.getByRole('region',{name:'Done'});fireEvent.pointerDown(card(),{button:0,pointerId:9,clientX:10,clientY:10});fireEvent.pointerMove(card(),{pointerId:9,clientX:30,clientY:10})}
  const end=()=>fireEvent.pointerUp(card(),{pointerId:9,clientX:30,clientY:10})
  start()
  // The other window's newer field is already visible: don't even request a move.
  data={...data,records:data.records.map(r=>r.id==='b'?{...r,status:'in_progress'}:r)}
  rendered.rerender(<View/>);end();expect(update).not.toHaveBeenCalled()
  start()
  // Same record ID in a different workspace is not the held card.
  data={...data,workspaceKey:'two'}
  rendered.rerender(<View/>);end();expect(update).not.toHaveBeenCalled()
  // If a change is not yet visible, let the daemon atomically reject it.
  start();end()
  await waitFor(()=>expect(update).toHaveBeenCalledExactlyOnceWith('b',{status:'done'},{status:'in_progress'}))
  expect(await screen.findByText(/Nothing was saved/)).toBeTruthy()
  expect(update).toHaveBeenCalledTimes(1)
})

it('still attaches a file dropped onto a board card',async()=>{
  const upload=vi.spyOn(api,'upload').mockResolvedValue({attachment:{id:'file-1',name:'notes.txt',kind:'file',mimeType:'text/plain',sizeBytes:5,relativePath:'files/notes.txt',uploadedAt:''}})
  show(); fireEvent.click(screen.getByRole('radio',{name:'Board'}))
  const file=new File(['hello'],'notes.txt',{type:'text/plain'})
  fireEvent.drop(screen.getByRole('button',{name:'Title b'}).closest('article')!,{dataTransfer:{types:['Files'],items:[],files:[file]}})
  await waitFor(()=>expect(upload).toHaveBeenCalledWith(expect.objectContaining({name:'notes.txt'}), 'b'))
})

it('shows the first picture of a record in the gallery',async()=>{
  const picture=vi.spyOn(api,'picture').mockResolvedValue({dataUrl:'data:image/png;base64,AAAA'})
  const {container}=show(); fireEvent.click(screen.getByRole('radio',{name:'Gallery'}))
  expect(screen.getByRole('list',{name:'Gallery'}).children).toHaveLength(4)
  await waitFor(()=>expect(container.querySelectorAll('img')).toHaveLength(1))
  expect(picture).toHaveBeenCalledExactlyOnceWith('pic',expect.any(AbortSignal))
  fireEvent.error(container.querySelector('img')!); expect(container.querySelector('img')).toBeNull()
  expect(screen.getAllByText('Picture not available')).toHaveLength(1)
})

it('finds a record whose title came from the Finder, where Korean letters are kept in parts, in the table and to link',()=>{
  const title='한글.pdf'.normalize('NFD')
  data.records.push(record('k',{title}))
  showTable()
  pick('Search records','한글'); expect(screen.getAllByRole('button',{name:title})).toHaveLength(1)
  pick('Search records',''); fireEvent.click(button('Title p')); fireEvent.click(button('Link a record')); pick('Find a record to link','한글')
  expect(button(title+' Task')).toBeTruthy()
})

it('links records from both sides, and does not lose what was typed',async()=>{
  const link=vi.spyOn(api,'linkRecord').mockResolvedValue({record:data.records[0]})
  showTable(); fireEvent.click(button('Title p'))
  const links=()=>within(screen.getByRole('region',{name:'Linked records'}))
  expect(links().getByRole('heading').textContent).toBe('Includes Records: 2 · 50% done · Next due Jan 2')
  fireEvent.click(links().getByRole('button',{name:'Link a record'}))
  expect(links().getAllByRole('button',{name:/Title/}).map(item=>item.textContent)).toContain('Title c Task')
  fireEvent.click(links().getByRole('button',{name:'Title c Task'})); await waitFor(()=>expect(link).toHaveBeenCalledWith('c','p',true))
  await waitFor(()=>expect((links().getByRole('button',{name:'Remove the link to Title a'}) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(links().getByRole('button',{name:'Remove the link to Title a'})); await waitFor(()=>expect(link).toHaveBeenLastCalledWith('a','p',false))
  await waitFor(()=>expect((links().getByRole('button',{name:'Title a'}) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(links().getByRole('button',{name:'Title a'}))
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Title a')
  // Its project stands among the properties, and nowhere else.
  const project=()=>screen.getByLabelText('Project') as HTMLSelectElement
  expect([project().value,links().queryByRole('heading')]).toEqual(['p',null])
  fireEvent.click(links().getByRole('button',{name:'Link a record'})); fireEvent.click(links().getByRole('button',{name:'Title c Task'}))
  await waitFor(()=>expect(link).toHaveBeenLastCalledWith('a','c',true))
  await waitFor(()=>expect((button('Delete record') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.change(project(),{target:{value:''}}); fireEvent.click(button('Save changes')); await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
  expect(link).toHaveBeenLastCalledWith('a','p',false)
  fireEvent.click(button('Title p')); fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Typed'}})
  expect((links().getByRole('button',{name:'Title a'}) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Typed')
})

it('asks for two pictures at a time, and not for one that was scrolled past',async()=>{
  const answers:(()=>void)[]=[]
  const picture=vi.spyOn(api,'picture').mockImplementation(()=>new Promise((resolve)=>{answers.push(()=>resolve({dataUrl:'data:image/png;base64,AAAA'}))}))
  const thumbnail=createThumbnails(api), stop=new AbortController(), more=new AbortController().signal
  const one=thumbnail('1',more), two=thumbnail('2',more), three=thumbnail('3',stop.signal), four=thumbnail('4',more)
  expect(picture.mock.calls.map(([id])=>id)).toEqual(['1','2'])
  stop.abort(); answers[0](); await one
  await expect(three).rejects.toThrow()
  await waitFor(()=>expect(picture.mock.calls.map(([id])=>id)).toEqual(['1','2','4']))
  answers[1](); answers[2](); expect(await Promise.all([two,four])).toHaveLength(2)
})

it('opens as the board until somebody uses another view, then with that one, or as the setting says, and a saved view as it was saved',()=>{
  const shown=()=>screen.getAllByRole('radio').filter(item=>item.getAttribute('aria-checked')==='true').map(item=>item.textContent)
  const open=(defaultRecordView:Bootstrap['settings']['general']['defaultRecordView'],workspaceKey='one',opened?:string)=>{
    cleanup();data={...data,workspaceKey,savedViews:[{id:'v',name:'Mine',pinned:false,view:view({mode:'Gallery'})}],settings:{...DEFAULT_SOLUM_SETTINGS,general:{...DEFAULT_SOLUM_SETTINGS.general,defaultRecordView}}};show(opened)
  }
  const untouched=DEFAULT_SOLUM_SETTINGS.general.defaultRecordView
  // What a click wrote while the table opened all the same.
  localStorage.setItem('solum.oneDbView:one','Table')
  open(untouched); expect(shown()).toEqual(['Board'])
  expect(screen.getAllByRole('radio').map(item=>item.textContent)).toEqual(['Board','Table','Gallery','Calendar','Dashboard'])
  open('Table'); expect(shown()).toEqual(['Table'])
  open('Table','one','v'); expect(shown()).toEqual(['Gallery'])
  tab('Calendar'); tab('Dashboard')
  open(untouched); expect(shown()).toEqual(['Calendar'])
  open(untouched,'two'); expect(shown()).toEqual(['Board'])
  localStorage.setItem('solum.oneDbTab:two','Nonsense'); open(untouched,'two'); expect(shown()).toEqual(['Board'])
})

it('starts the board with the tasks, and leaves nothing out once somebody searches, picks a type or uses another view',()=>{
  const type=()=>(screen.getByLabelText('Filter record type') as HTMLSelectElement).value
  show()
  expect([titles(),type()]).toEqual([['Title b','Title c','Title a'],'task'])
  expect(screen.getByText('Records: 3 of 4')).toBeTruthy()
  pick('Search records','title p'); expect([titles(),type()]).toEqual([['Title p'],''])
  pick('Search records',''); expect(type()).toBe('task')
  fireEvent.click(button('Filters')); pick('Priority','high'); expect(titles()).toEqual(['Title p']); pick('Priority','')
  pick('Status','done'); expect([titles(),type()]).toEqual([['Title a'],'task']); pick('Status',''); fireEvent.click(button('Filters'))
  tab('Table'); expect([titles().length,type()]).toEqual([4,''])
  expect(screen.getByText('Records: 4')).toBeTruthy()
  tab('Board'); expect(type()).toBe('task')
  fireEvent.click(button('Filters')); pick('Board columns','type'); expect(titles()).toHaveLength(4)
  pick('Board columns','status'); pick('Filter record type',''); expect([titles().length,type()]).toEqual([4,''])
  tab('Table'); tab('Board'); expect(titles()).toHaveLength(4)
  // Without a task there is nothing that it could start with.
  cleanup(); data={...data,records:[record('n',{type:'note'})]}; show(); expect([titles(),type()]).toEqual([['Title n'],''])
})

it('keeps a new record in sight, also when the board shows only the tasks',async()=>{
  const made=record('n',{type:'note',title:'Title new'}), create=vi.spyOn(api,'create').mockImplementation(async()=>{data={...data,records:[...data.records,made]};return {record:made}})
  const {rerender}=show(); refresh.mockImplementation(async()=>rerender(<View/>))
  fireEvent.click(button('New Record')); pick('Title','Title new'); pick('Type','note'); fireEvent.click(button('Create record'))
  await waitFor(()=>expect(titles()).toContain('Title new'))
  expect(create).toHaveBeenCalledOnce()
})

it('names what is archived beside a board that has no column for it, and shows it with a press',()=>{
  data={...data,records:[record('a'),record('old',{status:'archived'}),record('n',{type:'note',status:'archived'})]}
  show(); const archived=button('Archived 1')
  expect([titles(),archived.getAttribute('aria-pressed')]).toEqual([['Title a'],'false'])
  fireEvent.click(archived); expect(titles()).toEqual(['Title old'])
  fireEvent.click(button('Archived')); expect(titles()).toEqual(['Title a'])
  fireEvent.click(button('Filters')); pick('Board columns','priority')
  expect(titles()).toEqual(['Title a','Title old']); expect(screen.queryByRole('button',{name:/^Archived/})).toBeNull()
})

it('says once what an empty board is for',()=>{
  data={...data,records:[]}; show()
  expect(screen.getByRole('heading',{name:'A place for everything'})).toBeTruthy(); expect(screen.queryByText('No records')).toBeNull()
  fireEvent.click(button('Write your first task')); expect(screen.getByRole('dialog',{name:'New Record'})).toBeTruthy()
})

it('gives files that are dropped beside every record, or chosen with the button, a record of their own, and takes an empty one back',async()=>{
  const create=vi.spyOn(api,'create').mockImplementation(async input=>{const made=record('new',{...input,title:'Title '+input.title} as Partial<OneDbRecord>);data={...data,records:[...data.records,made]};return {record:made}})
  const stored=(name:string)=>({attachment:{id:name,name,kind:'file' as const,mimeType:'text/plain',sizeBytes:5,relativePath:'files/'+name,uploadedAt:''}})
  const upload=vi.spyOn(api,'upload').mockImplementation(async({name})=>stored(name)), remove=vi.spyOn(api,'remove').mockResolvedValue({deleted:true})
  const file=(name:string)=>new File(['hello'],name,{type:'text/plain'}), {container,rerender}=show(), page=container.querySelector('.page')!
  refresh.mockImplementation(async()=>rerender(<View/>))
  const drop=(at:Element,...files:File[])=>fireEvent.drop(at,{dataTransfer:{types:['Files'],items:[],files}})
  drop(screen.getByRole('region',{name:'Done'}),file('한글.pdf'.normalize('NFD')),file('b.txt'))
  expect(await screen.findByRole('dialog',{name:'Edit record'})).toBeTruthy()
  expect(create).toHaveBeenLastCalledWith({type:'task',title:'한글.pdf and 1 more',provenance:'user_direct'})
  expect(upload.mock.calls.map(([{name},id])=>[name.normalize('NFC'),id])).toEqual([['한글.pdf','new'],['b.txt','new']])
  fireEvent.click(button('Close'))
  tab('Gallery'); fireEvent.change(screen.getByLabelText('Add files'),{target:{files:[file('c.txt')]}})
  await waitFor(()=>expect(create).toHaveBeenLastCalledWith({type:'note',title:'c.txt',provenance:'user_direct'}))
  fireEvent.click(await screen.findByRole('button',{name:'Close'}))
  // A card inside takes its own files, and nothing that is no file is taken.
  drop(screen.getByRole('button',{name:/Title b/}),file('d.txt')); await waitFor(()=>expect(upload).toHaveBeenLastCalledWith(expect.objectContaining({name:'d.txt'}),'b'))
  const text=createEvent.drop(page,{dataTransfer:{types:['text/plain'],items:[],files:[]}}); fireEvent(page,text); expect(text.defaultPrevented).toBe(false)
  expect(create).toHaveBeenCalledTimes(2)
  upload.mockRejectedValue(new Error('Request body is too large.')); drop(page,file('film.mov'))
  await waitFor(()=>expect(remove).toHaveBeenCalledExactlyOnceWith('new')); expect(screen.getByText('Request body is too large.')).toBeTruthy(); expect(screen.queryByRole('dialog')).toBeNull()
})

it('says on a task who it was given to, only when somebody has chosen, and nothing for a target that cannot be read',()=>{
  const target=(value:unknown)=>({properties:{taskExecutionTarget:value}})
  data={...data,records:[record('a',target('{"target":"delegate","assignee":"Mina"}')),record('b',target('{"target":"local"}')),record('c',target('{"target":"auto"}')),record('d',target('{broken')),record('e',{type:'note',...target('local')}),record('f')]}
  const said=()=>screen.queryAllByTitle('Who does it').map(item=>item.textContent)
  showTable(); expect(said()).toEqual(['Mina','Only on this computer'])
  fireEvent.click(screen.getByRole('radio',{name:'Board'})); expect(said()).toEqual(['Mina','Only on this computer'])
})

it('makes small copies by both sides without making any larger, and says so when a picture cannot be read',async()=>{
  vi.spyOn(api,'picture').mockResolvedValue({dataUrl:'data:image/png;base64,AAAA'})
  const sizes:number[][]=[], draw=vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:draw} as never)
  vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockImplementation(function(this:HTMLCanvasElement){sizes.push([this.width,this.height]);return 'small'+sizes.length})
  const dimensions=[[1280,320],[10,6400],[8,4]], close=vi.fn(), more=new AbortController().signal, thumbnail=createThumbnails(api)
  vi.stubGlobal('createImageBitmap',vi.fn(async()=>{const [width,height]=dimensions.shift()??[];if(!width) throw new Error('Not a picture');return {width,height,close}}))
  vi.stubGlobal('fetch',vi.fn(async()=>({blob:async()=>new Blob()})))
  try {
    for(const id of ['wide','tall','tiny']) await thumbnail(id,more)
    expect(sizes).toEqual([[640,160],[1,640],[8,4]])
    expect([await thumbnail('wide',more),close.mock.calls.length]).toEqual(['small1',3])
    await expect(thumbnail('broken',more)).rejects.toThrow('Not a picture')
    // Another gallery, such as one of another workspace, starts with none.
    dimensions.push([4,4]); expect(await createThumbnails(api)('wide',more)).toBe('small4')
  } finally {vi.unstubAllGlobals()}
})

it('shows only what a calendar or a plugin has made, with its name, and has no column for it otherwise',()=>{
  data={...data,records:[record('a'),record('e',{type:'event',provenance:'web',properties:{calendar:'Work',calendarEvent:'x'}}),record('w',{provenance:'tool_output',properties:{plugin:'weather'}})]}
  showTable(); expect(screen.queryByRole('columnheader',{name:'Made by'})).toBeNull()
  fireEvent.click(button('Filters')); pick('Made by','calendar')
  expect(titles()).toEqual(['Title e']); expect(screen.getByRole('cell',{name:'Calendar · Work'})).toBeTruthy(); expect(button('Filters: 1')).toBeTruthy()
  fireEvent.click(button('Clear all filters')); expect(screen.queryByRole('columnheader',{name:'Made by'})).toBeNull()
  pick('Sort by','source'); expect(titles()).toEqual(['Title a','Title e','Title w'])
  expect(screen.getAllByRole('row').slice(1).map(row=>row.lastElementChild!.textContent)).toEqual(['You','Calendar · Work','App plugin · weather'])
})

it('says when a calendar that has stopped was read last, over its records and always over the calendar',async()=>{
  const at='2030-01-01T09:00:00Z', calendar=(name:string,syncedAt=at,chosen=true)=>({id:name,name,chosen,syncedAt})
  const calendars=vi.spyOn(api,'calendars').mockResolvedValue({accounts:[{stopped:'2030-01-01T09:15:00Z',calendars:[calendar('Work'),calendar('Off',at,false),calendar('Fine','2030-01-02T09:00:00Z')],taskLists:[]},{calendars:[calendar('Other')],taskLists:[]}]} as unknown as Awaited<ReturnType<typeof api.calendars>>)
  const lines=()=>screen.queryAllByText(/was last read/).map(line=>line.textContent)
  data={...data,records:[record('a'),record('e',{type:'event',provenance:'web',properties:{calendar:'Work',calendarEvent:'x'}})]}
  showTable(); await waitFor(()=>expect(lines()).toEqual([`“Work” was last read ${formatMoment('en',at)}. What has changed there since is missing here.`]))
  pick('Filter record type','task'); expect(lines()).toEqual([])
  fireEvent.click(screen.getByRole('radio',{name:'Calendar'})); expect(lines()).toHaveLength(1)
  // It works again.
  calendars.mockResolvedValue({accounts:[]}); cleanup(); showTable(); await waitFor(()=>expect(calendars).toHaveBeenCalledTimes(2)); expect(lines()).toEqual([])
})

it('draws a part of a large One DB at a time, and more with a press',()=>{
  data.records=Array.from({length:250},(_,i)=>record('n'+i,i===249?{status:'done'}:{}))
  // Counted without the roles, which take seconds for so many.
  const drawn=()=>document.querySelectorAll('.one-db-table tbody tr, [data-board-column] article').length
  const more=(at=0)=>[...document.querySelectorAll('button')].filter(({textContent})=>textContent==='Show more')[at]
  showTable()
  expect(drawn()).toBe(200)
  expect(screen.getByText(/^Records: 250/)).toBeTruthy()
  fireEvent.click(more()!)
  expect([drawn(),more()]).toEqual([250,undefined])
  cleanup(); showTable()
  // The search is over all of them.
  pick('Search records','Title n249'); expect(drawn()).toBe(1)
  pick('Search records',''); fireEvent.click(screen.getByText('Board'))
  expect(drawn()).toBe(201)
  expect(more()!.getAttribute('aria-label')).toBe('Show more: To Do')
  fireEvent.click(more()!); expect(drawn()).toBe(250)
},20_000)

it('gives a record on a right click Open, Copy link, Rename and Move to trash', async () => {
  const stop = installContextMenu({ development: false, onRefresh: vi.fn() })
  try {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const update = vi.spyOn(api, 'update').mockResolvedValue({ record: record('b', { title: 'Renamed' }) }), remove = vi.spyOn(api, 'remove').mockResolvedValue({ deleted: true })
    render(<><ContextMenuLayer/><View/></>); tab('Table')
    const row = () => button('Title b').closest('tr')!
    const openMenu = () => { fireEvent(row(), createEvent.contextMenu(row(), { clientX: 1, clientY: 2 })); expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Open', 'Copy link', 'Rename', 'Move to trash']) }
    openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith('[Title b](solum://record/b)')
    // Open opens the record in its form.
    openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }))
    expect(await screen.findByRole('dialog', { name: 'Edit record' })).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Title b')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit record' })).toBeNull())
    // Rename asks for the new title and sends it with the title that was there.
    openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByLabelText<HTMLInputElement>('Title')
    fireEvent.change(input, { target: { value: 'Renamed' } }); fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('b', { title: 'Renamed' }, { title: 'Title b' }))
    await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull())
    // Move to trash moves it to the trash of One DB and reads the workspace again.
    openMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Move to trash' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('b'))
    expect(refresh).toHaveBeenCalled()
  } finally { stop() }
})

it('opens a moment that a record was made from in the Timeline from the record form (#957)', async()=>{
  const moment=record('m',{type:'capture',title:'Window 9',status:'inbox',provenance:'ocr',startAt:'2026-12-01T09:00:00Z'})
  data={...data,records:[record('n',{type:'note',title:'Title n',partOf:['m']}),moment]}
  vi.spyOn(api,'calendarEvent').mockRejectedValue(new Error('not a calendar event'))
  const openMoment=vi.fn()
  render(<OneDbView data={data} refresh={refresh} openMoment={openMoment} setSavedId={()=>{}}/>)
  fireEvent.click(button('Title n'))
  const dialog=await screen.findByRole('dialog',{name:'Edit record'})
  // The moment the note was made from is a row of the links, and opens the Timeline at its place.
  fireEvent.click(within(dialog).getByRole('button',{name:'Window 9'}))
  expect(openMoment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({id:'m',type:'capture'}))
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Edit record'})).toBeNull())
})

it('goes from one record to the next in the window of a record, as they stand behind it, and asks before a draft goes',async()=>{
  vi.spyOn(api,'calendarEvent').mockRejectedValue(new Error('not a calendar event')); vi.spyOn(api,'recordWork').mockResolvedValue({})
  data={...data,records:[record('a'),record('b',{status:'done'}),record('c')]}; show()
  const title=()=>screen.getByLabelText<HTMLInputElement>('Title').value, arrow=(key:string,on:Element=screen.getByRole('dialog',{name:'Edit record'}))=>fireEvent.keyDown(on,{key,altKey:true})
  const ends=()=>['Previous record','Next record'].map(name=>(button(name) as HTMLButtonElement).disabled)
  // On the board one column comes after the other.
  fireEvent.click(button('Title a')); expect(ends()).toEqual([true,false])
  fireEvent.click(button('Next record')); expect([title(),...ends()]).toEqual(['Title c',false,false])
  arrow('ArrowDown'); expect([title(),...ends()]).toEqual(['Title b',false,true]); arrow('ArrowUp'); expect(title()).toBe('Title c')
  // In a field these keys belong to the text.
  arrow('ArrowUp',screen.getByLabelText('Title')); expect(title()).toBe('Title c')
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Mine'}}); arrow('ArrowUp'); expect(title()).toBe('Mine')
  fireEvent.click(button('Discard')); expect(title()).toBe('Title a'); fireEvent.click(button('Close'))
  tab('Table'); fireEvent.click(button('Title a')); fireEvent.click(button('Next record')); expect(title()).toBe('Title b')
})
