// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Backups, type BackupSummary, type SchedulerJob } from './api'
import { BackupPanel } from './components/BackupPanel'
import { initializeI18n } from './i18n'

const at='2026-12-28T10:00:00Z'
const backup=(name:string,more:Partial<BackupSummary>={}):BackupSummary=>({name,createdAt:at,format:1,workspaceId:'w',scheduled:false,bytes:2_000_000,digest:'d-'+name,outside:[],leftOut:[],
  counts:{records:12,trash:0,chats:1,attachments:3,memoryFiles:40},...more})
const job:SchedulerJob={id:'backup',name:'Workspace Backup',type:'backup',schedule:'30 3 * * *',owner:'solum_daemon',enabled:false,description:''}
const list=(more:Partial<Backups>={}):Backups=>({workspace:'/w',folder:'/b',restore:null,backups:[backup('one',{outside:[{system:'llm-wiki',dir:'/wiki'}]}),{name:'two',problem:'This backup is damaged.'}],...more})
const changed=vi.fn(async()=>{})
const button=(name:string)=>screen.getByRole('button',{name})
beforeEach(()=>{changed.mockClear();localStorage.clear();act(()=>initializeI18n().setPreference('en'))})
afterEach(()=>{cleanup();vi.restoreAllMocks()})

it('asks for a folder first, then makes and checks backups',async()=>{
  const get=vi.spyOn(api,'backups').mockResolvedValue(list({folder:'',backups:[]}))
  const {rerender}=render(<BackupPanel folder="" jobs={[job]} changed={changed}/>)
  await waitFor(()=>expect(get).toHaveBeenCalledOnce())
  expect(screen.getByText(/Choose a folder for backups above/)).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Back up now'})).toBeNull()
  get.mockResolvedValue(list())
  rerender(<BackupPanel folder="/b" jobs={[job]} changed={changed}/>)
  expect((await screen.findByRole('list',{name:'Backups'})).textContent).toMatch(/Records: 12\. Memory files: 40.*two.*This backup is damaged/)
  expect(screen.queryByRole('button',{name:'Restore two'})).toBeNull()
  vi.spyOn(api,'createBackup').mockResolvedValue({backup:backup('three',{leftOut:['uploads/x']})})
  fireEvent.click(button('Back up now'))
  expect((await screen.findByText(/Saved three\./)).textContent).toBe('Saved three. It is not complete. See below what was missing.')
  vi.spyOn(api,'verifyBackup').mockRejectedValue(new Error('This backup is damaged: a.md is missing.'))
  await waitFor(()=>expect((button('Check one') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button('Check one'))
  expect((await screen.findByRole('alert')).textContent).toContain('a.md is missing')
  expect(screen.queryByText(/Saved three/)).toBeNull()
  const toggle=vi.spyOn(api,'toggleJob').mockResolvedValue({job})
  await waitFor(()=>expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('switch',{name:'Back up on a schedule'}))
  await waitFor(()=>expect(changed).toHaveBeenCalledOnce())
  expect(toggle).toHaveBeenCalledExactlyOnceWith('backup',true)
})

it('does not call a backup complete that has gaps, in the list, after a check and before a restore',async()=>{
  vi.spyOn(api,'backups').mockResolvedValue(list({backups:[backup('one',{leftOut:['uploads/a.png','memory-forest/link']})]}))
  vi.spyOn(api,'verifyBackup').mockResolvedValue({backup:backup('one')})
  render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  expect((await screen.findByRole('list',{name:'Backups'})).textContent).toMatch(/Not complete\..*: 2uploads\/a\.pngmemory-forest\/link/)
  fireEvent.click(button('Check one'))
  expect((await screen.findByRole('status')).textContent).toBe('one is unchanged since it was made, but not complete.')
  await waitFor(()=>expect((button('Restore one') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button('Restore one'))
  expect(within(screen.getByRole('group',{name:'Restore this backup?'})).getByText(/Not complete\./)).toBeTruthy()
})

it('restores only after it has said what that does, and can take it back',async()=>{
  const get=vi.spyOn(api,'backups').mockResolvedValue(list())
  const restore=vi.spyOn(api,'restoreBackup').mockResolvedValue({restore:{backup:backup('one'),id:'r1',aside:'before-restore-1',done:false}})
  const cancel=vi.spyOn(api,'cancelRestore').mockResolvedValue({restore:null})
  render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Restore one'}))
  const question=within(screen.getByRole('group',{name:'Restore this backup?'}))
  expect(question.getByText(/Everything in this workspace is replaced/)).toBeTruthy()
  expect(question.getByText(/does not have what is in them: \/wiki/)).toBeTruthy()
  expect(restore).not.toHaveBeenCalled()
  get.mockResolvedValue(list({restore:{backup:backup('one'),id:'r1',aside:'before-restore-1',done:false,problem:'Another program is using it.'}}))
  fireEvent.click(question.getByRole('button',{name:'Restore at the next start'}))
  expect((await screen.findByRole('alert')).textContent).toMatch(/nothing was changed\. Another program/)
  expect(restore).toHaveBeenCalledOnce()
  // What was on the screen with the question, and not what is there by now.
  expect(restore.mock.calls[0]).toMatchObject([{workspace:'/w',folder:'/b'},{name:'one',digest:'d-one'}])
  get.mockResolvedValue(list({restore:{backup:backup('one'),id:'r1',aside:'before-restore-1',done:true,pluginsLeftOut:['notes'],foldersLeftOut:['/elsewhere'],jobsOff:['backup'],stepsOff:['Remove old captures','My words']}}))
  await waitFor(()=>expect((button('Cancel the restore') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button('Cancel the restore'))
  expect(await screen.findByText(/in the folder before-restore-1/)).toBeTruthy()
  expect(cancel).toHaveBeenCalledExactlyOnceWith('r1')
  expect(screen.getByText(/did not have them: notes/)).toBeTruthy()
  expect(screen.getByText(/did not have them connected: \/elsewhere/)).toBeTruthy()
  expect(screen.getByText(/as they were before the restore: backup/)).toBeTruthy()
  expect(screen.getByText(/did not have the same ones on, or they could do more now than its settings allowed: Remove old captures, My words\./)).toBeTruthy()
})

it('says what is wrong with a backup in the language of the app',async()=>{
  act(()=>initializeI18n().setPreference('ko'))
  const problem='This backup is damaged: a.md is missing.', text={key:'This backup is damaged: {path} is missing.',params:{path:'a.md'}} as const
  vi.spyOn(api,'backups').mockResolvedValue(list({backups:[{name:'two',problem,text}],restore:{backup:backup('one'),id:'r1',aside:'x',done:false,problem,problemText:text}}))
  render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  expect((await screen.findByRole('list',{name:'백업'})).textContent).toContain('a.md 파일이 없습니다.')
  expect(screen.getByRole('alert').textContent).toContain('a.md 파일이 없습니다.')
})
