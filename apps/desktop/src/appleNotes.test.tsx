// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, AppleNotesPreview, AppleNotesStatus } from './api'
import { AppleNotes } from './components/AppleNotes'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const work = {id:'f1',name:'업무',account:'iCloud',within:[]}, plans = {id:'f2',name:'Plans',account:'iCloud',within:['업무']}
const never:AppleNotesStatus = {supported:true,state:'not-asked',chosen:[],running:false}
const allowed:AppleNotesStatus = {...never,state:'allowed',at:'2026-12-30T10:00:00Z'}, reads:AppleNotesStatus = {...allowed,chosen:[plans]}
const note = {source:'x.md',kind:'note' as const,title:'Trip',action:'create' as const,target:'Trip',tags:[],within:[],links:0,files:0,missing:[],unclear:[],differences:[]}
const shown = {preview:{receipt:'r',format:'markdown',destination:'records',conflicts:'skip',counts:{create:1,copy:0,update:0,duplicate:0,conflict:0},notes:[note],leftOut:[],others:0,readOnly:false, views: []},
  notes:[{source:'x.md',id:'n1',title:'Trip',folder:'Plans',text:'Pack a bag',attachments:['ticket.pdf','']}],left:[{id:'n2',reason:'locked'}]} satisfies AppleNotesPreview
const api = {appleHomeLooks:vi.fn(async()=>({looks:[] as string[]})),changeAppleHomeLook:vi.fn(),appleNotes:vi.fn(),appleNotesFolders:vi.fn(),chooseAppleNotesFolders:vi.fn(),searchAppleNotes:vi.fn(),previewAppleNotes:vi.fn(),copyAppleNotes:vi.fn(),stopAppleNotes:vi.fn(),disconnectAppleNotes:vi.fn(),remove:vi.fn()}
const asks = () => [api.appleNotesFolders,api.searchAppleNotes,api.previewAppleNotes,api.copyAppleNotes].reduce((sum,one)=>sum+one.mock.calls.length,0)
const refresh = vi.fn()
const show = async(status:AppleNotesStatus) => { api.appleNotes.mockResolvedValue({status}); await act(async()=>{ render(<WorkspaceApi value={api as unknown as Api}><AppleNotes refresh={refresh}/></WorkspaceApi>) }) }
const click = (name:string|RegExp,role='button') => act(async()=>{ fireEvent.click(screen.getByRole(role,{name})) })

beforeEach(()=>{ act(()=>initializeI18n().setPreference('en')); refresh.mockResolvedValue(undefined) })
afterEach(()=>{ cleanup();vi.resetAllMocks() })

it('asks Apple Notes nothing until Connect, and reads only folders that the user has chosen',async()=>{
  await show(never)
  expect(asks()).toBe(0)
  screen.getByText('Not asked yet');screen.getByText(/macOS then asks you whether Solum may control Notes/)
  expect([screen.queryByRole('textbox'),screen.queryByRole('button',{name:'Disconnect'})]).toEqual([null,null])
  api.appleNotesFolders.mockResolvedValue({folders:[work,plans],status:allowed})
  await click('Connect')
  // Nothing is chosen for the user.
  expect(screen.getAllByRole('checkbox').map(box=>(box as HTMLInputElement).checked)).toEqual([false,false])
  expect((screen.getByRole('button',{name:'Save'}) as HTMLButtonElement).disabled).toBe(true)
  await click('iCloud › 업무 › Plans','checkbox')
  api.chooseAppleNotesFolders.mockResolvedValue({status:reads})
  await click('Save')
  expect(api.chooseAppleNotesFolders).toHaveBeenCalledWith(['f2'])
  screen.getByText('iCloud › 업무 › Plans');screen.getByRole('textbox',{name:'Words in the title or the text'})
  expect(api.searchAppleNotes).not.toHaveBeenCalled()
})

