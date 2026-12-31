// @vitest-environment jsdom
import { useLayoutEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, apiOf, showWorkspace, type Backups, type BackupSummary, type SchedulerJob } from './api'
import { BackupPanel, NARROWED_LABELS } from './components/BackupPanel'
import { BackupEncryption } from './components/BackupEncryption'
import { initializeI18n, translate } from './i18n'
import type { NewBackup } from '../../../packages/core/src/backup/backup'
import { NARROWED_SETTINGS } from '../../../packages/core/src/backup/restoredSettings'

const at='2026-12-28T10:00:00Z'
const backup=(name:string,more:Partial<NewBackup>={}):NewBackup=>({name,createdAt:at,format:1,workspaceId:'w',scheduled:false,bytes:2_000_000,digest:'d-'+name,outside:[],leftOut:[],
  counts:{records:12,trash:0,chats:1,attachments:3,memoryFiles:40},...more})
/** What anyone can read of it. */
const locked=(name:string,more:Partial<BackupSummary>={}):BackupSummary=>({name,createdAt:at,format:2,workspaceId:'w',scheduled:false,bytes:2_000_000,digest:'d-'+name,encrypted:true,complete:true,...more})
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

it('says in the language of the app why the scheduled backup has failed, and leaves the words of anyone else',async()=>{
  vi.spyOn(api,'backups').mockResolvedValue(list()); act(()=>initializeI18n().setPreference('ko'))
  const failed=(lastSummary:string,more:Partial<SchedulerJob>={}):SchedulerJob=>({...job,lastRunAt:at,lastStatus:'error',lastSummary,...more}), english='Choose a folder for backups first.'
  const {rerender}=render(<BackupPanel folder="/b" jobs={[failed(english,{lastProblems:[{key:english}]})]} changed={changed}/>)
  expect((await screen.findByRole('alert')).textContent).toBe('최근 실행에 실패했습니다. '+translate('ko',english))
  expect(translate('ko',english)).not.toBe(english)
  // Without a key, nobody knows who has said it.
  rerender(<BackupPanel folder="/b" jobs={[failed(english)]} changed={changed}/>)
  expect(screen.getByRole('alert').textContent).toContain(english)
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
  expect(question.getByText(/stays off, even if the backup had it on/)).toBeTruthy()
  expect(restore).not.toHaveBeenCalled()
  get.mockResolvedValue(list({restore:{backup:backup('one'),id:'r1',aside:'before-restore-1',done:false,problem:'Another program is using it.'}}))
  fireEvent.click(question.getByRole('button',{name:'Restore at the next start'}))
  expect((await screen.findByRole('alert')).textContent).toMatch(/nothing was changed\. Another program/)
  expect(restore).toHaveBeenCalledOnce()
  // What was on the screen with the question, and not what is there by now.
  expect(restore.mock.calls[0]).toMatchObject([{workspace:'/w',folder:'/b'},{name:'one',digest:'d-one'}])
  get.mockResolvedValue(list({restore:{backup:backup('one'),id:'r1',aside:'before-restore-1',done:true,settingsKept:['connections.mcpServerEnabled','models.somethingNewer'],serversOff:['Files'],chatsKept:['a','b'],casesHere:['c'],pluginsLeftOut:['notes'],foldersLeftOut:['/elsewhere'],jobsOff:['backup'],jobTimesKept:['nightly'],stepsOff:['Remove old captures','My words']}}))
  await waitFor(()=>expect((button('Cancel the restore') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button('Cancel the restore'))
  expect(await screen.findByText(/in the folder before-restore-1/)).toBeTruthy()
  expect(cancel).toHaveBeenCalledExactlyOnceWith('r1')
  expect(screen.getByText('Connections: MCP server enabled')).toBeTruthy()
  expect(screen.getByText('models.somethingNewer')).toBeTruthy()
  expect(screen.getByText(/These MCP servers are off: Files/)).toBeTruthy()
  expect(screen.getByText(/stay on this computer as before: 2/)).toBeTruthy()
  expect(screen.getByText(/did not have the same ones with the same model: 1\./)).toBeTruthy()
  expect(screen.getByText(/did not have them: notes/)).toBeTruthy()
  expect(screen.getByText(/did not have them connected: \/elsewhere/)).toBeTruthy()
  expect(screen.getByText(/as they were before the restore: backup/)).toBeTruthy()
  expect(screen.getByText(/at the times that you have set here, not at those of the backup: nightly\./)).toBeTruthy()
  expect(screen.getByText(/did not have the same ones on, or they could do more now than its settings allowed: Remove old captures, My words\./)).toBeTruthy()
})

it('has words for every setting that a restore can keep narrower',()=>{
  expect(Object.keys(NARROWED_LABELS).sort()).toEqual([...NARROWED_SETTINGS].sort())
  // The older library and its switches are in Advanced, so nobody is sent to Connections for them.
  expect([NARROWED_LABELS['connections.repriseCaptureEnabled']![0],NARROWED_LABELS['connections.captureIntervalSec']![0]]).toEqual(['Advanced','Advanced'])
})

it('says what is wrong with a backup in the language of the app',async()=>{
  act(()=>initializeI18n().setPreference('ko'))
  const problem='This backup is damaged: a.md is missing.', text={key:'This backup is damaged: {path} is missing.',params:{path:'a.md'}} as const
  vi.spyOn(api,'backups').mockResolvedValue(list({backups:[{name:'two',problem,text}],restore:{backup:backup('one'),id:'r1',aside:'x',done:false,problem,problemText:text}}))
  render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  expect((await screen.findByRole('list',{name:'백업'})).textContent).toContain('a.md 파일이 없습니다.')
  expect(screen.getByRole('alert').textContent).toContain('a.md 파일이 없습니다.')
})

const type=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}})
const typed=()=>[...document.querySelectorAll('input[type=password]')].map(input=>(input as HTMLInputElement).value)
const click=(name:string)=>act(async()=>{fireEvent.click(button(name))})
const words='correct horse battery'

