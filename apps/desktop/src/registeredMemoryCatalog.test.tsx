// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {api,type Bootstrap} from './api'
import {RegisteredMemoryCatalog} from './components/RegisteredMemoryCatalog'
import {initializeI18n} from './i18n'

type Status = Bootstrap['memoryStatuses'][number]
const status = (kind:Status['kind'],extra:Partial<Status>={}):Status => ({
  kind,rootDir:'/fixture/private-root',fileCount:0,pendingProposals:0,currentRevision:'fixture',instance:kind+'-id',...extra
})
const row = (name:string)=>within(screen.getByRole('article',{name}))
const click = (name:string)=>act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})
const confirm = async()=>{
  const button=screen.getByRole('button',{name:'Replace memory'}) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox',{name:/New notes and searches/}))
  await click('Replace memory')
}
const initial = [status('memory-forest'),status('llm-wiki')]
beforeEach(()=>{act(()=>initializeI18n().setPreference('en'))})
afterEach(()=>{cleanup();vi.restoreAllMocks()})

it('lists supported backends and custom plugins before connection, counts only working systems, and searches locally',()=>{
  const http=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('unexpected request'))
  const data=[...initial,status('custom:my-store',{name:'My custom store',readOnly:true,pluginDir:'/fixture/private-plugin'}),
    status('custom:unavailable',{problem:'fixture internal error',name:'Offline store',unavailableDir:'/fixture/private-path'})]
  const props={memoryStatuses:data,activeMemorySystem:'custom:unavailable' as const,onConnectedCount:vi.fn(),onMatchCount:vi.fn()}
  const view=render(<RegisteredMemoryCatalog {...props}/>)
  screen.getByRole('heading',{name:'Memory'})
  for(const name of ['Memory Forest','LLM Wiki','Mem0','SQLite','A folder of Markdown notes','Add another memory'])row(name)
  const custom=row('My custom store')
  custom.getByText('my-store');custom.getByText('Read only');custom.getByText('Not connected')
  const offline=row('Offline store')
  offline.getByText('Active memory');offline.getByText('Unavailable')
  expect(offline.queryByText('Connected')).toBeNull()
  expect(view.container.textContent).not.toContain('/fixture/private')
  expect(view.container.textContent).not.toContain('fixture internal error')
  expect(props.onConnectedCount).toHaveBeenLastCalledWith(0)
  view.rerender(<RegisteredMemoryCatalog {...props} query="oBsidian"/>)
  row('A folder of Markdown notes')
  expect(props.onMatchCount).toHaveBeenLastCalledWith(1)
  view.rerender(<RegisteredMemoryCatalog {...props} query="no such service"/>)
  expect(view.container.textContent).toBe('')
  expect(props.onMatchCount).toHaveBeenLastCalledWith(0)
  expect(http).not.toHaveBeenCalled()
})

it('keeps choices visible with an empty registry without claiming an active or available system',()=>{
  render(<RegisteredMemoryCatalog memoryStatuses={[]} activeMemorySystem="memory-forest"/>)
  expect(screen.queryByText('Active memory')).toBeNull()
  expect(screen.queryByText('Connected')).toBeNull()
  for(const name of ['Memory Forest','LLM Wiki','Mem0','SQLite','A folder of Markdown notes']){
    row(name).getByText('Not connected')
    row(name).getByRole('button',{name:'Connect '+name})
  }
})

it('requires explicit replacement and uses the reviewed SQLite connection only',async()=>{
  const sqlite=status('custom:one-file',{pluginDir:'solum:memory-plugin',name:'SQLite'})
  const look=vi.spyOn(api,'lookAtMemoryPlugin').mockResolvedValue({id:'one-file',digest:'checked'} as never)
  const add=vi.spyOn(api,'addMemoryPlugin').mockResolvedValue({kind:sqlite.kind,status:sqlite})
  const select=vi.spyOn(api,'switchMemory').mockResolvedValue({active:sqlite.kind,status:sqlite})
  const refresh=vi.fn()
  const view=render(<RegisteredMemoryCatalog memoryStatuses={initial} activeMemorySystem="memory-forest" refresh={refresh}/>)
  await click('Connect SQLite')
  expect(look).not.toHaveBeenCalled()
  await click('Keep this memory')
  expect(add).not.toHaveBeenCalled()
  await click('Connect SQLite')
  await confirm()
  expect(look).toHaveBeenCalledExactlyOnceWith('solum:memory-plugin')
  expect(add).toHaveBeenCalledExactlyOnceWith('solum:memory-plugin',undefined,'checked','memory-forest-id')
  expect(select).not.toHaveBeenCalled()
  view.rerender(<RegisteredMemoryCatalog memoryStatuses={[...initial,sqlite]} activeMemorySystem="memory-forest" refresh={refresh}/>)
  await click('Connect SQLite')
  await confirm()
  expect(select).toHaveBeenCalledExactlyOnceWith(sqlite.kind,sqlite.instance,initial[0].instance)
  expect(refresh).toHaveBeenCalledTimes(2)
  view.rerender(<RegisteredMemoryCatalog memoryStatuses={[...initial,sqlite]} activeMemorySystem={sqlite.kind} refresh={refresh}/>)
  row('SQLite').getByText('Active memory')
  row('Memory Forest').getByText('Not connected')
  row('Mem0').getByText('Not connected')
})

