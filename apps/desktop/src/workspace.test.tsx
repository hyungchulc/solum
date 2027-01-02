// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api, apiOf, showWorkspace, WorkspaceGone, type Api } from './api'
import { useUploads } from './components/uploads'
import { WorkspaceApi } from './workspace'

afterEach(() => { cleanup(); showWorkspace(undefined); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const sends = (answer: (url: string) => Response | Promise<Response> = () => new Response('{}')) => {
  const send = vi.fn(async (url: string, _init: RequestInit) => answer(url))
  vi.stubGlobal('fetch', send)
  return send
}

it('sends the workspace of the caller with every request, and only asks which one is open without it', async () => {
  const send = sends(url=>new Response(url==='/api/bootstrap'?JSON.stringify({workspaceKey:'one',records:[],captures:{total:0,listed:0}}):'{}')), headers = () => send.mock.lastCall![1].headers
  await expect(api.usage()).rejects.toThrow('This request is for no workspace.')
  showWorkspace('one')
  await expect(api.usage()).rejects.toThrow('This request is for no workspace.')
  expect(send).not.toHaveBeenCalled()
  await api.bootstrap()
  expect(headers()).toBeUndefined()
  const one = apiOf('one')
  await one.usage()
  expect(headers()).toEqual({ 'X-Solum-Workspace': 'one' })
  await one.updateSettings({})
  expect(headers()).toEqual({ 'Content-Type': 'application/json', 'X-Solum-Workspace': 'one' })
  await one.doctor()
  expect(headers()).toEqual({ 'X-Solum-Request': '1', 'X-Solum-Workspace': 'one' })
  // Two at the same time do not get into each other's way.
  showWorkspace('two')
  const [late, now] = await Promise.allSettled([one.usage(), apiOf('two').usage()])
  expect([late.status, now.status, headers()]).toEqual(['rejected', 'fulfilled', { 'X-Solum-Workspace': 'two' }])
})

it('checks a local model reference through the workspace-bound daemon route, with the model name encoded', async () => {
  const refs = {model:'hf.co/team/model:latest', total:1, complete:true, counts:{tasks:1}}
  const send = sends(() => new Response(JSON.stringify({references:refs})))
  showWorkspace('one')
  const one = apiOf('one')
  await expect(one.localModelReferences(refs.model)).resolves.toEqual(refs)
  expect(send).toHaveBeenCalledExactlyOnceWith('/api/models/local/hf.co%2Fteam%2Fmodel%3Alatest/references', expect.objectContaining({method:'GET', headers:{'X-Solum-Workspace':'one'}}))
  showWorkspace('two')
  await expect(one.localModelReferences(refs.model)).rejects.toBeInstanceOf(WorkspaceGone)
  expect(send).toHaveBeenCalledTimes(1)
})

it('sends task routing only for the caller workspace and with the reviewed selector',async()=>{
  const send=sends(()=>new Response('{"routing":{}}'));showWorkspace('one');const one=apiOf('one')
  await one.taskRouting('task/one');await one.saveTaskRouting('task/one',{target:'local'},null);await one.saveTaskRouting('task/one',null,{target:'local'})
  expect(send.mock.calls).toEqual([
    ['/api/tasks/task%2Fone/routing',expect.objectContaining({method:'GET',headers:{'X-Solum-Workspace':'one'}})],
    ['/api/tasks/task%2Fone/routing',expect.objectContaining({method:'PUT',headers:{'X-Solum-Workspace':'one','X-Solum-Request':'1','Content-Type':'application/json'},body:JSON.stringify({target:'local',expectedRouting:null})})],
    ['/api/tasks/task%2Fone/routing',expect.objectContaining({method:'DELETE',headers:{'X-Solum-Workspace':'one','X-Solum-Request':'1','Content-Type':'application/json'},body:JSON.stringify({expectedRouting:{target:'local'}})})],
  ])
  showWorkspace('two');await expect(one.saveTaskRouting('task/one',{target:'cloud'},null)).rejects.toBeInstanceOf(WorkspaceGone);expect(send).toHaveBeenCalledTimes(3)
})

it('reads CLI probe history and sends an explicitly requested per-CLI probe in the correct workspace',async()=>{
  const send=sends(()=>new Response('{}'));showWorkspace('one');const one=apiOf('one');const controller=new AbortController()
  await one.cliProbeHistory(controller.signal);await one.probeCliCapability('claude',controller.signal)
  expect(send.mock.calls).toEqual([
    ['/api/cli-permissions/probes',expect.objectContaining({method:'GET',signal:controller.signal,headers:{'X-Solum-Workspace':'one'}})],
    ['/api/cli-permissions/probe',expect.objectContaining({method:'POST',signal:controller.signal,headers:{'X-Solum-Workspace':'one','X-Solum-Request':'1','Content-Type':'application/json'},body:JSON.stringify({agentId:'claude'})})],
  ])
  showWorkspace('two');await expect(one.probeCliCapability('codex')).rejects.toBeInstanceOf(WorkspaceGone);expect(send).toHaveBeenCalledTimes(2)
})

it('uses the correct scoped read-only Google connection routes and drops account extras from setup',async()=>{
  const send=sends(url=>new Response(url.includes('/status')?'{}':url.endsWith('/google/connect')?'{"signIn":{"scopes":[]}}':JSON.stringify({connectors:[{id:'google',client:{configured:true,hasClientSecret:true},services:[{serviceId:'gmail',name:'Gmail',state:'connected',available:['read'],enabled:{read:true},capabilityScopes:{read:[{scope:'read'}]}}],account:{state:'connected',account:'fixture@example.com',token:'not-shown'}}]})))
  showWorkspace('one');const one=apiOf('one');await one.googleStatus();const setup=await one.googleSetup();expect(JSON.stringify(setup)).not.toMatch(/fixture@example|not-shown/)
  await one.saveInitialGoogleClient('fixture','secret');await one.connectGoogleRead('gmail');await one.disableGoogleRead('gmail');await one.disconnectGoogle()
  expect(send.mock.calls[2]).toEqual(['/api/connectors/google/client',expect.objectContaining({method:'PUT',headers:{'X-Solum-Workspace':'one','X-Solum-Request':'1','Content-Type':'application/json'},body:JSON.stringify({clientId:'fixture',clientSecret:'secret',initialOnly:true})})])
  expect(send.mock.calls[3][1].body).toBe(JSON.stringify({serviceId:'gmail',capabilities:['read']}));showWorkspace('two');await expect(one.connectGoogleRead('gmail')).rejects.toBeInstanceOf(WorkspaceGone)
})

it('sends the request guard when adding or reloading a memory plugin', async () => {
  const send = sends()
  showWorkspace('one')
  const one = apiOf('one')
  await one.addMemoryPlugin('/synthetic/plugin')
  await one.addMemoryPlugin('/synthetic/plugin', 'custom:fixture')
  expect(send.mock.calls).toEqual([
    ['/api/memory/plugins', expect.objectContaining({ method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Solum-Workspace': 'one', 'X-Solum-Request': '1',
    }, body: JSON.stringify({ dirPath: '/synthetic/plugin' }) })],
    ['/api/memory/plugins', expect.objectContaining({ method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Solum-Workspace': 'one', 'X-Solum-Request': '1',
    }, body: JSON.stringify({ dirPath: '/synthetic/plugin', reload: 'custom:fixture' }) })],
  ])
})

