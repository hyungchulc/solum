// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiOf, showWorkspace, type ExportPlan, type ExportState } from './api'
import { ExportPanel } from './components/ExportPanel'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const wiki = { system: 'llm-wiki', dir: '/me/wiki' }, forest = { system: 'memory-forest', dir: '/me/forest' }
const plan: ExportPlan = { bytes: 5_000_000, elsewhere: [wiki, forest], counts: { records: 1200, captures: 3, trash: 1, chats: 4, meetings: 2, files: 9 } }
const state = (more: Partial<ExportState> = {}): ExportState => ({ id: 'one', running: false, step: 'files', written: { files: 0, bytes: 0 }, expected: 5_000_000, ...more })
const result = { folder: '/out/solum-export-1', files: 20, bytes: 4_000_000, counts: { ...plan.counts, memoryPages: 0 }, leftOut: [], elsewhere: [], unknown: [], unfinished: [] }

/** What solumd would answer. The app's own `api.ts` does the asking. */
let now: ExportState | null, answers: Record<string, () => [status: number, body: object]>, sent: { method: string; path: string; body?: unknown }[]
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  now = null; sent = []
  answers = { 'GET export': () => [200, { export: now }], 'GET export/plan': () => [200, { plan }] }
  vi.stubGlobal('fetch', async (url: string, { method, body }: RequestInit) => {
    const path = url.slice('/api/'.length), [status, answer] = answers[`${method} ${path}`]!()
    sent.push({ method: method!, path, ...(body !== undefined && { body: JSON.parse(body as string) }) })
    return new Response(JSON.stringify(answer), { status })
  })
  showWorkspace('key')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); showWorkspace(undefined) })

const show = async () => { const view = render(<WorkspaceApi value={apiOf('key')}><ExportPanel workspace="/w"/></WorkspaceApi>); await act(async () => {}); return view }
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const type = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Folder that gets the export' }), { target: { value: text } })

it('says before it starts what goes out, how much it is and that anyone can read it, and sends only what was chosen', async () => {
  await show()
  expect(screen.getByText('About 5 MB. Records: 1,200. Captures: 3. In the trash: 1. Chats: 4. Meetings: 2. Files: 9.')).toBeTruthy()
  expect(screen.getByText(/^The export is not encrypted\..*Passwords, tokens and keys/)).toBeTruthy()
  expect(button('Export everything').disabled).toBe(true)
  type(' /out ')
  const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
  expect(boxes.map(({ checked }) => checked)).toEqual([false, false])
  fireEvent.click(screen.getByRole('checkbox', { name: 'LLM Wiki: /me/wiki' }))
  answers['POST export'] = () => [200, { export: now = state({ running: true }) }]
  // Enter in the field does the same as the button.
  await act(async () => { fireEvent.submit(button('Export everything').closest('form')!) })
  expect(sent.filter(({ method }) => method === 'POST')).toEqual([{ method: 'POST', path: 'export', body: { workspace: '/w', folder: '/out', language: 'en', copy: [wiki] } }])
  expect(button('Exporting…').disabled).toBe(true)
})

it('shows how far it is, stops it, and tells how it ended', async () => {
  now = state({ running: true, written: { files: 3, bytes: 1_000_000 } })
  await show()
  const bar = screen.getByRole('progressbar', { name: 'Export everything' }) as HTMLProgressElement
  expect([bar.value, bar.max, screen.getByRole('status').textContent]).toEqual([1_000_000, 5_000_000, 'Copying your files…'])
  now = state({ running: true, step: 'finishing', written: { files: 9, bytes: 6_000_000 } })
  await later(1000)
  expect([bar.hasAttribute('value'), screen.getByRole('status').textContent]).toEqual([false, 'Finishing the export…'])
  answers['DELETE export/one'] = () => [200, { export: now = state({ stopped: true, left: '/out/.solum-export.partial' }) }]
  await act(async () => { fireEvent.click(button('Stop')) })
  expect(screen.getByRole('status').textContent).toBe('The export was stopped.')
  expect(screen.getByRole('alert').textContent).toContain('A part of it is still in /out/.solum-export.partial.')
  const asked = sent.length
  await later(20_000)
  // Nothing is asked any more once it has ended.
  expect(sent.length).toBe(asked)
})

it('shows where a folder with a link leads, sends exactly that, and says that it was not copied', async () => {
  const linked = { ...wiki, leadsTo: '/disk/wiki' }
  answers['GET export/plan'] = () => [200, { plan: { ...plan, elsewhere: [linked] } }]
  answers['POST export'] = () => [200, { export: now = state({ result: { ...result, elsewhere: [{ ...linked, copied: false }], leftOut: [{ what: 'memory/llm-wiki, wiki', reason: 'no_folder' }] } }) }]
  await show()
  type('/out')
  fireEvent.click(screen.getByRole('checkbox', { name: 'LLM Wiki: /me/wiki (It is a link to /disk/wiki.)' }))
  await act(async () => { fireEvent.click(button('Export everything')) })
  expect(sent.find(({ method }) => method === 'POST')!.body).toMatchObject({ copy: [linked] })
  expect(screen.getByRole('listitem').textContent).toBe('memory/llm-wiki, wiki: The folder is not there, such as on a disk that is not connected.')
})