it('offers the custom plugin review directly, without discovering another plugin or running it first',async()=>{
  const listed=vi.spyOn(api,'includedMemoryPlugins')
  const add=vi.spyOn(api,'addMemoryPlugin')
  vi.spyOn(api,'lookAtMemoryPlugin').mockResolvedValue({id:'sample',name:'Sample',digest:'checked'} as never)
  render(<RegisteredMemoryCatalog memoryStatuses={initial} activeMemorySystem="memory-forest"/>)
  await click('Connect Add another memory')
  fireEvent.change(screen.getByLabelText('Plugin folder'),{target:{value:'/synthetic/plugin'}})
  await click('Add')
  screen.getByRole('group',{name:'Run this plugin?'})
  expect(listed).not.toHaveBeenCalled()
  expect(add).not.toHaveBeenCalled()
})

it('waits for server details and consent, clears the password, and keeps the user on the entry after an error',async()=>{
  const connect=vi.spyOn(api,'connectMem0').mockRejectedValue(new Error('Could not connect'))
  render(<RegisteredMemoryCatalog memoryStatuses={initial} activeMemorySystem="memory-forest"/>)
  await click('Connect Mem0')
  const form=row('Mem0').getByRole('form')
  fireEvent.change(screen.getByLabelText('Address of the server'),{target:{value:'http://localhost:8888'}})
  const key=screen.getByLabelText('Server API key (optional)') as HTMLInputElement
  fireEvent.change(key,{target:{value:'test-key'}})
  fireEvent.submit(form)
  expect(connect).not.toHaveBeenCalled()
  fireEvent.click(row('Mem0').getByRole('checkbox'))
  fireEvent.submit(form)
  expect(connect).not.toHaveBeenCalled()
  expect(key.value).toBe('')
  await confirm()
  await waitFor(()=>screen.getByRole('alert'))
  expect(connect).toHaveBeenCalledExactlyOnceWith({address:'http://localhost:8888',user:'solum',key:'test-key',consent:true},'memory-forest-id')
  expect(key.value).toBe('')
  expect(row('Mem0').queryByRole('form')).toBeNull()
})

it('reloads a broken registration and requires confirmation before disconnecting, with no duplicate card',async()=>{
  const plugin=status('custom:mem0',{pluginDir:'solum:memory-plugin-mem0#'+'a'.repeat(32),problem:'offline'})
  const reload=vi.spyOn(api,'addMemoryPlugin').mockResolvedValue({kind:plugin.kind,status:plugin})
  const remove=vi.spyOn(api,'removeMemoryPlugin').mockResolvedValue({removed:plugin.kind})
  const view=render(<RegisteredMemoryCatalog memoryStatuses={[...initial,plugin]} activeMemorySystem="llm-wiki"/>)
  row('Mem0').getByText('Not connected')
  await click('Connect Mem0')
  await confirm()
  expect(reload).toHaveBeenCalledExactlyOnceWith(plugin.pluginDir,plugin.kind,undefined,'llm-wiki-id')
  view.rerender(<RegisteredMemoryCatalog memoryStatuses={[...initial,{...plugin,problem:undefined}]} activeMemorySystem="llm-wiki"/>)
  fireEvent.click(row('Mem0').getByRole('button',{name:'Manage'}))
  await click('Forget Mem0')
  expect(remove).not.toHaveBeenCalled()
  await click('Forget registration')
  expect(remove).toHaveBeenCalledExactlyOnceWith(plugin.kind)
})

it.each(['/vault','C:\\Notes\\Vault'])('opens a local Markdown folder directly (%s) and asks before running',async path=>{
  const look=vi.spyOn(api,'lookAtMemoryPlugin').mockResolvedValue({id:'markdown-folder',name:'Markdown folder',digest:'checked'} as never)
  const add=vi.spyOn(api,'addMemoryPlugin').mockResolvedValue({kind:'custom:markdown-folder',status:status('custom:markdown-folder')})
  render(<RegisteredMemoryCatalog memoryStatuses={initial} activeMemorySystem="memory-forest"/>)
  await click('Connect A folder of Markdown notes')
  fireEvent.change(screen.getByLabelText('Folder with your notes'),{target:{value:path}})
  await click('Add')
  expect(look).toHaveBeenCalledExactlyOnceWith('solum:memory-plugin-markdown#'+path)
  expect(add).not.toHaveBeenCalled()
  await click('Run and add')
  expect(add).not.toHaveBeenCalled()
  await confirm()
  expect(add).toHaveBeenCalledExactlyOnceWith('solum:memory-plugin-markdown#'+path,undefined,'checked','memory-forest-id')
})

it('discards approval when another window changes the source, and reports just one active memory',async()=>{
  const select=vi.spyOn(api,'switchMemory')
  const props={memoryStatuses:initial,activeMemorySystem:'memory-forest' as const,onConnectedCount:vi.fn()}
  const view=render(<RegisteredMemoryCatalog {...props}/>)
  expect(props.onConnectedCount).toHaveBeenLastCalledWith(1)
  await click('Connect LLM Wiki')
  fireEvent.click(screen.getByRole('checkbox',{name:/New notes and searches/}))
  view.rerender(<RegisteredMemoryCatalog {...props} memoryStatuses={[status('memory-forest',{instance:'changed'}),initial[1]]}/>)
  expect(screen.queryByRole('group',{name:'Replace memory'})).toBeNull()
  expect(select).not.toHaveBeenCalled()
})
