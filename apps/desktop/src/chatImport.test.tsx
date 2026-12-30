// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type ChatPreview, type Conversation } from './api'
import { ConversationList } from './components/ConversationList'
import { initializeI18n } from './i18n'

const preview = (more: Partial<ChatPreview> = {}) => ({ preview: {
  receipt: 'r1', counts: { create: 1, add: 1, same: 0, changed: 1 }, since: '2024-03-01T12:00:00.000Z', until: '2026-01-05T12:00:00.000Z', files: 1200, steps: 3, leftOut: 2,
  chats: [{ title: 'Heron', from: 'chatgpt', action: 'create', updatedAt: '2026-01-05T12:00:00.000Z', turns: 2, added: 2 }, { title: 'Wren', from: 'claude', action: 'changed', updatedAt: '2025-01-05T12:00:00.000Z', turns: 1, added: 0 }], ...more,
} as ChatPreview })
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const open = async () => {
  render(<ConversationList workspace="/w" forest={false} disabled={false} open={() => {}} changed={() => {}} close={() => {}}/>)
  await screen.findByText('ChatGPT · Jan 5, 2026'); fireEvent.click(button('Import chats'))
}
const look = async () => { fireEvent.change(screen.getByRole('textbox', { name: 'Zip file or folder on this computer' }), { target: { value: ' /export.zip ' } }); await act(async () => fireEvent.click(button('Show what would happen'))) }

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  act(() => initializeI18n().setPreference('en'))
  vi.spyOn(api, 'conversations').mockResolvedValue({ conversations: [{ id: 'a', title: 'Heron', pinned: false, onDevice: false, importedFrom: 'chatgpt', createdAt: '2026-01-05T12:00:00.000Z', updatedAt: '2026-01-05T12:00:00.000Z' } as Conversation] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('shows what would come in, imports exactly that, and looks at the list again', async () => {
  const seen = vi.spyOn(api, 'previewChats').mockResolvedValue(preview()), bring = vi.spyOn(api, 'importChats').mockResolvedValue({ result: { created: 1, grown: 1 } })
  await open(); await look()
  expect(seen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspace: '/w', source: { path: '/export.zip' } }))
  const plan = screen.getByRole('region', { name: 'What would happen' }).textContent
  for (const text of ['Mar 1, 2024 – Jan 5, 2026', 'New: 1', 'With new messages: 1', 'Left as they are here: 1', '1,200 pictures and files, 3 steps of tools', 'Empty, or in a form that Solum does not know: 2', 'HeronChatGPT · Jan 5, 2026 · New', 'WrenClaude · Jan 5, 2025 · Left as it is here']) expect(plan).toContain(text)
  expect(bring).not.toHaveBeenCalled(); const before = vi.mocked(api.conversations).mock.calls.length
  await act(async () => fireEvent.click(button('Import 2')))
  expect(bring).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: { path: '/export.zip' } }), 'r1')
  expect(screen.getByRole('status').textContent).toContain('New chats: 1. Chats with new messages: 1.')
  await waitFor(() => expect(vi.mocked(api.conversations).mock.calls.length).toBeGreaterThan(before))
})

it('takes the file as it was downloaded, and asks again when something has changed', async () => {
  const seen = vi.spyOn(api, 'previewChats').mockResolvedValueOnce(preview()).mockResolvedValueOnce(preview({ receipt: 'r2', counts: { create: 0, add: 0, same: 2, changed: 0 }, files: 0, steps: 0, leftOut: 0 }))
  vi.spyOn(api, 'importChats').mockRejectedValue(Object.assign(new Error('changed since'), { status: 409 }))
  await open()
  await act(async () => { fireEvent.change(screen.getByLabelText('Choose the export…'), { target: { files: [new File(['zip'], 'export.zip')] } }) })
  await waitFor(() => expect(seen).toHaveBeenCalledWith(expect.objectContaining({ source: { files: [{ path: 'export.zip', contentBase64: btoa('zip') }] } })))
  await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Import 2' })))
  expect(screen.getByRole('alert').textContent).toBe('changed since'); expect(button('Import 0').disabled).toBe(true)
  // Another look, and nothing is left of this one.
  fireEvent.click(button('Cancel')); expect(screen.queryByRole('region', { name: 'What would happen' })).toBeNull()
})


it('keeps legacy archive search, rename, pin and explicit deletion guarded (component only, not mounted in Home)',async()=>{
  const a={id:'a',title:'Archive A',pinned:false,onDevice:false,createdAt:'2026-01-05',updatedAt:'2026-01-05'} as Conversation
  const b={...a,id:'b',title:'Archive B',pinned:true}
  const list=vi.mocked(api.conversations).mockResolvedValue({conversations:[a,b]})
  const change=vi.spyOn(api,'updateConversation').mockImplementation(async(id,patch)=>({conversation:{...(id==='a'?a:b),...patch}}))
  const remove=vi.spyOn(api,'deleteConversation').mockResolvedValue({deleted:true})
  const opened=vi.fn(),changed=vi.fn()
  render(<ConversationList workspace="/w" forest={false} disabled={false} open={opened} changed={changed} close={vi.fn()}/>)
  fireEvent.click(await screen.findByRole('button',{name:/^Archive A/}));expect(opened).toHaveBeenCalledWith('a')
  await act(async()=>fireEvent.click(button('Pin Archive A')));expect(change).toHaveBeenLastCalledWith('a',{pinned:true})
  await act(async()=>fireEvent.click(await screen.findByRole('button',{name:'Unpin Archive B'})));expect(change).toHaveBeenLastCalledWith('b',{pinned:false})
  fireEvent.click(await screen.findByRole('button',{name:'Rename Archive A'}))
  fireEvent.change(screen.getByRole('textbox',{name:'Name of the chat'}),{target:{value:' New name '}});await act(async()=>fireEvent.click(button('Save')))
  expect(change).toHaveBeenLastCalledWith('a',{title:'New name'});expect(changed).toHaveBeenCalledWith('a',expect.objectContaining({title:'New name'}))
  fireEvent.change(screen.getByRole('searchbox',{name:'Search chats'}),{target:{value:'hel'}});await waitFor(()=>expect(list).toHaveBeenLastCalledWith('hel',expect.any(AbortSignal)))
  fireEvent.click(await screen.findByRole('button',{name:'Delete Archive A'}));expect(remove).not.toHaveBeenCalled()
  fireEvent.click(button('Cancel'));expect(remove).not.toHaveBeenCalled()
  fireEvent.click(button('Delete Archive B'));await act(async()=>fireEvent.click(button('Delete')));expect(remove).toHaveBeenLastCalledWith('b')
  fireEvent.click(await screen.findByRole('button',{name:'Delete Archive A'}));await act(async()=>fireEvent.click(button('Delete')))
  expect(remove.mock.calls).toEqual([['b'],['a']])
})
