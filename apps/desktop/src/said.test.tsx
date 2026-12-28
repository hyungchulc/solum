// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type EvaluatedDashboard, type Conversation } from './api'
import { DashboardPicker } from './components/Dashboard'
import { errorMessage } from './components/ui'
import { HomeView } from './components/HomeView'
import { initializeI18n } from './i18n'

beforeEach(()=>{ localStorage.clear(); act(()=>initializeI18n().setPreference('ko')) })
afterEach(()=>{ cleanup(); vi.restoreAllMocks(); act(()=>initializeI18n().setPreference('en')) })

const list = (id:string,title:string) => ({id,title,kind:'record_list' as const,records:[],query:{}})
const ids = ['tasks','overdue','completion','progress','projects','events']
const board = (drawnBySolum?:true) => ({dashboard:{id:'d',title:'Workspace overview',drawnBySolum},widgets:ids.map(id=>list(id,'Projects')),evaluatedAt:''}) as unknown as EvaluatedDashboard

it('translates the titles of a dashboard that Solum drew, and no others',()=>{
  const {rerender} = render(<DashboardPicker boards={[board(true)]} records={[]}/>)
  expect(screen.getAllByRole('heading',{name:'프로젝트'})).toHaveLength(6); expect(screen.getByRole('option',{name:'작업 공간 한눈에 보기'})).toBeTruthy()
  // The same parts and names from an agent, or from a version that did not say who drew it.
  rerender(<DashboardPicker boards={[board()]} records={[]}/>)
  expect(screen.getAllByRole('heading',{name:'Projects'})).toHaveLength(6); expect(screen.getByRole('option',{name:'Workspace overview'})).toBeTruthy()
})

it('translates what Solum Local says, but neither the notes it quotes nor another model',async()=>{
  const conversation = {id:'a',title:'a',onDevice:false} as Conversation
  const send = vi.spyOn(api,'chat')
  const answer = async(modelUsed:string)=>{
    send.mockResolvedValueOnce({reply:'From your workspace\n\n- It is not available.',modelUsed,contextSnippets:[],conversation,routing:{task:'chat',reason:'First available in your list for chat.',skipped:[]}})
    fireEvent.change(screen.getByRole('textbox',{name:'Solum에게 메시지 보내기'}),{target:{value:'?'}})
    await act(async()=>{ fireEvent.click(screen.getByRole('button',{name:'메시지 보내기'})) })
  }
  render(<HomeView data={{models:[],conversations:[],evaluatedDashboards:[],records:[]} as unknown as Bootstrap} refresh={async()=>{}} visible picked="" defaultModel="solum-local" selectModel={()=>{}}/>)
  await answer('solum-local')
  expect(screen.getByText('작업 공간에서 찾은 내용')).toBeTruthy(); expect(screen.getByText('It is not available.')).toBeTruthy()
  expect(screen.getByText(/목록에서 대화에 쓸 수 있는 첫 모델입니다\./)).toBeTruthy()
  await answer('claude')
  expect(screen.getByText('From your workspace')).toBeTruthy()
})

it('keeps what solumd sent in an error, and shows it in the language of the moment',async()=>{
  const text = {key:'A view needs a name of at most {count} characters.',params:{count:80}}
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:'A view needs a name of at most 80 characters.',text}),{status:400})))
  const error = await api.notices().then(()=>undefined,(e:Error)=>e)
  vi.unstubAllGlobals()
  expect(error!.message).toBe('A view needs a name of at most 80 characters.')
  expect(errorMessage(error)).toBe('보기 이름은 1자 이상 80자 이하여야 합니다.')
  act(()=>initializeI18n().setPreference('en')); expect(errorMessage(error)).toBe(error!.message)
  act(()=>initializeI18n().setPreference('ko')); expect(errorMessage(new Error('The title must not be empty.'))).toBe('The title must not be empty.')
})
