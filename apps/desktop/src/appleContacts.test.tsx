// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, AppleContactsHits, AppleContactsStatus } from './api'
import { AppleContacts } from './components/AppleContacts'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const never:AppleContactsStatus = {supported:true,state:'not-asked',on:false,running:false}
const on:AppleContactsStatus = {supported:true,state:'allowed',at:'2026-12-30T10:00:00Z',on:true,running:false}
const two:AppleContactsHits = {all:9,more:true,people:[
  {id:'a',name:'김 민수',organization:'Acme',emails:[{label:'Work',value:'minsu@acme.example'}],phones:[{label:'낚시',value:'010-1'}],left:2,modifiedAt:'2026-12-20T09:00:00Z'},
  {id:'b',name:'김 민수',organization:'',emails:[],phones:[],left:0},
]}
const api = {appleHomeLooks:vi.fn(async()=>({looks:[] as string[]})),changeAppleHomeLook:vi.fn(),appleContacts:vi.fn(),connectAppleContacts:vi.fn(),searchAppleContacts:vi.fn(),stopAppleContacts:vi.fn(),disconnectAppleContacts:vi.fn()}
const show = async(status:AppleContactsStatus) => { api.appleContacts.mockResolvedValue({status}); await act(async()=>{ render(<WorkspaceApi value={api as unknown as Api}><AppleContacts/></WorkspaceApi>) }) }
const click = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const type = (value:string) => fireEvent.change(screen.getByRole('textbox'),{target:{value}})
const search = () => screen.getByRole('button',{name:'Search'}) as HTMLButtonElement
const writeText = vi.fn()

beforeEach(()=>{ act(()=>initializeI18n().setPreference('en')); writeText.mockResolvedValue(undefined); Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}}) })
afterEach(()=>{ cleanup();vi.resetAllMocks() })

it('asks Apple Contacts nothing until Connect, and only for two characters or more',async()=>{
  await show(never)
  screen.getByText('Not asked yet');screen.getByText(/only how many people are in it/)
  expect([screen.queryByRole('textbox'),screen.queryByRole('button',{name:'Disconnect'}),api.connectAppleContacts.mock.calls.length]).toEqual([null,null,0])
  api.connectAppleContacts.mockResolvedValue({all:9,status:on})
  await click('Connect')
  expect([search().disabled,screen.queryByRole('button',{name:'Connect'})]).toEqual([true,null])
  type(' 김 ');expect(search().disabled).toBe(true)
  await act(async()=>{ fireEvent.submit(screen.getByRole('textbox')) })
  expect(api.searchAppleContacts).not.toHaveBeenCalled()
  type(' 김민 ');expect(search().disabled).toBe(false)
})

it('shows two people of one name apart, with source and time, and copies one value',async()=>{
  await show(on)
  api.searchAppleContacts.mockResolvedValue({hits:two})
  type(' 민수 ');await click('Search')
  expect(api.searchAppleContacts).toHaveBeenCalledWith('민수',expect.any(AbortSignal))
  const [first,second] = [...screen.getByRole('list',{name:'People who were found'}).children].map(one=>within(one as HTMLElement))
  first!.getByText('김 민수');first!.getByText(/Acme/);first!.getByText('work');first!.getByText('낚시');first!.getByText('Source: Apple Contacts · Last changed there: Dec 20, 2026');first!.getByText('Not shown, because there are too many: 2')
  second!.getByText('김 민수');second!.getByText('No email address and no phone number.');second!.getByText('Source: Apple Contacts')
  screen.getByText(/^There are more\./)
  await click('Copy minsu@acme.example')
  expect(writeText.mock.calls).toEqual([['minsu@acme.example']])
  api.searchAppleContacts.mockResolvedValue({hits:{people:[],all:9,more:false}})
  await click('Search')
  screen.getByText('Nobody was found.');expect(screen.queryByText('minsu@acme.example')).toBeNull()
})

it('says how it is when macOS refuses, when nobody is there and without a Mac, and stops and forgets while it waits',async()=>{
  await show({...never,supported:false})
  screen.getByText('Only on a Mac');expect(screen.queryAllByRole('button')).toEqual([])
  cleanup()
  await show({...never,state:'refused',at:on.at})
  screen.getByText('Not allowed');expect(screen.getByRole('status').textContent).toContain('System Settings')
  api.connectAppleContacts.mockResolvedValue({all:0,status:on})
  await click('Try again')
  screen.getByText(/gave Solum nobody at all/)
  api.searchAppleContacts.mockRejectedValueOnce(new Error('No answer.'));api.appleContacts.mockResolvedValue({status:{...on,state:'no-answer'}})
  type('민수');await click('Search')
  screen.getByText('Did not answer');expect(screen.getByRole('alert').textContent).toBe('No answer.')
  let signal:AbortSignal|undefined
  api.searchAppleContacts.mockImplementation((_:string,given:AbortSignal)=>{ signal=given;return new Promise(()=>{}) })
  await click('Search')
  screen.getByText('Reading')
  api.stopAppleContacts.mockResolvedValue({status:on});await click('Stop')
  expect(api.stopAppleContacts).toHaveBeenCalledOnce()
  api.disconnectAppleContacts.mockResolvedValue({status:never});await click('Disconnect')
  expect(screen.queryByRole('textbox')).toBeNull()
  cleanup()
  expect(signal!.aborted).toBe(true)
})

it('has both texts that macOS may show, and they speak of what Solum does with contacts',()=>{
  const plist = readFileSync(join(import.meta.dirname,'../src-tauri/Info.plist'),'utf8'), text = (key:string) => new RegExp(`<key>${key}</key><string>([^<]+)</string>`).exec(plist)![1]!
  expect(text('NSAppleEventsUsageDescription')).toMatch(/Apple Notes.*Apple Contacts.*changes nothing/)
  expect(text('NSContactsUsageDescription')).toMatch(/looks up people in your contacts only when you ask.*changes nothing/)
})