it('keeps the first click before passive effects and clears passphrases when backup identity changes',()=>{
  const run=vi.fn(async()=>{})
  const initial=list()
  function Mounted({found}:{found:Backups}) {
    // The DOM is already interactive; the parent's layout effect runs before passive effects.
    useLayoutEffect(()=>{button('Encrypt new backups…').click()},[])
    return <BackupEncryption found={found} busy="" act={run}/>
  }
  const {rerender}=render(<Mounted found={initial}/>)
  expect(screen.getByRole('group',{name:'Passphrase for new backups'})).toBeTruthy()
  type('Passphrase',words);type('The same passphrase again',words)
  // Refetching the same identity must not erase what was typed.
  rerender(<Mounted found={list()}/>)
  expect(typed()).toEqual([words,words])
  rerender(<Mounted found={list({workspace:'/other'})}/>)
  expect(typed()).toEqual([])
  fireEvent.click(button('Encrypt new backups…'));type('Passphrase',words)
  rerender(<Mounted found={list({workspace:'/other',folder:'/other-backups'})}/>)
  expect(typed()).toEqual([])
  fireEvent.click(button('Encrypt new backups…'));type('Passphrase',words)
  rerender(<Mounted found={list({workspace:'/other',folder:'/other-backups',encryption:'e1'})}/>)
  expect(typed()).toEqual([])
  fireEvent.click(button('Change the passphrase…'));type('Passphrase',words)
  rerender(<Mounted found={list({workspace:'/other',folder:'/other-backups',encryption:'e2'})}/>)
  expect(typed()).toEqual([])
  expect(run).not.toHaveBeenCalled()
})

it('takes a passphrase only when it was typed twice, says what that means, and forgets it',async()=>{
  const get=vi.spyOn(api,'backups').mockResolvedValue(list())
  const lock=vi.spyOn(api,'encryptBackups').mockRejectedValueOnce(new Error('The encryption of backups has changed.')).mockResolvedValue({encryption:'e1'})
  render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  expect(await screen.findByText(/New backups are not encrypted\./)).toBeTruthy()
  await click('Encrypt new backups…')
  const form=within(screen.getByRole('group',{name:'Passphrase for new backups'}))
  expect(form.getByText(/Nobody can recover this passphrase/)).toBeTruthy()
  expect(form.getByText(/one without encryption can still be read by anyone/)).toBeTruthy()
  const use=()=>(button('Use for new backups') as HTMLButtonElement).disabled
  type('Passphrase','too short');type('The same passphrase again','too short')
  expect([use(),form.getByRole('status').textContent]).toEqual([true,expect.stringContaining('at least 12')])
  type('Passphrase',words);type('The same passphrase again',words+'!')
  expect([use(),form.getByRole('status').textContent]).toEqual([true,'The two are not the same.'])
  fireEvent.submit(screen.getByRole('group',{name:'Passphrase for new backups'}))
  expect(lock).not.toHaveBeenCalled()
  // Closed and opened again, it is empty.
  await click('Cancel');await click('Encrypt new backups…')
  expect(typed()).toEqual(['',''])
  type('Passphrase',words);type('The same passphrase again',words)
  await click('Use for new backups')
  expect(lock).toHaveBeenCalledExactlyOnceWith(words,undefined)
  // Also when it did not work.
  expect(screen.getByRole('alert').textContent).toContain('has changed')
  expect(document.body.innerHTML+typed()).not.toContain(words)
  get.mockResolvedValue(list({encryption:'e1'}))
  await click('Encrypt new backups…');type('Passphrase',words);type('The same passphrase again',words)
  await click('Use for new backups')
  expect(await screen.findByText('New backups are encrypted with your passphrase.')).toBeTruthy()
  expect(typed()).toEqual([])
})