it('finds, shows first what a copy would do, copies, and takes the copies back',async()=>{
  await show(reads)
  api.searchAppleNotes.mockResolvedValue({hits:{notes:[{id:'n1',title:'Trip',folder:'Plans'},{id:'n2',title:'Bank',folder:'Plans'}],all:2,locked:3,missing:1,more:false,unread:7}})
  fireEvent.change(screen.getByRole('textbox'),{target:{value:' trip '}})
  await click('Search')
  expect(api.searchAppleNotes).toHaveBeenCalledWith('trip',expect.any(AbortSignal))
  screen.getByText('Left out, because they have a password: 3');screen.getByText(/was not looked through: 7/);screen.getByText('Chosen folders that are not there any more: 1')
  await click(/^Trip/,'checkbox');await click(/^Bank/,'checkbox')
  api.previewAppleNotes.mockResolvedValue(shown)
  await click('Show what would happen')
  expect(api.previewAppleNotes).toHaveBeenCalledWith(['n1','n2'],'skip',expect.any(AbortSignal))
  const seen = within(screen.getByRole('region',{name:'What would happen'}))
  seen.getByText('New');seen.getByText('Attachments are not copied: ticket.pdf, without a name');seen.getByText('Pack a bag');seen.getByText('Bank: It has a password.')
  api.copyAppleNotes.mockRejectedValueOnce(Object.assign(new Error('Changed.'),{status:409}))
  await click('Copy into Solum: 1')
  // It shows how it is now, and the user decides again.
  expect([screen.getByRole('alert').textContent,api.previewAppleNotes.mock.calls.length,refresh.mock.calls.length]).toEqual(['Changed.',2,0])
  api.copyAppleNotes.mockResolvedValue({result:{created:1,updated:0,made:['r1']}})
  await click('Copy into Solum: 1')
  expect(api.copyAppleNotes).toHaveBeenLastCalledWith(['n1','n2'],'skip','r',expect.any(AbortSignal))
  expect(screen.getByRole('status').textContent).toContain('Copied into One DB: 1.')
  await click('Move the copies to the trash')
  expect([api.remove.mock.calls,refresh.mock.calls.length]).toEqual([[['r1']],2])
  screen.getByText('The copies are in the trash.')
})

it('says how it is when macOS refuses, when there is no Mac, and lets the user stop and disconnect while it waits',async()=>{
  await show({...never,supported:false})
  screen.getByText('Only on a Mac');expect(screen.queryAllByRole('button')).toEqual([])
  cleanup()
  await show({...reads,state:'refused'})
  screen.getByText('Not allowed');expect(screen.getByRole('status').textContent).toContain('System Settings')
  api.searchAppleNotes.mockRejectedValue(new Error('No answer.'));api.appleNotes.mockResolvedValue({status:{...reads,state:'no-answer'}})
  await click('Search')
  screen.getByText('Did not answer');expect(screen.getByRole('alert').textContent).toBe('No answer.')
  let signal:AbortSignal|undefined
  api.appleNotesFolders.mockImplementation((given:AbortSignal)=>{ signal=given;return new Promise(()=>{}) })
  await click('Choose folders')
  expect(screen.getByRole('status').textContent).toContain('answer there')
  api.stopAppleNotes.mockResolvedValue({status:reads});await click('Stop')
  expect(api.stopAppleNotes).toHaveBeenCalledOnce()
  api.disconnectAppleNotes.mockResolvedValue({status:never});await click('Disconnect')
  expect(screen.queryByText('iCloud › 업무 › Plans')).toBeNull()
  cleanup()
  expect(signal!.aborted).toBe(true)
})

it('has what macOS needs to ask the user, and nothing more',()=>{
  const read = (name:string) => readFileSync(join(import.meta.dirname,'../src-tauri',name),'utf8')
  expect(read('Info.plist')).toMatch(/<key>NSAppleEventsUsageDescription<\/key><string>[^<]{20,}<\/string>/)
  // Its files are only the texts of Info.plist in the other languages. scripts/mac-languages.test.mjs has the exact list.
  const {files,...rest}=JSON.parse(read('tauri.conf.json')).bundle.macOS
  expect(rest).toEqual({entitlements:'./Entitlements.plist'})
  expect(Object.keys(files).filter(name=>!/^Resources\/[\w-]+\.lproj\/InfoPlist\.strings$/.test(name))).toEqual([])
  expect([...read('Entitlements.plist').matchAll(/<key>([^<]*)<\/key>/g)].map(([,key])=>key)).toEqual(['com.apple.security.automation.apple-events','com.apple.security.device.audio-input','com.apple.security.personal-information.location',
    'com.apple.security.personal-information.addressbook','com.apple.security.personal-information.calendars','com.apple.security.personal-information.photos-library'])
  // codesign can refuse a file of entitlements that has a comment.
  expect(read('Entitlements.plist')).not.toContain('<!--')
})