it('names what is not in it', async () => {
  now = state({ result: { ...result, leftOut: [{ what: 'notes/attachments/Plan/a.pdf', reason: 'missing' }], unknown: ['new_table'], unfinished: ['/out/.old.partial'] } })
  await show()
  expect(screen.getByRole('status').textContent).toBe('Exported to /out/solum-export-1. Files: 20. Size: 4 MB.')
  expect(screen.getByText('Not in it: 1')).toBeTruthy()
  expect(screen.getByRole('listitem').textContent).toBe('notes/attachments/Plan/a.pdf: The file is missing.')
  expect(screen.getByRole('alert').textContent).toContain('new_table')
  expect(screen.getByText(/cut off earlier.*\/out\/\.old\.partial/)).toBeTruthy()
})

it('says why it failed in the language of the app, and goes on asking while solumd does not answer', async () => {
  const key = 'There is no folder at {path}.'
  now = state({ error: 'There is no folder at /x.', errorText: { key, params: { path: '/x' } } })
  await show()
  expect(screen.getByRole('alert').textContent).toBe('There is no folder at /x.')
  act(() => initializeI18n().setPreference('ko'))
  expect([screen.getByRole('status').textContent, screen.getByRole('alert').textContent]).toEqual(['내보내지 못했습니다.', expect.stringMatching(/\/x/)])
  expect(screen.getByRole('alert').textContent).not.toContain('There is no')
  cleanup()
  act(() => initializeI18n().setPreference('en'))
  now = null
  answers['GET export'] = () => [500, { error: 'Internal error.' }]
  await show()
  expect(screen.getByRole('alert').textContent).toBe('Internal error.')
  answers['GET export'] = () => [200, { export: now }]
  await later(5000)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says why nothing can be exported yet, also when the rest is answered, and asks again', async () => {
  let answer = () => {}
  const slow = new Promise<void>(resolve => { answer = resolve }), fetched = fetch
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { if (url === '/api/export') await slow; return fetched(url, init) })
  answers['GET export/plan'] = () => [500, { error: 'Internal error.' }]
  await show(); type('/out')
  await act(async () => { answer() })
  expect([button('Export everything').disabled, screen.getByRole('alert').textContent]).toEqual([true, 'Internal error.'])
  answers['GET export/plan'] = () => [200, { plan }]
  await later(5000)
  expect([button('Export everything').disabled, screen.queryByRole('alert')]).toEqual([false, null])
})

it('cannot submit without a current plan or after the status check fails, even through the form',async()=>{
  answers['GET export']=()=>[500,{error:'Fixture state unavailable'}]
  await show();type('/out')
  await act(async()=>{fireEvent.submit(button('Export everything').closest('form')!)})
  expect(sent.filter(entry=>entry.method==='POST')).toHaveLength(0)
  answers['GET export']=()=>[200,{export:null}]
  answers['GET export/plan']=()=>[500,{error:'Fixture plan unavailable'}]
  await later(5000)
  expect(button('Export everything').disabled).toBe(true)
  await act(async()=>fireEvent.submit(button('Export everything').closest('form')!))
  expect(sent.filter(entry=>entry.method==='POST')).toHaveLength(0)
  answers['GET export/plan']=()=>[200,{plan}]
  await later(5000)
  expect(button('Export everything').disabled).toBe(false)
})
it('clears an old export plan and external folder choice after completion before allowing another export',async()=>{
  await show();type('/out')
  fireEvent.click(screen.getByRole('checkbox',{name:'LLM Wiki: /me/wiki'}))
  answers['POST export']=()=>[200,{export:now=state({result})}]
  answers['GET export/plan']=()=>[500,{error:'Fixture changed plan'}]
  await act(async()=>fireEvent.submit(button('Export everything').closest('form')!))
  expect(button('Export everything').disabled).toBe(true)
  expect(screen.queryByRole('checkbox',{name:'LLM Wiki: /me/wiki'})).toBeNull()
  await act(async()=>fireEvent.submit(button('Export everything').closest('form')!))
  expect(sent.filter(entry=>entry.method==='POST')).toHaveLength(1)
  answers['GET export/plan']=()=>[200,{plan}]
  await later(5000)
  expect((screen.getByRole('checkbox',{name:'LLM Wiki: /me/wiki'}) as HTMLInputElement).checked).toBe(false)
})
