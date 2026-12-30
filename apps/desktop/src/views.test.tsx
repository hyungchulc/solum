// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type OneDbRecord, type SavedView } from './api'
import { DEFAULT_VIEW } from '../../../packages/core/src/db/recordViews'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { OneDbView } from './components/OneDbView'
import { createThumbnails } from './thumbnails'
import { lastOneDb, ONE_DB_SCREEN_KEY } from './oneDbScreen'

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
const titles=()=>screen.queryAllByRole('button',{name:/^Title /}).map(item=>item.textContent)
beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true}
  HTMLDialogElement.prototype.close=function(){this.open=false}
  data={records:[
    record('a',{partOf:['p'],status:'done',properties:{cost:3}}),record('b',{partOf:['p'],dueAt:'2030-01-02',tags:['work'],properties:{cost:20}}),
    record('p',{type:'project',priority:'high'}),record('c',{attachments:[image]}),
  ],savedViews:[],captures:{total:0,listed:0},evaluatedDashboards:[],settings:DEFAULT_SOLUM_SETTINGS} as unknown as Bootstrap
})
afterEach(()=>{ cleanup(); vi.restoreAllMocks(); refresh.mockReset(); localStorage.clear() })

it('shows what is in a project, and sorts by a property with the empty ones last',()=>{
  show()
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

it('takes a property to filter by only once Korean or Japanese is not composed any more',()=>{
  show(); fireEvent.click(button('Filters')); pick('Property','cost'); pick('Value','20')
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
  show()
  pick('Search records','한글'); expect(screen.getAllByRole('button',{name:title})).toHaveLength(1)
  pick('Search records',''); fireEvent.click(button('Title p')); fireEvent.click(button('Link a record')); pick('Find a record to link','한글')
  expect(button(title+' Task')).toBeTruthy()
})

it('links records from both sides, and does not lose what was typed',async()=>{
  const link=vi.spyOn(api,'linkRecord').mockResolvedValue({record:data.records[0]})
  show(); fireEvent.click(button('Title p'))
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
  expect(links().getByRole('heading').textContent).toBe('Part of')
  fireEvent.click(links().getByRole('button',{name:'Link a record'})); fireEvent.click(links().getByRole('button',{name:'Title c Task'}))
  await waitFor(()=>expect(link).toHaveBeenLastCalledWith('a','c',true))
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Typed'}})
  expect((links().getByRole('button',{name:'Title p'}) as HTMLButtonElement).disabled).toBe(true)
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

const shown=()=>screen.getByRole('radiogroup',{name:'Database view'}).querySelector('[aria-checked="true"]')!.textContent
const opensWith=(oneDbOpensWith:typeof DEFAULT_SOLUM_SETTINGS.general.oneDbOpensWith)=>{data={...data,settings:{...DEFAULT_SOLUM_SETTINGS,general:{...DEFAULT_SOLUM_SETTINGS.general,oneDbOpensWith}}}}
const again=(opened?:string)=>{cleanup();show(opened)}

it('opens as a table at first, and then with the view and the board columns that were used last in this workspace',()=>{
  data={...data,workspaceKey:'one'}
  show(); expect(shown()).toBe('Table')
  fireEvent.click(screen.getByRole('radio',{name:'Board'})); fireEvent.click(button('Filters')); pick('Board columns','priority'); pick('Search records','title b')
  again(); expect(shown()).toBe('Board')
  expect(screen.getByRole('region',{name:'High'})).toBeTruthy()
  // Only how it looks is kept, never what was looked for.
  expect(titles()).toHaveLength(4)
  expect(localStorage.getItem(ONE_DB_SCREEN_KEY+'one')).toBe('{"screen":"Board","group":"priority"}')
  for(const name of ['Dashboard','Calendar','Gallery','Table']) {
    fireEvent.click(screen.getByRole('radio',{name})); again(); expect(shown()).toBe(name)
  }
  fireEvent.click(screen.getByRole('radio',{name:'Board'}))
  data={...data,workspaceKey:'two'}; again(); expect(shown()).toBe('Table')
  data={...data,workspaceKey:'one'}; again(); expect(shown()).toBe('Board')
})

it('leaves a saved view as it was saved, and does not count it as the view used last',()=>{
  data={...data,workspaceKey:'one',savedViews:[{id:'v',name:'Mine',pinned:true,view:view({mode:'Gallery',group:'type'})}]}
  show(); fireEvent.click(screen.getByRole('radio',{name:'Dashboard'}))
  again('v'); expect(shown()).toBe('Gallery')
  opensWith('Calendar'); again('v'); expect(shown()).toBe('Gallery')
  opensWith('last'); again(); expect(shown()).toBe('Dashboard')
  // Back to all records, what is on the screen stays, and is what was used.
  again('v'); pick('Saved view',''); expect(shown()).toBe('Gallery')
  again(); expect(shown()).toBe('Gallery')
  expect(lastOneDb('one').group).toBe('status')
})

it('opens with the view from the settings, and still knows the columns of the board',()=>{
  localStorage.setItem(ONE_DB_SCREEN_KEY+'one','{"screen":"Gallery","group":"priority"}')
  data={...data,workspaceKey:'one'}
  for(const name of ['Dashboard','Calendar','Table','Board'] as const) {opensWith(name); again(); expect(shown()).toBe(name)}
  expect(screen.getByRole('region',{name:'High'})).toBeTruthy()
  fireEvent.click(screen.getByRole('radio',{name:'Table'})); again(); expect(shown()).toBe('Board')
})

it.each(['not json','null','[]','{"screen":"Hologram","group":3}'])('opens as a table when what was kept is %s',kept=>{
  localStorage.setItem(ONE_DB_SCREEN_KEY+'one',kept); data={...data,workspaceKey:'one'}
  show(); expect(shown()).toBe('Table')
})

it('shows only what a calendar or a plugin has made, with its name, and has no column for it otherwise',()=>{
  data={...data,records:[record('a'),record('e',{type:'event',provenance:'web',properties:{calendar:'Work',calendarEvent:'x'}}),record('w',{provenance:'tool_output',properties:{plugin:'weather'}})]}
  show(); expect(screen.queryByRole('columnheader',{name:'Made by'})).toBeNull()
  fireEvent.click(button('Filters')); pick('Made by','calendar')
  expect(titles()).toEqual(['Title e']); expect(screen.getByRole('cell',{name:'Calendar · Work'})).toBeTruthy(); expect(button('Filters: 1')).toBeTruthy()
  fireEvent.click(button('Clear all filters')); expect(screen.queryByRole('columnheader',{name:'Made by'})).toBeNull()
  pick('Sort by','source'); expect(titles()).toEqual(['Title a','Title e','Title w'])
  expect(screen.getAllByRole('row').slice(1).map(row=>row.lastElementChild!.textContent)).toEqual(['You','Calendar · Work','App plugin · weather'])
})
