// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type Conversation } from './api'
import { Dashboard } from './components/Dashboard'
import { HomeView } from './components/HomeView'
import { initializeI18n } from './i18n'

beforeEach(()=>{ localStorage.clear(); act(()=>initializeI18n().setPreference('ko')) })
afterEach(()=>{ cleanup(); vi.restoreAllMocks(); act(()=>initializeI18n().setPreference('en')) })

const list = (id:string,title:string) => ({id,title,kind:'record_list' as const,records:[],query:{}})
const board = (ids:string[]) => ({dashboard:{id:'d',title:'Workspace overview'},widgets:ids.map(id=>list(id,'Projects'))}) as unknown as Parameters<typeof Dashboard>[0]['board']

it('translates the titles of a dashboard that Solum drew, and no others',()=>{
  const {rerender} = render(<Dashboard board={board(['tasks','overdue','completion','progress','projects','events'])} records={[]}/>)
  expect(screen.getAllByRole('heading',{name:'프로젝트'})).toHaveLength(6)
  rerender(<Dashboard board={board(['projects'])} records={[]}/>)
  expect(screen.getByRole('heading',{name:'Projects'})).toBeTruthy()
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