it('makes a backup only as it was shown, and turns encryption off only after it has said what that means',async()=>{
  vi.spyOn(api,'backups').mockResolvedValue(list({encryption:'e1'}))
  const make=vi.spyOn(api,'createBackup').mockResolvedValue({backup:backup('three',{encrypted:true,complete:false,leftOut:['uploads/x']})})
  const stop=vi.spyOn(api,'stopEncryptingBackups').mockResolvedValue({encryption:null})
  render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  await screen.findByText('New backups are encrypted with your passphrase.')
  await click('Back up now')
  expect(make).toHaveBeenCalledExactlyOnceWith('e1')
  // The list cannot say it later.
  expect(screen.getByText(/Saved three\./).textContent).toBe('Saved three. It is not complete. Left out: uploads/x.')
  await click('Stop encrypting…')
  expect(within(screen.getByRole('group',{name:'Stop encrypting new backups?'})).getByText(/still needs the passphrase that it was made with/)).toBeTruthy()
  expect(stop).not.toHaveBeenCalled()
  await click('Stop encrypting')
  expect(stop).toHaveBeenCalledExactlyOnceWith('e1')
})

it('says what it cannot know about an encrypted backup, and asks for its passphrase to restore it',async()=>{
  const get=vi.spyOn(api,'backups').mockResolvedValue(list({backups:[locked('one'),locked('two',{complete:false}),backup('old')]}))
  vi.spyOn(api,'verifyBackup').mockResolvedValue({backup:locked('one')})
  const restore=vi.spyOn(api,'restoreBackup').mockRejectedValueOnce(new Error('This passphrase does not open this backup. Nothing was changed.')).mockResolvedValue({restore:{backup:locked('one'),id:'r1',aside:'x',done:false}})
  render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  const all=(await screen.findByRole('list',{name:'Backups'})).textContent
  expect(all).toMatch(/Only its passphrase shows what is in it.*Not complete\. Only its passphrase shows what was missing.*Records: 12/)
  await click('Check one')
  expect(screen.getByText(/Every encrypted file of one/).textContent).toContain('Whether a passphrase opens it shows only when you restore it.')
  await click('Restore old')
  expect(screen.queryByLabelText('Passphrase of this backup')).toBeNull()
  await click('Restore one')
  expect((button('Restore at the next start') as HTMLButtonElement).disabled).toBe(true)
  // What was typed for one is not there for another.
  type('Passphrase of this backup','for another one');await click('Restore two');expect(typed()).toEqual(['']);await click('Restore one')
  type('Passphrase of this backup','a wrong one');await click('Restore at the next start')
  expect(screen.getByRole('alert').textContent).toContain('Nothing was changed.')
  expect(document.body.innerHTML+typed()).not.toContain('a wrong one')
  await click('Restore one');type('Passphrase of this backup',words)
  get.mockResolvedValue(list({restore:{backup:{...locked('one',{complete:false}),counts:backup('x').counts,leftOut:['uploads/a.png'],outside:[{system:'llm-wiki',dir:'/wiki'}]},id:'r1',aside:'x',done:false}}))
  await click('Restore at the next start')
  expect(restore.mock.calls[1]).toMatchObject([{folder:'/b'},{digest:'d-one'},words])
  // Now it can be said, and it can still be taken back.
  expect(screen.getByRole('group',{name:'Restore'}).textContent).toMatch(/Records: 12.*uploads\/a\.png.*\/wiki/)
  expect(button('Cancel the restore')).toBeTruthy()
})

it('sends a passphrase only in the body of its two requests',async()=>{
  const send=vi.fn(async(_:string,__:RequestInit)=>new Response('{}'));vi.stubGlobal('fetch',send)
  try {
    showWorkspace('key');const real=apiOf('key')
    await real.encryptBackups(words,'e1');await real.stopEncryptingBackups('e1');await real.createBackup();await real.createBackup('e1');await real.restoreBackup(list(),locked('one'),words)
  } finally {vi.unstubAllGlobals()}
  expect(send.mock.calls.map(([path,{method,body}])=>[method,path,body&&JSON.parse(body as string)])).toEqual([
    ['PUT','/api/backups/encryption',{passphrase:words,seen:'e1'}],['DELETE','/api/backups/encryption/e1',undefined],
    ['POST','/api/backups',{encryption:''}],['POST','/api/backups',{encryption:'e1'}],
    ['POST','/api/backups/restore',{workspace:'/w',folder:'/b',name:'one',digest:'d-one',passphrase:words,confirm:true}],
  ])
})

it('names backups that were cut off and that this workspace did not write',async()=>{
  const get=vi.spyOn(api,'backups').mockResolvedValue(list({unfinished:[]}))
  const {rerender}=render(<BackupPanel folder="/b" jobs={[]} changed={changed}/>)
  await screen.findByRole('list',{name:'Backups'})
  expect(screen.queryByText(/Unfinished backups/)).toBeNull()
  get.mockResolvedValue(list({unfinished:['.solum-backup-a.partial','.solum-backup-b.partial']}))
  rerender(<BackupPanel folder="/c" jobs={[]} changed={changed}/>)
  expect((await screen.findByText(/Unfinished backups/)).textContent).toContain('.solum-backup-a.partial, .solum-backup-b.partial')
})
