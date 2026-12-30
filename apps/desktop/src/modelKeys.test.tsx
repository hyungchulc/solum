// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { API_BILLING_TERMS, API_VENDOR_IDS, type ApiKeyInfo } from '../../../packages/core/src/models/apiVendors'
import type { Api } from './api'
import { ModelKeys } from './components/ModelKeys'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const KEY = 'sk-proj-Openai0Test1Key2Value3'
const none:ApiKeyInfo[] = API_VENDOR_IDS.map(vendor=>({vendor,slot:vendor,hasKey:false,ready:false,models:[],chosen:[]}))
const openai = (change:Partial<ApiKeyInfo>) => none.map(info=>info.vendor==='openai-api'?{...info,hasKey:true,ready:true,savedAt:'2026-12-30T10:00:00Z',...change}:info)
const checked = {checkedAt:'2026-12-30T10:01:00Z',models:[{id:'gpt-6.3-astra'},{id:'gpt-4o'}]}
const api = {modelKeys:vi.fn(),addModelKey:vi.fn(),saveModelKey:vi.fn(),checkModelKey:vi.fn(),removeModelKey:vi.fn(),chooseKeyModels:vi.fn()}, changed = vi.fn()
const show = () => render(<WorkspaceApi value={api as unknown as Api}><ModelKeys changed={changed}/></WorkspaceApi>)
const click = (name:string) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const saved = (name='Save the key') => screen.getByRole<HTMLButtonElement>('button',{name})

beforeEach(()=>{ act(()=>initializeI18n().setPreference('en'));api.modelKeys.mockResolvedValue(none) })
afterEach(()=>{ cleanup();vi.clearAllMocks() })

it('takes a key only with a yes to the bill, asks nobody by itself, and does not keep what was typed',async()=>{
  const {container} = show()
  await screen.findByRole('article',{name:'OpenAI API'})
  await click('Add a key for OpenAI API')
  const input = screen.getByLabelText('Your key for OpenAI API',{selector:'input'})
  expect(input.getAttribute('type')).toBe('password')
  fireEvent.change(input,{target:{value:KEY}})
  expect(saved().disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox',{name:/OpenAI API bills me for each use of this key at its own prices, apart from any subscription/}))
  api.saveModelKey.mockRejectedValueOnce(new Error('Not now.'))
  await click('Save the key')
  expect(screen.getByRole('alert').textContent).toBe('Not now.')
  api.saveModelKey.mockResolvedValueOnce(openai({}))
  await click('Save the key')
  expect(api.saveModelKey).toHaveBeenLastCalledWith('openai-api',KEY,API_BILLING_TERMS)
  expect(api.checkModelKey).not.toHaveBeenCalled()
  screen.getByText('Key not checked yet')
  expect(container.innerHTML).not.toContain(KEY)
  await click('Replace the key for OpenAI API')
  expect(screen.getByLabelText<HTMLInputElement>('Your key for OpenAI API',{selector:'input'}).value).toBe('')
  // Another key needs its own yes.
  expect(screen.getByRole<HTMLInputElement>('checkbox',{name:/bills me/}).checked).toBe(false)
})

it('reads the models on a press, and has only those in Solum that were chosen',async()=>{
  api.modelKeys.mockResolvedValue(openai({}))
  show()
  await screen.findByText('Key not checked yet')
  api.checkModelKey.mockResolvedValue(openai(checked))
  await click('Check the key for OpenAI API')
  const card = within(screen.getByRole('article',{name:'OpenAI API'}))
  expect(card.getAllByRole<HTMLInputElement>('checkbox').map(box=>box.checked)).toEqual([false,false])
  api.chooseKeyModels.mockResolvedValue(openai({...checked,chosen:['gpt-4o']}))
  await act(async()=>{ fireEvent.click(card.getByRole('checkbox',{name:'gpt-4o'})) })
  expect(api.chooseKeyModels).toHaveBeenCalledWith('openai-api',['gpt-4o'])
  expect(card.getByRole<HTMLInputElement>('checkbox',{name:'gpt-4o'}).checked).toBe(true)
  // The rest of the app learns of it.
  expect(changed).toHaveBeenCalledTimes(2)
})

it('keeps a chosen model that is not offered any more in sight, and removes a key only after a second press',async()=>{
  api.modelKeys.mockResolvedValue(openai({...checked,chosen:['gpt-old']}))
  show()
  expect((await screen.findByRole<HTMLInputElement>('checkbox',{name:'gpt-old: not offered any more'})).checked).toBe(true)
  await click('Remove the key for OpenAI API')
  expect(api.removeModelKey).not.toHaveBeenCalled()
  api.removeModelKey.mockResolvedValue(none)
  await click('Remove the key')
  expect(api.removeModelKey).toHaveBeenCalledWith('openai-api')
  expect(screen.getAllByText('No key')).toHaveLength(4)
})

it('says where Google may use what is sent, and asks again when the words about the bill have changed',async()=>{
  api.modelKeys.mockResolvedValue(openai({ready:false,...checked,chosen:['gpt-4o']}))
  show()
  await screen.findByText('Your yes is needed again')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByRole('button',{name:'Check the key for OpenAI API'})).toBeNull()
  await click('Add a key for Gemini API')
  screen.getByText(/Google may use what you send to improve its products/)
})

it('adds another key of the same company under a name, and each has its own models',async()=>{
  api.modelKeys.mockResolvedValue(openai({...checked,chosen:['gpt-4o']}))
  show()
  await screen.findByRole('article',{name:'OpenAI API'})
  await click('Add another key for OpenAI API')
  fireEvent.change(screen.getByLabelText('Your key for OpenAI API',{selector:'input'}),{target:{value:KEY}})
  fireEvent.click(screen.getByRole('checkbox',{name:/bills me/}))
  expect(saved().disabled).toBe(true)
  fireEvent.change(screen.getByRole('textbox',{name:'Name of the key'}),{target:{value:' Work '}})
  const [first,...others] = openai({...checked,chosen:['gpt-4o']}), slot = 'openai-api@1a2b3c4d'
  api.addModelKey.mockResolvedValue([first!,{...first!,slot,name:'Work',chosen:[]},...others])
  await click('Save the key')
  expect(api.addModelKey).toHaveBeenCalledWith('openai-api','Work',KEY,API_BILLING_TERMS)
  const work = within(screen.getByRole('article',{name:'OpenAI API (Work)'}))
  expect(work.queryByRole('button',{name:/Add another/})).toBeNull()
  api.chooseKeyModels.mockResolvedValue(await api.addModelKey())
  await act(async()=>{ fireEvent.click(work.getByRole('checkbox',{name:'gpt-4o'})) })
  expect(api.chooseKeyModels).toHaveBeenCalledWith(slot,['gpt-4o'])
})