it('gives nobody an answer or an error of the workspace from before, and tells whether it was done', async () => {
  let answer!: (response: Response) => void
  sends(() => new Promise<Response>(resolve => { answer = resolve }))
  const late = async (ask: (one: Api) => Promise<unknown>, response: Response) => {
    showWorkspace('one')
    const asked = ask(apiOf('one')).catch(error => error)
    showWorkspace('two')
    answer(response)
    return await asked as WorkspaceGone
  }
  const saved = await late(one => one.updateSettings({}), new Response('{"settings":{}}'))
  expect([saved, saved.done, saved.status]).toEqual([expect.any(WorkspaceGone), true, 409])
  const refused = await late(one => one.update('a', {}), new Response('{"error":"x","record":{"title":"Of one"}}', { status: 409 }))
  expect([refused.done, 'record' in refused, refused.message]).toEqual([false, false, 'Solum shows another workspace by now. Nothing was done.'])
  expect((await late(one => one.usage(), new Response('{}'))).done).toBe(false)
})

it('never puts files into the workspace that is shown when they have been read', async () => {
  const send = sends(() => new Response('{"attachment":{"id":"x"}}')), reads: (() => void)[] = []
  vi.stubGlobal('FileReader', class { result = 'data:;base64,eA=='; onload?: () => void; readAsDataURL() { reads.push(() => this.onload!()) } })
  const uploaded = vi.fn()
  function Drop() {
    const { add, error } = useUploads(uploaded)
    return <><button onClick={() => void add(['a', 'b', 'c'].map(name => new File(['x'], name)))}>Add</button>{error && <p role="alert">{error}</p>}</>
  }
  const shows = (key: string) => { showWorkspace(key); return <WorkspaceApi value={apiOf(key)}><Drop key={key}/></WorkspaceApi> }
  const { rerender } = render(shows('one'))
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(reads).toHaveLength(1))
  await act(async () => reads[0]())
  await waitFor(() => expect(reads).toHaveLength(2))
  rerender(shows('two'))
  await act(async () => reads[1]())
  expect([send.mock.calls.map(([, init]) => init.headers), uploaded.mock.calls.length, reads.length]).toEqual([[{ 'Content-Type': 'application/json', 'X-Solum-Workspace': 'one' }], 1, 2])
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button'))
  await act(async () => reads[2]())
  expect(send.mock.lastCall![1].headers).toMatchObject({ 'X-Solum-Workspace': 'two' })
})

