// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {TimelineSearch} from './components/TimelineSearch'
import {WorkspaceApi} from './workspace'
import type {Api,LocalSearchSnapshot} from './api'
afterEach(cleanup)
const session:LocalSearchSnapshot={sessionId:'12345678-1234-4234-8234-123456789abc',workspaceKey:'fixture',query:'invented',filters:{type:'note'},records:[{recordId:'12345678-1234-4234-8234-123456789abd',title:'Fixture note',type:'note',at:'2026-12-01',excerpt:'Synthetic text',score:1,inText:true}],memory:{skipped:true,hits:[]},createdAt:'2026-12-01'}
it('restores the exact existing search and selected item, folds without requery, hands off with Cmd+Enter',async()=>{
  const get=vi.fn().mockResolvedValue(session),create=vi.fn(),handoff=vi.fn()
  render(<WorkspaceApi value={{localSearchSession:get,createLocalSearch:create} as unknown as Api}><TimelineSearch workspaceKey="fixture" initial={{query:'invented',filters:{type:'note'},sessionId:session.sessionId}} onHandoff={handoff} onCapture={vi.fn()}/></WorkspaceApi>)
  const hit=await screen.findByRole('button',{name:/Fixture note/})
  fireEvent.click(hit)
  fireEvent.click(screen.getByRole('button',{name:'Search records and memory'}))
  expect(screen.queryByRole('button',{name:/Fixture note/})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Search records and memory'}))
  expect(screen.getByRole('button',{name:/Fixture note/}).getAttribute('aria-pressed')).toBe('true')
  const input=screen.getByRole('textbox',{name:'Search records and memory'})
  for(const extra of [{repeat:true},{isComposing:true},{keyCode:229},{shiftKey:true},{altKey:true}])
    fireEvent.keyDown(input,{key:'Enter',metaKey:true,...extra})
  expect(handoff).not.toHaveBeenCalled()
  fireEvent.keyDown(input,{key:'Enter',metaKey:true})
  expect(handoff).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({sessionId:session.sessionId,selected:{kind:'record',id:session.records[0]!.recordId}}))
  expect(get).toHaveBeenCalledOnce();expect(create).not.toHaveBeenCalled()
})
it('does not hand off a snapshot for a stale workspace',async()=>{
  const get=vi.fn().mockResolvedValue({...session,workspaceKey:'other'}),handoff=vi.fn()
  render(<WorkspaceApi value={{localSearchSession:get} as unknown as Api}><TimelineSearch workspaceKey="fixture" initial={{query:'invented',sessionId:session.sessionId}} onHandoff={handoff} onCapture={vi.fn()}/></WorkspaceApi>)
  await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy())
  expect(screen.queryByRole('button',{name:/Continue in Home chat/})).toBeNull()
  expect(handoff).not.toHaveBeenCalled()
})