it('uploads what is dropped while other files are on their way, after them', async () => {
  const answers: (() => void)[] = []
  const send = sends(() => new Promise<Response>(resolve => { answers.push(() => resolve(new Response('{"attachment":{"id":"x"}}'))) }))
  function Drop() {
    const { dropProps, pending } = useUploads()
    return <>{['a', 'b'].map(id => <div key={id} {...dropProps(id)}>{id}</div>)}<output>{pending}</output></>
  }
  showWorkspace('one')
  render(<WorkspaceApi value={apiOf('one')}><Drop/></WorkspaceApi>)
  const drop = (id: string) => fireEvent.drop(screen.getByText(id, { selector: 'div' }), { dataTransfer: { types: ['Files'], items: [], files: [new File(['x'], id + '.txt')] } })
  const sent = () => send.mock.calls.map(([, init]) => { const { name, recordId } = JSON.parse(init.body as string); return [name, recordId] })
  drop('a')
  await waitFor(() => expect(sent()).toEqual([['a.txt', 'a']]))
  drop('b')
  await act(async () => answers[0]())
  await waitFor(() => expect(sent()).toEqual([['a.txt', 'a'], ['b.txt', 'b']]))
  expect(screen.getByRole('status').textContent).toBe('b')
  await act(async () => answers[1]())
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(''))
})


it('sends explicit workspace-bound provider notice decisions with encoded id, not a provider setting change', async()=>{
 const send=sends(()=>new Response('{"state":{"version":1,"decisions":{},"mutedProviders":[]}}'));showWorkspace('one');const one=apiOf('one');
 const controller=new AbortController();await one.muteModelNotices('custom/provider',controller.signal);await one.resumeModelNotices('custom/provider',controller.signal);
 expect(send.mock.calls).toEqual([
  ['/api/models/providers/custom%2Fprovider/mute',expect.objectContaining({method:'POST',headers:{'X-Solum-Workspace':'one','X-Solum-Request':'1'},signal:controller.signal})],
  ['/api/models/providers/custom%2Fprovider/mute',expect.objectContaining({method:'DELETE',headers:{'X-Solum-Workspace':'one','X-Solum-Request':'1'},signal:controller.signal})],
 ]);showWorkspace('two');await expect(one.muteModelNotices('custom/provider')).rejects.toBeInstanceOf(WorkspaceGone);expect(send).toHaveBeenCalledTimes(2)
});
